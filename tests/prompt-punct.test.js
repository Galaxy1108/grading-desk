"use strict";

/**
 * 批改提示词「忽略标点」口径的契约测试。
 *
 * 背景：作文正文由拍照 OCR 转写而来，标点经常丢失或错位（句末句号没被识别等）。
 * 模型据此扣分或生成「标点 · 缺句号」这类批注，对老师是噪音，用户已确认忽略。
 *
 * 覆盖：
 * 1. lib/ai.js 的 FORMAT 含明确的「不要因为标点扣分 / 不生成标点主题条目」指令；
 * 2. FORMAT 里不再有旧的「缺句号」示例式措辞（旧口径的反例）；
 * 3. 标点维度的给分口径改为「整体可读性与书写规范」，无影响理解的书写问题给满分；
 * 4. json 结构不变：scores.punct 仍在样例里、仍要求 0–2 的整数；
 * 5. gradeMessages 的 system 消息 = 题目提示词 + FORMAT，图片分支同样带这条规则；
 * 6. data.js 的 standardPrompt 同步为「忽略标点差异」，且不再把〔标点〕当批注标签示例；
 * 7. help.js 的 scores 章节说明标点不计入评分与批注。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { FORMAT, gradeMessages, MAX } = require("../lib/ai");

const ROOT = path.join(__dirname, "..");

/* 旧的、鼓励标点类批注的措辞，改口径后不应再出现。 */
const OLD_PUNCT_PHRASES = ["缺句号", "标点 · 缺句号", "标点·缺句号"];

function readAsset(name) {
  return fs.readFileSync(path.join(ROOT, "public/assets", name), "utf8");
}

/* 在 Node 里模拟浏览器加载 rubric.js → data.js（data.js 依赖 window.DESK_RUBRIC）。 */
function loadData() {
  const sandbox = { console: console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readAsset("rubric.js"), sandbox, { filename: "rubric.js" });
  vm.runInContext(readAsset("data.js"), sandbox, { filename: "data.js" });
  return sandbox.DESK;
}

/* ---------- lib/ai.js 的 FORMAT ---------- */

test("FORMAT：明确要求不要因为标点问题扣分", () => {
  assert.equal(typeof FORMAT, "string");
  assert.match(FORMAT, /不要因为标点/, "缺少「不要因为标点」这句硬规则");
  assert.match(FORMAT, /标点/, "整段提示词里必须出现「标点」");
});

test("FORMAT：要求不生成任何以标点为主题的批注 / 问题条目", () => {
  assert.match(FORMAT, /annotations \/ issues/, "要同时点名 annotations 与 issues");
  assert.match(FORMAT, /以标点为主题/, "要明确禁止标点主题的批注条目");
  assert.match(FORMAT, /一律忽略/, "要给出「一律忽略」的收口语");
  /* 逗号粘连、多余空格、大小写属于常见 OCR 产物，应被显式归入忽略范围。 */
  assert.match(FORMAT, /多余空格/);
  assert.match(FORMAT, /大小写/);
  assert.match(FORMAT, /逗号粘连/);
});

test("FORMAT：旧的「缺句号」示例式措辞已清理", () => {
  for (const phrase of OLD_PUNCT_PHRASES) {
    assert.equal(FORMAT.includes(phrase), false, `FORMAT 不应再包含旧措辞：${phrase}`);
  }
});

test("FORMAT：标点维度改为按整体可读性与书写规范给分", () => {
  assert.match(FORMAT, /整体可读性与书写规范/);
  assert.match(FORMAT, /给满分/);
  assert.match(FORMAT, /scores\.punct/);
  /* 不写「缺少标点」「标点错误」这类原因描述。 */
  assert.match(FORMAT, /不要写「缺少标点」「标点错误」/);
});

test("FORMAT：json 结构不变，scores.punct 仍在样例里且为 0–2 的整数", () => {
  assert.equal(MAX.punct, 2, "标点满分仍是 2（口径改了，满分不变）");
  assert.ok(FORMAT.includes('"punct": 2'), "结构样例里必须保留 punct 字段与示意值");
  assert.match(FORMAT, /scores 五项必须是整数/);
  /* 禁止改键名 / 改成中文键名这条旧约束仍然有效。 */
  assert.match(FORMAT, /所有键名必须使用上面样例里的英文键名/);
});

