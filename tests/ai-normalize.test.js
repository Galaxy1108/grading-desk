"use strict";

/**
 * lib/ai.js 的 normalize() 测试（node:test，零依赖）。
 *
 * normalize 接收已经 JSON.parse 过的模型结果，负责：五项分数夹紧取整、
 * 字段补全、数量上限、枚举回落、非法/缺字段容错。JSON 解析本身在
 * parseJSON()（未导出）里完成，这里只覆盖 normalize 的契约。
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const { normalize, MAX, KEYS } = require("../lib/ai");

const FULL_SCORES = { content: 6, logic: 4, grammar: 5, vocab: 3, punct: 2 };

function base(extra) {
  return Object.assign({ scores: Object.assign({}, FULL_SCORES), summary: "总体不错" }, extra || {});
}

/* ---------- 分数夹紧 ---------- */

test("MAX / KEYS：五维满分仍是 6/4/5/3/2", () => {
  assert.deepEqual(MAX, FULL_SCORES);
  assert.deepEqual(KEYS, ["content", "logic", "grammar", "vocab", "punct"]);
});

test("normalize：分数夹紧到 0–满分并四舍五入取整", () => {
  const r = normalize({
    summary: "ok",
    scores: { content: 99, logic: -4, grammar: 4.6, vocab: "2", punct: 1.4 }
  });
  assert.deepEqual(r.scores, { content: 6, logic: 0, grammar: 5, vocab: 2, punct: 1 });
});

test("normalize：非数字 / NaN / Infinity / 缺失分数按 0 处理", () => {
  const r = normalize({
    summary: "ok",
    scores: { content: "abc", logic: NaN, grammar: Infinity, vocab: undefined, punct: null }
  });
  assert.deepEqual(r.scores, { content: 0, logic: 0, grammar: 0, vocab: 0, punct: 0 });
});

test("normalize：scores 缺失或不是对象时补全为五项 0", () => {
  for (const scores of [undefined, null, "x", [], 42]) {
    const r = normalize({ summary: "ok", scores: scores });
    assert.deepEqual(r.scores, { content: 0, logic: 0, grammar: 0, vocab: 0, punct: 0 });
    assert.deepEqual(Object.keys(r.scores), KEYS);
  }
});

test("normalize：scores 里多余的键被丢弃", () => {
  const r = normalize(base({ scores: Object.assign({ extra: 9, total: 20 }, FULL_SCORES) }));
  assert.deepEqual(Object.keys(r.scores).sort(), KEYS.slice().sort());
  assert.ok(!("extra" in r.scores));
  assert.ok(!("total" in r.scores));
});

/* ---------- 非法结果 / 缺 summary ---------- */

test("normalize：结果不是对象（含数组、null、字符串）时抛错", () => {
  for (const bad of [null, undefined, "not-json", 42, true]) {
    assert.throws(() => normalize(bad), /模型输出为空/, "输入: " + JSON.stringify(bad));
  }
  // 数组能通过对象校验，但因为没有 summary 仍在下一步被拒绝
  assert.throws(() => normalize([]), /综合评价/);
});

test("normalize：缺少或空的 summary 抛错", () => {
  assert.throws(() => normalize({ scores: {} }), /综合评价/);
  assert.throws(() => normalize({ scores: {}, summary: "" }), /综合评价/);
  assert.throws(() => normalize({ scores: {}, summary: "   \n\t " }), /综合评价/);
});

test("normalize：summary 会去空白并转成字符串", () => {
  assert.equal(normalize({ summary: "  还行  " }).summary, "还行");
  assert.equal(normalize({ summary: 42 }).summary, "42");
});

/* ---------- task ---------- */

test("normalize：task 按题目要点数量对齐，非法 state 回落 partial", () => {
  const points = ["点一", "点二", "点三"];
  const r = normalize(
    base({
      task: [
        { state: "done", evidence: "写了" },
        { state: "bogus", evidence: 5 },
        null,
        { state: "missing", evidence: "多出来的一项" }
      ]
    }),
    points
  );

  assert.equal(r.task.length, 3);
  assert.deepEqual(r.task, [
    { state: "done", evidence: "写了" },
    { state: "partial", evidence: "5" },
    { state: "partial", evidence: "" }
  ]);
});

test("normalize：没有题目要点时 task 为空数组", () => {
  assert.deepEqual(normalize(base({ task: [{ state: "done" }] })).task, []);
  assert.deepEqual(normalize(base({ task: [{ state: "done" }] }), []).task, []);
  assert.deepEqual(normalize(base({ task: "x" }), ["p"]).task, [{ state: "partial", evidence: "" }]);
});

/* ---------- annotations ---------- */

test("normalize：annotations 过滤空 quote、限制 14 条、补全默认字段", () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ quote: "q" + i, note: "n" + i }));
  const r = normalize(
    base({
      annotations: [
        { quote: "   ", note: "空引用应被过滤" },
        null,
        { quote: "real", para: -3, kind: "weird", type: "", note: "", fix: "" },
        ...many
      ]
    })
  );

  assert.equal(r.annotations.length, 14);
  assert.deepEqual(r.annotations[0], {
    para: 0,
    quote: "real",
    kind: "q",
    type: "批注",
    note: "",
    fix: ""
  });
  assert.equal(r.annotations[1].quote, "q0");
});

