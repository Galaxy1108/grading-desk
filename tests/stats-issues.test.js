"use strict";

/**
 * public/assets/stats.js：issueStats（问题分类统计）与 classDimAvgs（同班五维均分）。
 * 数据全部构造，不读 data/；批注回退走 E.annotationsOf 的桩。
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  makeWorld,
  makeSub,
  makeAssignment,
  roster,
  plain
} = require("./stats-harness");

/* ---------------- issueStats ---------------- */

test("issueStats：空列表返回空结构", () => {
  const { api } = makeWorld();
  assert.deepEqual(plain(api.issueStats([])), { total: 0, rows: [], n: 0 });
});

test("issueStats：按主类聚合、拆分子类、取首个带改法的例子，并按数量排序", () => {
  const { api } = makeWorld();
  const list = [
    {
      s: {
        issues: [
          { ty: "语法 · 时态", orig: "go", fix: "went" },
          { ty: "词汇", orig: "big", fix: "huge" }
        ]
      }
    },
    {
      s: {
        issues: [
          { ty: "语法 · 拼写", orig: "recieve", fix: "receive" },
          { ty: "语法 · 时态" },
          { ty: "表达" },
          { ty: "表达" }
        ]
      }
    },
    { s: {} }
  ];

  const out = plain(api.issueStats(list));
  assert.equal(out.total, 6);
  assert.equal(out.n, 3);
  assert.deepEqual(out.rows, [
    { cat: "语法", n: 3, sub: "时态", ex: { ty: "语法 · 时态", orig: "go", fix: "went" } },
    { cat: "表达", n: 2, sub: "", ex: null },
    { cat: "词汇", n: 1, sub: "", ex: { ty: "词汇", orig: "big", fix: "huge" } }
  ]);
});

test("issueStats：兼容“语法·时态”这类没有空格的写法", () => {
  const { api } = makeWorld();
  const list = [
    { s: { issues: [{ ty: "语法·时态" }] } },
    { s: { issues: [{ ty: "语法  ·  拼写" }] } },
    { s: { issues: [{ ty: "语法 · " }] } }
  ];

  const out = plain(api.issueStats(list));
  assert.equal(out.total, 3);
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].cat, "语法");
  assert.equal(out.rows[0].n, 3);
  assert.equal(out.rows[0].sub, "时态", "子类打平时保留先出现的那个");
});

test("issueStats：缺少 ty 的问题归到“表达”", () => {
  const { api } = makeWorld();
  const out = plain(api.issueStats([
    { s: { issues: [{ orig: "a", fix: "b" }] } },
    { s: { issues: [{ ty: "", orig: "c", fix: "d" }] } },
    { s: { issues: [{ ty: null }] } }
  ]));

  assert.equal(out.total, 3);
  assert.deepEqual(out.rows, [
    { cat: "表达", n: 3, sub: "", ex: { orig: "a", fix: "b" } }
  ]);
});

test("issueStats：没有 issues 时回退到已删除类批注（k=del），并映射字段", () => {
  const w = makeWorld();
  const sub = { essay: "An essay." };
  w.annotate(sub, [
    { k: "del", ty: "语法 · 主谓一致", text: "he go", fix: "he goes", note: "第三人称单数" },
    { k: "ins", ty: "词汇", text: "x", fix: "y", note: "" },
    { k: "del", ty: "语法", text: "a", fix: "b", note: "n" }
  ]);

  const out = plain(w.api.issueStats([{ s: sub }]));
  assert.equal(out.total, 2, "只统计 k=del 的批注");
  assert.equal(out.n, 1);
  assert.deepEqual(out.rows, [{
    cat: "语法",
    n: 2,
    sub: "主谓一致",
    ex: { ty: "语法 · 主谓一致", orig: "he go", fix: "he goes", why: "第三人称单数" }
  }]);
  assert.equal(w.annotationCalls(), 1);
});

test("issueStats：有 issues 时不读取批注", () => {
  const w = makeWorld();
  const sub = { essay: "text", issues: [{ ty: "语法", orig: "a", fix: "b" }] };
  w.annotate(sub, [{ k: "del", ty: "表达", text: "x", fix: "y", note: "" }]);

  const before = w.annotationCalls();
  const out = plain(w.api.issueStats([{ s: sub }]));
  assert.equal(w.annotationCalls(), before, "优先用模型返回的 issues");
  assert.equal(out.total, 1);
  assert.equal(out.rows[0].cat, "语法");
});

