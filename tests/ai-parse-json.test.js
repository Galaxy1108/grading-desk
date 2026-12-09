"use strict";

/**
 * lib/ai.js 的 parseJSON() / repairJSON() 测试（node:test，零依赖）。
 *
 * 背景：模型（实测 DeepSeek）在长输出时偶发「几乎合法」的 JSON，但 finish_reason
 * 仍是 stop，也没有被 max_tokens 截断。这些瑕疵会让批改整体失败，前端只能显示
 * 兜底的「模型返回异常」。这里把线上真实捕获到的形态固化成回归用例。
 *
 * 覆盖：
 *   - 对象/数组元素之间漏逗号
 *   - 尾随逗号
 *   - 末尾少写闭合括号（最常见）
 *   - 中文引号/中文标点出现在结构位置
 *   - 键名被写成中文（normalize 应忽略，不应崩溃）
 *   - 正文里的中文引号必须原样保留（不能被当成字符串边界）
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const { parseJSON, repairJSON, normalize, extractJSONBody, isRetryableOutput } = require("../lib/ai");

const POINTS = ["介绍是谁", "说明原因", "谈谈影响"];

/* ---------- 正常 JSON 不受影响 ---------- */

test("parseJSON：正常 JSON 原样解析", () => {
  const o = parseJSON('{"a":1,"b":[1,2,3],"c":"文本"}');
  assert.deepEqual(o, { a: 1, b: [1, 2, 3], c: "文本" });
});

test("parseJSON：Markdown 代码块包裹也能解析", () => {
  const o = parseJSON('```json\n{"scores":{"content":6}}\n```');
  assert.deepEqual(o, { scores: { content: 6 } });
});

test("parseJSON：前后带说明文字时截取第一个 { 到最后一个 }", () => {
  const o = parseJSON('好的，结果如下：\n{"scores":{"content":6}}\n希望有帮助。');
  assert.deepEqual(o, { scores: { content: 6 } });
});

/* ---------- 线上捕获的真实瑕疵形态 ---------- */

test("repairJSON：对象属性之间漏逗号", () => {
  const o = parseJSON('{"scores":{"content":6,"logic":4 "grammar":5},"summary":"ok"}');
  assert.deepEqual(o.scores, { content: 6, logic: 4, grammar: 5 });
});

test("repairJSON：数组元素之间漏逗号", () => {
  const o = parseJSON('{"issues":[{"ty":"a"} {"ty":"b"}]}');
  assert.equal(o.issues.length, 2);
  assert.equal(o.issues[1].ty, "b");
});

test("repairJSON：尾随逗号", () => {
  const o = parseJSON('{"scores":{"content":6,},"summary":"ok",}');
  assert.equal(o.scores.content, 6);
  assert.equal(o.summary, "ok");
});

test("repairJSON：末尾少写一个闭合花括号（最常触发的形态）", () => {
  // 真实样本的短小复刻：merge 数组结束后，顶层对象少一个 }
  const broken = '{"scores":{"content":6},"summary":"ok","merge":[{"prompt":"a","answer":"b"}]}';
  const missingOne = broken.slice(0, -1);
  assert.throws(() => JSON.parse(missingOne), /JSON/);
  const o = parseJSON(missingOne);
  assert.equal(o.scores.content, 6);
  assert.equal(o.merge.length, 1);
  assert.equal(o.merge[0].answer, "b");
});

test("repairJSON：末尾停在字符串中间时先闭合字符串", () => {
  const o = parseJSON('{"scores":{"content":6},"summary":"写到一半');
  assert.equal(o.scores.content, 6);
  assert.equal(o.summary, "写到一半");
});

test("repairJSON：嵌套多层括号缺失逐个补齐", () => {
  const o = parseJSON('{"scores":{"content":6},"annotations":[{"para":0,"quote":"hi"');
  assert.equal(o.scores.content, 6);
  assert.equal(o.annotations.length, 1);
  assert.equal(o.annotations[0].quote, "hi");
});

/* ---------- 中文标点 ---------- */

test("repairJSON：键名被中文引号包裹", () => {
  const o = parseJSON('{"scores":{"content":6}，“summary”:“ok”}');
  assert.equal(o.scores.content, 6);
  assert.equal(o.summary, "ok");
});

test("repairJSON：结构位置的中文冒号 / 逗号", () => {
  const o = parseJSON('{"scores":{"content":6},"summary"："ok"}');
  assert.equal(o.summary, "ok");
});

test("repairJSON：正文里的中文引号必须原样保留（不能被当成字符串边界）", () => {
  const src = '{"summary":"学生写道“我很开心”，这是亮点","scores":{"content":6}}';
  const o = parseJSON(src);
  assert.equal(o.summary, "学生写道“我很开心”，这是亮点");
  assert.equal(o.scores.content, 6);
});