test("normalize：annotations 保留合法 kind 与段落下标", () => {
  const r = normalize(
    base({
      annotations: [
        { quote: "a", kind: "hi", para: 2, type: "亮点", note: "好", fix: "" },
        { quote: "b", kind: "del", para: "1", type: "语法", note: "改", fix: "was" }
      ]
    })
  );
  assert.equal(r.annotations[0].kind, "hi");
  assert.equal(r.annotations[0].para, 2);
  assert.equal(r.annotations[1].kind, "del");
  assert.equal(r.annotations[1].para, 1);
});

test("normalize：annotations 非数组时为空数组", () => {
  assert.deepEqual(normalize(base({ annotations: "x" })).annotations, []);
  assert.deepEqual(normalize(base({ annotations: {} })).annotations, []);
});

/* ---------- 列表数量上限 ---------- */

test("normalize：issues / strengths / upgrades / chunks / merge 有数量上限并补全字段", () => {
  const fill = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const r = normalize(
    base({
      issues: fill(12, (i) => ({ orig: "o" + i })),
      strengths: fill(9, (i) => ({ en: "e" + i })),
      upgrades: fill(9, () => ({})),
      chunks: fill(10, () => ({})),
      merge: fill(5, (i) => ({ prompt: "p" + i }))
    })
  );

  assert.equal(r.issues.length, 8);
  assert.deepEqual(r.issues[0], { orig: "o0", ty: "表达", fix: "", why: "" });
  assert.equal(r.strengths.length, 6);
  assert.deepEqual(r.strengths[0], { en: "e0", why: "", use: "" });
  assert.equal(r.upgrades.length, 6);
  assert.deepEqual(r.upgrades[0], { from: "", to: "", zh: "" });
  assert.equal(r.chunks.length, 8);
  assert.deepEqual(r.chunks[0], { en: "", zh: "", ex: "" });
  assert.equal(r.merge.length, 3);
  assert.deepEqual(r.merge[0], { prompt: "p0", answer: "" });
});

test("normalize：fixes 只保留 now/then 前 4 条，非数组补空", () => {
  const r = normalize(base({ fixes: { now: [1, 2, 3, 4, 5], then: "x" } }));
  assert.deepEqual(r.fixes.now, ["1", "2", "3", "4"]);
  assert.deepEqual(r.fixes.then, []);

  assert.deepEqual(normalize(base({ fixes: null })).fixes, { now: [], then: [] });
  assert.deepEqual(normalize(base({ fixes: [] })).fixes, { now: [], then: [] });
});

/* ---------- evidence 与缺省字段 ---------- */

test("normalize：evidence 五项都输出字符串", () => {
  const r = normalize(base({ evidence: { content: "有内容", grammar: 3 } }));
  assert.deepEqual(r.evidence, { content: "有内容", logic: "", grammar: "3", vocab: "", punct: "" });
  assert.deepEqual(normalize(base({ evidence: null })).evidence, {
    content: "",
    logic: "",
    grammar: "",
    vocab: "",
    punct: ""
  });
});

test("normalize：缺省字段被补全为空字符串/空数组", () => {
  const r = normalize(base());
  assert.equal(r.summary, "总体不错");
  assert.equal(r.lever, "");
  assert.equal(r.handwriting, "");
  assert.equal(r.rewrite, "");
  assert.deepEqual(r.task, []);
  assert.deepEqual(r.annotations, []);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.strengths, []);
  assert.deepEqual(r.upgrades, []);
  assert.deepEqual(r.chunks, []);
  assert.deepEqual(r.fixes, { now: [], then: [] });
  assert.deepEqual(r.merge, []);
  assert.deepEqual(Object.keys(r).sort(), [
    "annotations", "chunks", "evidence", "fixes", "handwriting", "issues", "lever",
    "merge", "rewrite", "scores", "strengths", "summary", "task", "upgrades"
  ]);
});

test("normalize：所有数组/对象字段传 null 或错误类型时不抛错", () => {
  const r = normalize({
    summary: "ok",
    scores: [],
    task: "x",
    evidence: [],
    annotations: {},
    issues: null,
    strengths: 1,
    upgrades: false,
    chunks: "y",
    merge: 0,
    fixes: []
  });
  assert.deepEqual(r.scores, { content: 0, logic: 0, grammar: 0, vocab: 0, punct: 0 });
  assert.deepEqual(r.task, []);
  assert.deepEqual(r.evidence, { content: "", logic: "", grammar: "", vocab: "", punct: "" });
  assert.deepEqual(r.annotations, []);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.strengths, []);
  assert.deepEqual(r.upgrades, []);
  assert.deepEqual(r.chunks, []);
  assert.deepEqual(r.merge, []);
  assert.deepEqual(r.fixes, { now: [], then: [] });
});
