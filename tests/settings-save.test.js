"use strict";

/**
 * 设置保存加固测试（node:test，零依赖）。
 *
 * 对应用户反馈「改完思考强度点保存、关掉重开还是旧值」以及最终方案：
 * 1. 保存成功后按服务端返回值回填两个思考强度选择器（public/assets/settings-save.js）；
 * 2. 两个选择器任一缺失时中止保存、不发请求（app.js 的 saveAI 守卫顺序）；
 * 3. 记录初始值；关闭（取消 / X / 遮罩 / ESC）时有未保存改动就提示且不关闭，
 *    再点一次才放弃改动关闭（不误以为已自动保存）；
 * 4. 底部只有「取消 / 应用 / 保存」：应用 = 保存但不关闭，保存 = 保存并关闭，
 *    两者共用同一套 saveAI；区块内不再有任何保存按钮，也没有自动保存；
 * 5. 静态 JS/CSS 的 Cache-Control 改为 no-cache、HTML 仍 no-store；index.html 版本号随发版递增。
 *
 * public/assets/settings-save.js 是纯函数模块：用 node:vm 在沙箱里执行，
 * get(selector) 用假表单桩（同 document.querySelector 的用法），不依赖真实 DOM，
 * 也不读写仓库 data/。
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");

const REPO = path.join(__dirname, "..");
const MODULE_PATH = path.join(REPO, "public", "assets", "settings-save.js");
const APP_PATH = path.join(REPO, "public", "assets", "app.js");
const BATCH_PATH = path.join(REPO, "public", "assets", "views", "batch.js");
const SERVER_PATH = path.join(REPO, "server.js");
const INDEX_PATH = path.join(REPO, "public", "index.html");

/** 在全新 vm 上下文里加载 settings-save.js，返回导出的同一个对象。 */
function loadModule() {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(MODULE_PATH, "utf8"), sandbox, { filename: MODULE_PATH });
  return sandbox.window.DESK_SETTINGS_SAVE;
}