/* ---------- gradeMessages ---------- */

test("gradeMessages：system 消息 = 题目提示词 + FORMAT，且带忽略标点规则", () => {
  const prompt = "【维度与满分】内容与任务完成度 6……";
  const msgs = gradeMessages({
    prompt: prompt,
    assignment: { title: "The person I admire", requirement: "80 词以上", points: [{ t: "who" }, { t: "why" }, { t: "effect" }] },
    student: { name: "测试" },
    paras: ["I admire my grandmother."]
  });
  assert.equal(Array.isArray(msgs), true);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, "system");
  assert.ok(msgs[0].content.startsWith(prompt), "题目提示词在最前");
  assert.ok(msgs[0].content.includes(FORMAT), "FORMAT 追加在题目提示词之后");
  assert.match(msgs[0].content, /不要因为标点/);
  assert.equal(msgs[0].content.includes("缺句号"), false);

  assert.equal(typeof msgs[1].content, "string", "不带图片时 user 是纯文本");
  assert.match(msgs[1].content, /只输出 JSON/);
});

test("gradeMessages：带扫描件时仍然带忽略标点规则，user 为 content block", () => {
  const msgs = gradeMessages({
    prompt: "系统提示词",
    assignment: { title: "T", requirement: "R", points: [{ t: "p" }] },
    student: { name: "S" },
    paras: ["Body."],
    images: ["data:image/jpeg;base64,AAAA"]
  });
  assert.match(msgs[0].content, /不要因为标点/);
  assert.match(msgs[0].content, /原图只用于评价字迹/);
  assert.equal(Array.isArray(msgs[1].content), true);
  assert.equal(msgs[1].content[0].type, "text");
  assert.equal(msgs[1].content[1].type, "image_url");
});

/* ---------- data.js 的 standardPrompt ---------- */

test("data.js：standardPrompt 同步为忽略标点差异，且五星维度满分串不变", () => {
  const DESK = loadData();
  const prompt = DESK.standardPrompt;
  assert.equal(typeof prompt, "string");

  assert.match(prompt, /【忽略标点差异】/, "要有一段显式的忽略标点口径");
  assert.match(prompt, /不要因为标点问题扣分/);
  assert.match(prompt, /整体可读性与书写规范/);
  assert.match(prompt, /不要生成以标点为主题/, "批注侧也要禁止标点主题条目");

  for (const phrase of OLD_PUNCT_PHRASES) {
    assert.equal(prompt.includes(phrase), false, `standardPrompt 不应包含：${phrase}`);
  }
  /* 旧的〔标点〕批注标签示例必须去掉，否则模型会照着生成标点类批注。 */
  assert.equal(prompt.includes("〔标点〕"), false, "不应再把〔标点〕作为删除线批注标签示例");

  /* 维度与满分一行保持原样，仍由 rubric.js 派生。 */
  assert.ok(
    prompt.includes("【维度与满分】内容与任务完成度 6；逻辑与结构 4；语法准确 5；词汇与表达 3；标点清晰规范 2。五项均为整数，合计 20 分。")
  );
  /* 给分原则不再把标点当作给分依据。 */
  assert.equal(prompt.includes("内容、标点基本达标即可给满"), false);
  assert.match(prompt, /内容基本达标即可给满/);
});

/* ---------- help.js ---------- */

test("help.js：scores 章节说明标点不计入评分与批注", () => {
  const sandbox = { console: console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readAsset("help.js"), sandbox, { filename: "help.js" });
  const scores = sandbox.DESK_HELP.SECTIONS.find((s) => s.slug === "scores");
  assert.ok(scores, "缺少 scores 章节");
  const punct = scores.blocks
    .filter((b) => b.dl)
    .flatMap((b) => b.dl)
    .find((pair) => pair[0] === "标点清晰规范");
  assert.ok(punct, "缺少标点维度的说明");
  assert.match(punct[1], /不计入评分与批注/);
  assert.match(punct[1], /整体可读性与书写规范/);
});
