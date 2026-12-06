"use strict";

/**
 * 评分维度单一配置源（public/assets/rubric.js）的契约测试。
 *
 * 覆盖：
 * 1. rubric.js 的 Node / 浏览器双端导出（module.exports 与 window.DESK_RUBRIC）；
 * 2. 五维满分 6/4/5/3/2 与合计 20，lib/ai.js 的 MAX / KEYS 从配置派生；
 * 3. data.js / engine.js 在浏览器环境下确实读取同一份配置，报告文案不变；
 * 4. lib/ai.js 的 normalize() 仍按各维满分夹紧、取整。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const RUBRIC = require("../public/assets/rubric");
const { normalize, MAX, KEYS } = require("../lib/ai");

const ROOT = path.join(__dirname, "..");
const FULL_SCORES = { content: 6, logic: 4, grammar: 5, vocab: 3, punct: 2 };

function readAsset(name) {
  return fs.readFileSync(path.join(ROOT, "public/assets", name), "utf8");
}

/* vm 里的对象/数组来自另一个 realm，先转成本 realm 的普通值再比较。 */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/* 在 Node 里模拟浏览器：rubric.js → data.js → engine.js 的加载顺序。 */
function loadBrowser() {
  const sandbox = { console: console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readAsset("rubric.js"), sandbox, { filename: "rubric.js" });
  vm.runInContext(readAsset("data.js"), sandbox, { filename: "data.js" });
  vm.runInContext(readAsset("engine.js"), sandbox, { filename: "engine.js" });
  return sandbox;
}

/* ---------- 配置本身 ---------- */

test("rubric.js：五维顺序、键、标签与满分固定", () => {
  assert.deepEqual(RUBRIC.DIMENSIONS.map((d) => d.key), ["content", "logic", "grammar", "vocab", "punct"]);
  assert.deepEqual(RUBRIC.DIMENSIONS.map((d) => d.label), [
    "内容与任务完成度", "逻辑与结构", "语法准确", "词汇与表达", "标点清晰规范"
  ]);
  assert.deepEqual(RUBRIC.DIMENSIONS.map((d) => d.short), ["内容", "逻辑", "语法", "词汇", "标点"]);
  assert.deepEqual(RUBRIC.MAX, FULL_SCORES);
});

test("rubric.js：TOTAL 等于五维满分之和，为 20", () => {
  assert.equal(RUBRIC.TOTAL, 20);
  assert.equal(
    RUBRIC.DIMENSIONS.reduce((sum, d) => sum + d.max, 0),
    RUBRIC.TOTAL
  );
  assert.equal(
    RUBRIC.KEYS.reduce((sum, key) => sum + RUBRIC.MAX[key], 0),
    RUBRIC.TOTAL
  );
});

test("rubric.js：浏览器挂 window.DESK_RUBRIC，Node 导出同一份数据", () => {
  const sandbox = { console: console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readAsset("rubric.js"), sandbox, { filename: "rubric.js" });
  const browser = sandbox.DESK_RUBRIC;
  assert.deepEqual(plain(browser.MAX), RUBRIC.MAX);
  assert.deepEqual(plain(browser.KEYS), RUBRIC.KEYS);
  assert.equal(browser.TOTAL, RUBRIC.TOTAL);
  assert.deepEqual(plain(browser.DIMENSIONS), RUBRIC.DIMENSIONS);
});

/* ---------- lib/ai.js 从配置派生 ---------- */

test("lib/ai.js：MAX / KEYS 来自配置，且顺序与满分不变", () => {
  assert.deepEqual(MAX, FULL_SCORES);
  assert.deepEqual(KEYS, RUBRIC.KEYS);
  assert.equal(KEYS.reduce((sum, key) => sum + MAX[key], 0), RUBRIC.TOTAL);
});

test("lib/ai.js normalize：按各维满分夹紧并四舍五入取整", () => {
  const r = normalize({
    summary: "ok",
    scores: { content: 99, logic: -4, grammar: 4.6, vocab: "2", punct: 1.4 }
  });
  assert.deepEqual(r.scores, { content: 6, logic: 0, grammar: 5, vocab: 2, punct: 1 });
});

test("lib/ai.js normalize：每个维度上溢到该维满分、下溢到 0", () => {
  for (const key of KEYS) {
    const high = normalize({ summary: "ok", scores: { [key]: 99 } });
    assert.equal(high.scores[key], MAX[key], key + " 上溢");

    const low = normalize({ summary: "ok", scores: { [key]: -99 } });
    assert.equal(low.scores[key], 0, key + " 下溢");
  }
});

test("lib/ai.js normalize：缺分数 / 非数字 / NaN / Infinity 仍按 0 处理", () => {
  const r = normalize({
    summary: "ok",
    scores: { content: "abc", logic: NaN, grammar: Infinity, vocab: undefined, punct: null }
  });
  assert.deepEqual(r.scores, { content: 0, logic: 0, grammar: 0, vocab: 0, punct: 0 });
  assert.deepEqual(Object.keys(r.scores), KEYS);
});

/* ---------- data.js / engine.js 读取同一配置，文案不变 ---------- */

test("data.js：rubric / rubricTotal / 标准提示词都来自 rubric.js", () => {
  const w = loadBrowser();
  const DESK = w.DESK;
  assert.deepEqual(Array.from(DESK.rubric, (d) => d.max), [6, 4, 5, 3, 2]);
  assert.equal(DESK.rubricTotal, 20);
  assert.equal(DESK.bands[0].range, "17–20");
  assert.ok(
    DESK.standardPrompt.includes(
      "【维度与满分】内容与任务完成度 6；逻辑与结构 4；语法准确 5；词汇与表达 3；标点清晰规范 2。五项均为整数，合计 20 分。"
    )
  );
});

test("engine.js：报告总分、维度满分列与导出文案仍为 20 分制", () => {
  const w = loadBrowser();
  const sub = w.DESK.assignment.submissions[0];
  const total = w.Engine.totalOf(sub.scores);
  assert.equal(total, 18);

  const html = w.Engine.reportHTML(sub);
  assert.ok(html.includes("18 / 20"), "报告抬头总分");
  assert.ok(html.includes("<td>内容与任务完成度</td><td class=\"num\">6</td>"), "内容满分列");
  assert.ok(html.includes("<td>标点清晰规范</td><td class=\"num\">2</td>"), "标点满分列");
  assert.ok(html.includes("定档依据"), "定档文案仍在");

  const md = w.Engine.mdStudent(sub);
  assert.ok(md.includes("· 18/20（"), "Markdown 总分");
  assert.ok(md.includes("| 内容与任务完成度 | 6 |"), "Markdown 维度满分");
  assert.ok(md.includes("**总分：18 / 20（"), "Markdown 总分文案");
});