test("issueStats：回退批注里没有 del 时为空统计", () => {
  const w = makeWorld();
  const sub = { essay: "text" };
  w.annotate(sub, [
    { k: "ins", ty: "词汇", text: "x", fix: "y", note: "" },
    { k: "rewrite", ty: "表达", text: "p", fix: "q", note: "" }
  ]);

  const out = plain(w.api.issueStats([{ s: sub }]));
  assert.deepEqual(out, { total: 0, rows: [], n: 1 });
  assert.equal(w.annotationCalls(), 1);
});

test("issueStats：例子只取第一条同时带原文和改法的记录", () => {
  const { api } = makeWorld();
  const out = plain(api.issueStats([{
    s: {
      issues: [
        { ty: "表达", orig: "x" },
        { ty: "表达", orig: "y", fix: "z" },
        { ty: "表达", orig: "p", fix: "q" }
      ]
    }
  }]));

  assert.equal(out.total, 3);
  assert.deepEqual(out.rows[0].ex, { ty: "表达", orig: "y", fix: "z" });
});

test("issueStats：不修改传入的 issues 数组", () => {
  const { api } = makeWorld();
  const issues = [{ ty: "语法 · 时态", orig: "a", fix: "b" }, { ty: "词汇" }];
  api.issueStats([{ s: { issues: issues } }]);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues[0], { ty: "语法 · 时态", orig: "a", fix: "b" });
});

/* ---------------- classDimAvgs ---------------- */

function dimWorld() {
  return makeWorld({
    roster: [roster("甲", "一班"), roster("乙", "一班"), roster("丙", "二班")],
    assignments: [makeAssignment("a", {
      submissions: [
        makeSub("甲", 0, { scores: { content: 5, logic: 2, grammar: 3, vocab: 1, punct: 1 } }),
        makeSub("乙", 0, { scores: { content: 4, logic: 3, grammar: 4, vocab: 2, punct: 2 } }),
        makeSub("丙", 0, { scores: { content: 1, logic: 1, grammar: 1, vocab: 1, punct: 1 } })
      ]
    })]
  });
}

test("classDimAvgs：只统计同班其他学生，并排除自己", () => {
  const w = dimWorld();
  const out = plain(w.api.classDimAvgs("一班", "甲|一班"));

  assert.deepEqual(out, {
    __n: 1,
    content: 4,
    logic: 3,
    grammar: 4,
    vocab: 2,
    punct: 2
  });
});

test("classDimAvgs：没有同班同伴时返回 null", () => {
  const w = makeWorld({
    roster: [roster("甲", "一班")],
    assignments: [makeAssignment("a", {
      submissions: [makeSub("甲", 0, { scores: { content: 5, logic: 2, grammar: 3, vocab: 1, punct: 1 } })]
    })]
  });
  assert.equal(w.api.classDimAvgs("一班", "甲|一班"), null);
  assert.equal(w.api.classDimAvgs("不存在的班", "甲|一班"), null);
});

test("classDimAvgs：匿名 / 未完成 / 无评分字段的同班提交不计入", () => {
  const w = makeWorld({
    roster: [roster("甲", "一班"), roster("乙", "一班"), roster("丙", "一班"), roster("丁", "一班")],
    assignments: [makeAssignment("a", {
      submissions: [
        makeSub("甲", 0, { scores: { content: 6, logic: 4, grammar: 5, vocab: 3, punct: 2 } }),
        makeSub("乙", 0, { scores: { content: 3, logic: 2, grammar: 3, vocab: 1, punct: 1 } }),
        makeSub("丙", 0, { anon: true, scores: { content: 6, logic: 4, grammar: 5, vocab: 3, punct: 2 } }),
        makeSub("丁", 0, { status: "pending", scores: { content: 6, logic: 4, grammar: 5, vocab: 3, punct: 2 } })
      ]
    })]
  });

  const out = plain(w.api.classDimAvgs("一班", "甲|一班"));
  assert.deepEqual(out, { __n: 1, content: 3, logic: 2, grammar: 3, vocab: 1, punct: 1 });
});