/** 假表单：{ id: value } -> get("#id") 返回可读写的 { value }，否则 null。 */
function fakeForm(values) {
  const els = {};
  Object.keys(values || {}).forEach((id) => { els[id] = { value: values[id] }; });
  return {
    els,
    get(sel) {
      assert.match(String(sel), /^#[a-z0-9-]+$/i, "假表单只接受 #id 选择器");
      return els[sel.slice(1)] || null;
    },
    el(id) { return els[id]; }
  };
}

function formValues() {
  return {
    "ai-reasoning-ocr": "low",
    "ai-reasoning-grade": "default",
    "ai-base": "https://api.deepseek.com",
    "ai-model": "deepseek-chat",
    "ai-key": "",
    "ocr-conc": "10",
    "grade-conc": "10"
  };
}

function appSource() {
  return fs.readFileSync(APP_PATH, "utf8");
}

function saveAISource() {
  const src = appSource();
  const start = src.indexOf("async function saveAI(opts)");
  assert.ok(start > -1, "app.js 里找不到 saveAI(opts)");
  const end = src.indexOf("async function testAI()", start);
  assert.ok(end > start, "找不到 saveAI 与 testAI 的分界");
  return src.slice(start, end);
}

function closeModalSource() {
  const src = appSource();
  const start = src.indexOf("function closeModal(force)");
  assert.ok(start > -1, "closeModal 应带 force 参数（保存成功后的强制关闭）");
  const end = src.indexOf("/* ---------- AI config ---------- */", start);
  assert.ok(end > start);
  return src.slice(start, end);
}

/* ---------- ① 保存后按服务端值回填 ---------- */

test("保存成功后按服务端返回值回填两个选择器，并返回缓存用的 reasoning", () => {
  const SETTINGS = loadModule();
  const form = fakeForm({ "ai-reasoning-ocr": "low", "ai-reasoning-grade": "default" });

  const applied = SETTINGS.applyReasoning(form.get, { ocr: "high", grade: "medium" });
  assert.equal(form.el("ai-reasoning-ocr").value, "high");
  assert.equal(form.el("ai-reasoning-grade").value, "medium");
  assert.deepEqual(JSON.parse(JSON.stringify(applied)), { ocr: "high", grade: "medium" });

  // 服务端少带一个字段时保留该选择器现有值，不写空。
  const partial = SETTINGS.applyReasoning(form.get, { ocr: "low" });
  assert.equal(form.el("ai-reasoning-ocr").value, "low");
  assert.equal(form.el("ai-reasoning-grade").value, "medium");
  assert.deepEqual(JSON.parse(JSON.stringify(partial)), { ocr: "low", grade: "medium" });
});

test("app.js 保存成功后以服务端 reasoning 回填选择器并同步 S.ai.reasoning", () => {
  const body = saveAISource();
  assert.match(body, /SETTINGS_SAVE\.applyReasoning\(\$,\s*body\.reasoning\)/);
  assert.match(body, /if \(applied\) S\.ai\.reasoning = applied;/);
});

/* ---------- ② 字段缺失要报错，不发请求 ---------- */

test("任一思考强度选择器缺失时 readReasoning 返回 null（调用方必须中止）", () => {
  const SETTINGS = loadModule();
  const onlyOcr = fakeForm({ "ai-reasoning-ocr": "low" });
  const onlyGrade = fakeForm({ "ai-reasoning-grade": "high" });
  assert.equal(SETTINGS.readReasoning(onlyOcr.get), null);
  assert.equal(SETTINGS.readReasoning(onlyGrade.get), null);
  const both = fakeForm({ "ai-reasoning-ocr": "low", "ai-reasoning-grade": "high" });
  assert.deepEqual(JSON.parse(JSON.stringify(SETTINGS.readReasoning(both.get))), { ocr: "low", grade: "high" });
});

test("saveAI 在界面未加载完成时先报错中止，且守卫在发出 /api/ai-config 之前", () => {
  const body = saveAISource();
  const guard = body.indexOf("if (!reasoning)");
  const request = body.indexOf('api("/api/ai-config"');
  assert.ok(guard > -1, "saveAI 缺少 reasoning 缺失守卫");
  assert.ok(request > -1, "saveAI 找不到保存请求");
  assert.ok(guard < request, "缺失守卫必须在保存请求之前，否则仍会先发请求");
  assert.match(body, /SETTINGS_SAVE\.MISSING_UI_MSG/);
  assert.match(body, /setAIStatus\([^)]*MISSING_UI_MSG[\s\S]*?return false;/);
  // 旧写法「取到就带、取不到就不带」必须消失，否则缺失时又会静默提交旧值。
  assert.doesNotMatch(body, /if \(reasoningOcr && reasoningGrade\)/);
  assert.match(body, /payload\.reasoning = \{ ocr: reasoning\.ocr, grade: reasoning\.grade \};/);
});

test("缺失提示文案与任务要求一致", () => {
  const SETTINGS = loadModule();
  assert.equal(SETTINGS.MISSING_UI_MSG, "界面未加载完成，请刷新页面后重试");
});

/* ---------- ③ 关闭保护：有未保存改动先提示、不关闭 ---------- */

test("关闭守卫：没有改动直接关；有改动第一次只提示且不关，第二次才放弃改动关闭", () => {
  const SETTINGS = loadModule();
  const form = fakeForm(formValues());
  const tracker = SETTINGS.createTracker(form.get);
  const shown = [];

  // 没改：直接关闭，不提示。
  assert.equal(tracker.requestClose((m) => shown.push(m)), "clean");
  assert.equal(shown.length, 0);

  form.el("ai-reasoning-grade").value = "high";
  assert.deepEqual(Array.from(tracker.changed()), ["ai-reasoning-grade"]);
  // 第一次：提示一次，调用方据此不关闭。
  assert.equal(tracker.requestClose((m) => shown.push(m)), "warn");
  // 第二次：放弃改动，调用方关闭；不再重复提示。
  assert.equal(tracker.requestClose((m) => shown.push(m)), "discard");
  assert.deepEqual(shown, [SETTINGS.DIRTY_MSG]);
  assert.match(SETTINGS.DIRTY_MSG, /有未保存的改动/);
});

test("保存成功后 refresh 基线：关闭不会再误报未保存", () => {
  const SETTINGS = loadModule();
  const form = fakeForm(formValues());
  const tracker = SETTINGS.createTracker(form.get);
  form.el("ai-reasoning-grade").value = "medium";
  form.el("ai-key").value = "sk-new";
  assert.equal(tracker.changed().length, 2);

  // 保存成功：服务端回填 + 密钥框清空 + refresh。
  form.el("ai-key").value = "";
  tracker.refresh();
  let shown = 0;
  assert.equal(tracker.requestClose(() => { shown++; }), "clean");
  assert.equal(shown, 0);
});

test("保存成功 refresh 后重置「已确认放弃」标记：下一次关闭仍会先提示", () => {
  const SETTINGS = loadModule();
  const form = fakeForm(formValues());
  const tracker = SETTINGS.createTracker(form.get);

  form.el("ai-model").value = "deepseek-reasoner";
  assert.equal(tracker.requestClose(() => { }), "warn");
  tracker.refresh(); // 保存成功
  form.el("ai-model").value = "gpt-4o-mini";
  assert.equal(tracker.requestClose(() => { }), "warn", "新一轮改动应重新要求确认");
});

test("AI 关键字段（base / model / key / 思考强度 / 并行份数）都纳入未保存追踪", () => {
  const SETTINGS = loadModule();
  Object.keys(formValues()).forEach((id) => {
    const form = fakeForm(formValues());
    const tracker = SETTINGS.createTracker(form.get);
    assert.deepEqual(Array.from(tracker.changed()), [], id + " 初始不该算改动");
    form.el(id).value = formValues()[id] + "x";
    assert.deepEqual(Array.from(tracker.changed()), [id], id + " 应被追踪");
  });
});

test("app.js 关闭设置弹窗时按守卫决定是否关闭，保存成功后才允许 force 关闭", () => {
  const body = closeModalSource();
  assert.match(body, /if \(settingsModalOpen\(\) && settingsTracker\)/);
  assert.match(body, /tracker\.requestClose\(function \(msg\)/);
  assert.match(body, /toast\(msg, "提示", \{ type: "warn", timeout: 6000 \}\)/);
  // 第一次带改动的关闭必须中止（不关闭）。
  assert.match(body, /if \(action === "warn"\) return;/);
  const guardAt = body.indexOf('if (action === "warn") return;');
  const closeAt = body.indexOf('scrim.classList.remove("on")');
  assert.ok(closeAt > guardAt, "守卫必须在真正关闭 DOM 之前");
});

test("app.js 打开设置弹窗时建立追踪基线", () => {
  const src = appSource();
  const start = src.indexOf("function openModal(");
  const end = src.indexOf("function closeModal(", start);
  const body = src.slice(start, end);
  assert.match(body, /String\(cls\)\.indexOf\("modal--settings"\)/);
  assert.match(body, /SETTINGS_SAVE\.createTracker\(\$\)/);
});

/* ---------- ④ 底部「应用 / 保存」共用同一套保存逻辑 ---------- */

test("应用 = 保存但不关闭，保存 = 保存并关闭，两者共用 saveAI(opts)", () => {
  const src = appSource();
  assert.match(src, /case "settings-apply": saveAI\(\); break;/);
  assert.match(src, /case "settings-save": saveAI\(\{ close: true \}\); break;/);
  const body = saveAISource();
  // 只有一处保存请求；成功分支按 opts.close 决定是否关闭。
  const requests = body.match(/api\("\/api\/ai-config"/g) || [];
  assert.equal(requests.length, 1, "saveAI 里应只有一处保存请求");
  assert.match(body, /if \(opts\.close\) \{[\s\S]*?closeModal\(true\);[\s\S]*?\} else \{[\s\S]*?toast\("已应用"/);
  // 失败都不关闭：没有在失败分支调用 closeModal。
  const failEnd = body.indexOf("S.ai = body;");
  assert.ok(failEnd > 0);
  assert.doesNotMatch(body.slice(0, failEnd), /closeModal\(/);
});

test("保存逻辑含并发上限与 Base/模型必填校验，且与「测试连接」共用状态位", () => {
  const body = saveAISource();
  assert.match(body, /if \(!base \|\| !model\) \{[\s\S]*?return false;/);
  assert.match(body, /var blocked = concBlocked\(base, preset\);/);
  assert.match(body, /if \(blocked\) \{ reportConcBlocked\(blocked\); return false; \}/);
  // 状态位同时更新 AI 与「批改行为」两个区块。
  const src = appSource();
  const status = src.slice(src.indexOf("function setAIStatus("), src.indexOf("/* ---------- 设置弹窗：AI 连接状态摘要"));
  assert.match(status, /\$\$\("\.ai-status"\)/);
});

test("底部只有「取消 / 应用 / 保存」；区块内没有任何保存按钮，也没有自动保存", () => {
  const batch = fs.readFileSync(BATCH_PATH, "utf8");
  const footer = batch.slice(batch.indexOf('class="mfoot"'), batch.indexOf("modal--settings"));
  assert.match(footer, /data-act="settings-cancel">取消<\/button>/);
  assert.match(footer, /data-act="settings-apply">应用<\/button>/);
  assert.match(footer, /data-act="settings-save">保存<\/button>/);
  assert.doesNotMatch(footer, /data-act="settings-done"/);
  assert.doesNotMatch(footer, /保存并关闭/);
  assert.doesNotMatch(batch, /data-act="ai-save"/);
  assert.doesNotMatch(batch, /data-act="settings-done"/);
  assert.doesNotMatch(batch, /保存配置<\/button>/);

  // 最终方案明确不做自动保存：不应再出现防抖定时器与 auto save 分支。
  const app = appSource();
  assert.doesNotMatch(app, /settingsAutoSaveTimer/);
  assert.doesNotMatch(app, /autoSaveSettings/);
  assert.doesNotMatch(app, /AUTO_SAVE_IDS/);
  assert.doesNotMatch(app, /auto: true/);
});

/* ---------- ⑤ 静态资源缓存策略 ---------- */

test("静态 JS/CSS 改为 no-cache 每次校验，HTML 仍 no-store", () => {
  const src = fs.readFileSync(SERVER_PATH, "utf8");
  assert.match(src, /"Cache-Control": isHtml \? "no-store" : "no-cache"/);
  assert.doesNotMatch(src, /public, max-age=120/);
  // 其他接口（登录、API、作业结果）的 no-store 不受影响。
  assert.match(src, /"Cache-Control": "no-store"/);
});

test("index.html 版本号已递增，且 settings-save.js 先于 app.js 加载", () => {
  const html = fs.readFileSync(INDEX_PATH, "utf8");
  // 只校验「不是更早的版本，且所有静态资源用同一版本号」，避免每次 cache-busting 都改测试。
  assert.doesNotMatch(html, /20261209[op]/);
  const version = (html.match(/assets\/app\.css\?v=([\w-]+)/) || [])[1];
  assert.ok(version, "index.html 未带版本号");
  assert.match(html, new RegExp("assets/app\\.js\\?v=" + version));
  const mod = html.indexOf('src="assets/settings-save.js?v=' + version + '"');
  const app = html.indexOf('src="assets/app.js?v=' + version + '"');
  assert.ok(mod > -1, "index.html 未引入 settings-save.js");
  assert.ok(app > -1, "index.html 版本号未升级");
  assert.ok(mod < app, "settings-save.js 必须在 app.js 之前加载");
});
