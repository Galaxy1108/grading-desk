"use strict";

/**
 * 首次使用提示与并行识别上限的契约测试。
 *
 * 覆盖：
 * 1. 三个提示的「只在首次触发」纯函数判定（settings 由「不再提示」关闭）；
 * 2. 提示时长为 9000ms；
 * 3. 并行识别的阈值判定与并行批改完全一致（20 / 100 / 2500 边界）；
 * 4. 设置页与帮助文档不再出现 1–20 的上限文案；
 * 5. 浏览器侧桌面模块可导出，且 tips.js 先于 app.js 加载。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const TIPS = require("../public/assets/tips");
const LIMITS = require("../public/assets/limits");

const ROOT = path.join(__dirname, "..");
const PROVIDER = "https://opencode.ai/zen/go/v1";
const OFFICIAL = "https://api.deepseek.com";

function ocr(value, baseUrl, preset) {
  return LIMITS.concState({ value, baseUrl, preset, activity: "ocr" });
}
function grade(value, baseUrl, preset) {
  return LIMITS.concState({ value, baseUrl, preset, activity: "grade" });
}
function levels(st) {
  return st.notices.map(function (n) { return n.level; });
}
function texts(st) {
  return st.notices.map(function (n) { return n.text; });
}

/* ---------------- 首次使用提示 ---------------- */

test("提示时长：tips 常量是 9000ms，进度条与倒计时同源", () => {
  assert.equal(TIPS.TIP_TIMEOUT, 9000);
  var app = fs.readFileSync(path.join(ROOT, "public/assets/app.js"), "utf8");
  assert.ok(app.includes("timeout: TIPS.TIP_TIMEOUT"), "提示应显式传入 TIPS.TIP_TIMEOUT");
  assert.ok(app.includes("type: \"info\""), "提示应是 info 类型");
});

test("设置提示：默认显示，点「不再提示」后不再显示，且不修改传入偏好", () => {
  assert.equal(TIPS.shouldShow("settings", {}), true);
  assert.equal(TIPS.shouldShow("settings", { settingsDismissed: false }), true);

  var before = {};
  var after = TIPS.markSeen("settings", before);
  assert.equal(before.settingsDismissed, undefined, "纯函数不能改写传入对象");
  assert.equal(after.settingsDismissed, true);
  assert.equal(TIPS.shouldShow("settings", after), false);
  assert.deepEqual(after, { settingsDismissed: true });
});

test("首次导入提示：只触发一次，后续导入不再显示", () => {
  var prefs = {};
  assert.equal(TIPS.shouldShow("firstImport", prefs), true);
  prefs = TIPS.markSeen("firstImport", prefs);
  assert.equal(TIPS.shouldShow("firstImport", prefs), false);
  // 再标记一次仍是同一个状态，不会因为重复触发又出现。
  prefs = TIPS.markSeen("firstImport", prefs);
  assert.equal(TIPS.shouldShow("firstImport", prefs), false);
  // 三个键互不影响。
  assert.equal(TIPS.shouldShow("firstGrade", prefs), true);
  assert.equal(TIPS.shouldShow("settings", prefs), true);
});

test("首次并行批改提示：只触发一次，且与导入提示互不影响", () => {
  var prefs = {};
  assert.equal(TIPS.shouldShow("firstGrade", prefs), true);
  prefs = TIPS.markSeen("firstGrade", prefs);
  assert.equal(TIPS.shouldShow("firstGrade", prefs), false);
  assert.equal(TIPS.shouldShow("firstImport", prefs), true);
  assert.equal(TIPS.shouldShow("settings", prefs), true);
});

test("提示文案与任务约定一致，未知类型直接报错", () => {
  assert.equal(TIPS.TEXT.settings, "想知道怎么设置？点击设置项的标题可以看说明。");
  assert.equal(TIPS.TEXT.firstImport, "批改可以在题目页右上角点『并行批改』一次处理全部。");
  assert.equal(TIPS.TEXT.firstGrade, "并发数可以在 设置 → 批改行为 里调整。");
  assert.throws(() => TIPS.shouldShow("nope", {}), /未知提示/);
  assert.throws(() => TIPS.markSeen("nope", {}), /未知提示/);
});