test("repairJSON：正文里的中文书名号与逗号原样保留", () => {
  const src = '{"summary":"用《小王子》里的句子，很好","scores":{"content":6}}';
  const o = parseJSON(src);
  assert.equal(o.summary, "用《小王子》里的句子，很好");
});

/* ---------- 与 normalize 联动 ---------- */

test("模型把 evidence 的键写成中文：解析成功，normalize 不崩且五项归零", () => {
  const raw = '{"scores":{"content":6},"evidence":{"内容要点":"x" "篇章结构":"y"},"summary":"ok"}';
  const o = parseJSON(raw);
  assert.equal(o.summary, "ok");
  const r = normalize(o, POINTS);
  assert.deepEqual(r.scores, { content: 6, logic: 0, grammar: 0, vocab: 0, punct: 0 });
  assert.equal(r.evidence.content, "");
});

test("真实失败样本（漏逗号 + 中文键）：repair 后能通过完整的 normalize 校验", () => {
  const raw = [
    '{"scores":{"content":6,"logic":4,"grammar":5,"vocab":3,"punct":2},',
    '"summary":"本文围绕奶奶展开，内容切题。",',
    '"evidence":{"内容要点":"要点完整。" "篇章结构":"层次清楚。"},',
    '"annotations":[{"para":0,"quote":"She grows vegetables","kind":"hi","type":"词汇","note":"好","fix":""}]',
  ].join("");
  const r = normalize(parseJSON(raw), POINTS);
  assert.equal(r.scores.content, 6);
  assert.equal(r.scores.logic, 4);
  assert.equal(r.summary, "本文围绕奶奶展开，内容切题。");
  assert.equal(r.annotations.length, 1);
  assert.equal(r.annotations[0].quote, "She grows vegetables");
});

/* ---------- 确实无法修复时仍要报错 ---------- */

test("parseJSON：完全不是 JSON 时报错，不返回半个对象", () => {
  assert.throws(() => parseJSON("好的，这篇作文我给 15 分。"), /不是有效 JSON/);
});

test("parseJSON：空字符串报错", () => {
  assert.throws(() => parseJSON(""), /不是有效 JSON/);
});

test("parseJSON：缺少 summary 时仍抛「模型没有给出综合评价」（由 normalize 负责）", () => {
  const o = parseJSON('{"scores":{"content":6}}');
  assert.throws(() => normalize(o, POINTS), /综合评价/);
});

/* ---------- DeepSeek JSON Output 的空白 content 行为 ----------
 * 官方文档：开启 json_object 后，若模型输出无法被识别为 JSON，API 会把非 JSON 内容
 * 替换成空格（U+0020），因此 content 可能"只有空格"，而 finish_reason 仍是 stop。
 * 这类响应必须被识别成可重试错误，不能当成成功。 */

test("isRetryableOutput：空白 JSON 错误可重试", () => {
  const err = new Error("模型没有返回可用的 JSON（返回内容为空白），请重试");
  err.code = "EMPTY_JSON";
  assert.equal(isRetryableOutput(err), true);
});

test("isRetryableOutput：截断与非法 JSON 可重试", () => {
  const trunc = new Error("模型输出被截断（达到 8192 token 上限）");
  trunc.code = "TRUNCATED";
  assert.equal(isRetryableOutput(trunc), true);
  assert.equal(isRetryableOutput(new Error("模型输出不是有效 JSON")), true);
});

test("isRetryableOutput：接口错误 / 超时 / 配置错误不重试", () => {
  assert.equal(isRetryableOutput(new Error("模型接口返回 402：Insufficient Balance")), false);
  assert.equal(isRetryableOutput(new Error("模型响应超时")), false);
  assert.equal(isRetryableOutput(new Error("无法连接模型接口：fetch failed")), false);
  assert.equal(isRetryableOutput(null), false);
});

test("extractJSONBody：尾部说明文字不并入 JSON", () => {
  assert.equal(extractJSONBody('前缀 {"a":1} 后缀'), '{"a":1}');
});

test("extractJSONBody：括号未闭合时返回整段供修复", () => {
  assert.equal(extractJSONBody('{"a":{"b":1}'), '{"a":{"b":1}');
});

test("extractJSONBody：文本里没有 { 时返回 null", () => {
  assert.equal(extractJSONBody("这段话里没有任何 JSON"), null);
});

test("parseJSON：字符串内容里的括号不参与深度计算", () => {
  const o = parseJSON('{"summary":"他说「{ 不是括号 }」","scores":{"content":6}}');
  assert.equal(o.summary, "他说「{ 不是括号 }」");
  assert.equal(o.scores.content, 6);
});