test("偏好类型：tips 是设备级缓存，不参与服务器同步", () => {
  var sync = fs.readFileSync(path.join(ROOT, "public/assets/sync.js"), "utf8");
  assert.match(sync, /tips:\s*\{\s*cache:\s*"tips\.v1",\s*sync:\s*false/);
});

/* ---------------- 并行识别阈值 ---------------- */

test("并行识别沿用并行批改阈值：20 不警告，21 警告服务商并发", () => {
  var at20 = ocr(20, PROVIDER, "custom");
  assert.equal(at20.level, "ok");
  assert.equal(at20.notices.length, 0);

  var at21 = ocr(21, PROVIDER, "custom");
  assert.equal(at21.level, "warn");
  assert.deepEqual(levels(at21), ["warn"]);
  assert.equal(at21.notices[0].text, LIMITS.MSG.provider);
  assert.deepEqual(levels(at21), levels(grade(21, PROVIDER, "custom")));

  var official21 = ocr(21, OFFICIAL, "deepseek");
  assert.equal(official21.level, "ok");
  assert.equal(official21.notices.length, 0);
});

test("并行识别沿用并行批改阈值：100 不追加，101 追加「巨大并发」警告", () => {
  var at100 = ocr(100, PROVIDER, "custom");
  assert.deepEqual(levels(at100), ["warn"]);
  assert.ok(!texts(at100).includes(LIMITS.MSG.hugeOcr));

  var at101 = ocr(101, PROVIDER, "custom");
  assert.deepEqual(levels(at101), ["warn", "warn"]);
  assert.ok(texts(at101).includes(LIMITS.MSG.provider));
  assert.ok(texts(at101).includes(LIMITS.MSG.hugeOcr));
  assert.ok(!texts(at101).includes(LIMITS.MSG.huge), "识别提示不应写「批改」");
  assert.deepEqual(levels(at101), levels(grade(101, PROVIDER, "custom")));

  var official101 = ocr(101, OFFICIAL, "deepseek");
  assert.deepEqual(levels(official101), ["warn"]);
  assert.ok(texts(official101).includes(LIMITS.MSG.hugeOcr));
});

test("并行识别沿用并行批改阈值：2500 不报错，2501 且官方报错并阻止保存", () => {
  var at2500 = ocr(2500, OFFICIAL, "deepseek");
  assert.equal(at2500.level, "warn");
  assert.equal(at2500.blocked, false);
  assert.ok(!texts(at2500).includes(LIMITS.MSG.official));
  assert.deepEqual(levels(at2500), levels(grade(2500, OFFICIAL, "deepseek")));

  var at2501 = ocr(2501, OFFICIAL, "deepseek");
  assert.equal(at2501.level, "error");
  assert.equal(at2501.blocked, true);
  assert.deepEqual(levels(at2501), ["error"]);
  assert.equal(at2501.notices[0].text, LIMITS.MSG.official);
  assert.deepEqual(levels(at2501), levels(grade(2501, OFFICIAL, "deepseek")));

  // 非官方地址只警告，不阻止保存。
  var nonOfficial = ocr(3000, PROVIDER, "custom");
  assert.equal(nonOfficial.level, "warn");
  assert.equal(nonOfficial.blocked, false);
  assert.deepEqual(levels(nonOfficial), levels(grade(3000, PROVIDER, "custom")));
});

test("并行识别的 worker 数沿用同一内部安全上限", () => {
  assert.equal(LIMITS.workerCount(150), 150);
  assert.equal(LIMITS.workerCount(2500), 2500);
  assert.equal(LIMITS.workerCount(3000), LIMITS.SAFETY_MAX);
  assert.equal(LIMITS.workerCount(0), 1);
});

/* ---------------- 设置页 / 帮助文档 ---------------- */

test("设置页：并行识别不再有 max=20，文案改为 1 及以上", () => {
  var batch = fs.readFileSync(path.join(ROOT, "public/assets/views/batch.js"), "utf8");
  assert.ok(!/id="ocr-conc"[^>]*max="20"/.test(batch), "并行识别输入框不能保留 max=20");
  assert.ok(batch.includes("同时识别多少张照片，取值 1 及以上"));
  assert.ok(batch.includes("需要 1 及以上的整数"));
  assert.ok(batch.includes("id=\"ocr-conc-notes\""));
});

test("帮助文档：并行识别不再限 1–20，并说明服务商并发限制", () => {
  var HELP = require("../public/assets/help");
  var upload = HELP.SECTIONS.filter(function (s) { return s.slug === "upload"; })[0];
  assert.ok(upload);
  var text = JSON.stringify(upload);
  assert.ok(!text.includes("1–20"));
  assert.ok(text.includes("可填 1 及以上"));
  assert.ok(text.includes("服务商的并发限制"));
});

/* ---------------- 浏览器侧加载 ---------------- */

test("浏览器侧：window.DESK_TIPS 导出同一份规则，且先于 app.js 加载", () => {
  var code = fs.readFileSync(path.join(ROOT, "public/assets/tips.js"), "utf8");
  var sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  var B = sandbox.DESK_TIPS;
  assert.ok(B);
  assert.equal(B.TIP_TIMEOUT, 9000);
  assert.equal(B.shouldShow("firstImport", {}), true);
  assert.equal(B.shouldShow("firstImport", B.markSeen("firstImport", {})), false);

  var html = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  var tipsAt = html.indexOf("assets/tips.js");
  var appAt = html.indexOf("assets/app.js");
  assert.ok(tipsAt > 0 && appAt > 0);
  assert.ok(tipsAt < appAt, "tips.js 必须在 app.js 之前加载");
  var limitAt = html.indexOf("assets/limits.js");
  var batchAt = html.indexOf("assets/views/batch.js");
  assert.ok(limitAt > 0 && batchAt > 0 && limitAt < batchAt, "limits.js 必须在 views/batch.js 之前加载");
});
