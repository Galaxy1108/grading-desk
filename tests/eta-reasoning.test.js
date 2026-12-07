"use strict";

/**
 * 批改预计用时按「思考强度档位」估算（node:test，零依赖）。
 *
 * 覆盖 public/assets/stats.js 里的三个纯函数：
 *   normalizeGradeReasoning / gradeReasoningLabel / gradeEta
 *
 * 规则：
 *   1. 优先取与当前档位相同的 gradeMs 样本，≥3 条时用同档中位数；
 *   2. 同档不足 3 条时回退到全部历史的中位数；
 *   3. 全部历史也为空时返回 null（详情页显示「通常 1–2 分钟」）；
 *   4. 旧数据没有 gradeReasoning、值未知或大小写不统一时按 default；
 *   5. 中位数在奇数 / 偶数条样本下都正确。
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const { makeWorld } = require("./stats-harness");

const { api } = makeWorld();

/** 造一份作业：entries = [{ ms, level }]；level 不传表示旧数据缺字段。 */
function assignment(entries, id) {
  return {
    id: id || "a1",
    title: "作业",
    submissions: entries.map(function (e, i) {
      const sub = { id: "s" + i, status: "done" };
      if (e.ms !== undefined) sub.gradeMs = e.ms;
      if (e.level !== undefined) sub.gradeReasoning = e.level;
      return sub;
    })
  };
}

test("同档 ≥3 条：用同档历史的中位数，不被其它档位拉偏", () => {
  const assignments = [
    assignment([
      { ms: 90000, level: "high" },
      { ms: 80000, level: "high" },
      { ms: 100000, level: "high" },
      { ms: 20000, level: "low" },
      { ms: 21000, level: "low" },
      { ms: 22000, level: "low" }
    ])
  ];
  const eta = api.gradeEta(assignments, "high");
  assert.deepEqual(JSON.parse(JSON.stringify(eta)), {
    ms: 90000,
    level: "high",
    label: "高",
    basis: "level",
    count: 3
  });
});

test("同档 2 条：不足 3 条时回退全部历史的中位数", () => {
  const assignments = [
    assignment([
      { ms: 90000, level: "high" },
      { ms: 100000, level: "high" },
      { ms: 20000, level: "low" },
      { ms: 30000, level: "low" },
      { ms: 40000, level: "low" }
    ])
  ];
  const eta = api.gradeEta(assignments, "high");
  assert.equal(eta.ms, 40000);
  assert.equal(eta.basis, "all");
  assert.equal(eta.count, 5);
});

test("全部历史为空：返回 null，交给详情页显示「通常 1–2 分钟」", () => {
  assert.equal(api.gradeEta([], "high"), null);
  assert.equal(api.gradeEta([assignment([{ level: "high" }])], "high"), null);
  assert.equal(api.gradeEta([assignment([{ ms: 0 }, { ms: -1 }, { ms: "x" }])], "high"), null);
  assert.equal(api.gradeEta([{ id: "no-subs" }, null, undefined], "high"), null);
});

test("default 与未知值都按 default 处理，并参与同档样本", () => {
  const assignments = [
    assignment([
      { ms: 70000 }, // 旧数据：没有 gradeReasoning
      { ms: 80000, level: "default" },
      { ms: 90000, level: "DEFAULT" },
      { ms: 20000, level: "low" }
    ])
  ];
  const fromDefault = api.gradeEta(assignments, "default");
  assert.equal(fromDefault.level, "default");
  assert.equal(fromDefault.label, "默认");
  assert.equal(fromDefault.ms, 80000);
  assert.equal(fromDefault.basis, "level");
  assert.equal(fromDefault.count, 3);

  const fromUnknown = api.gradeEta(assignments, "turbo");
  assert.equal(fromUnknown.level, "default");
  assert.equal(fromUnknown.label, "默认");
  assert.equal(fromUnknown.ms, fromDefault.ms);

  // 当前档位缺省 / 空串同样按 default；样本里的未知档位也归 default。
  const withBogusSample = [assignment([
    { ms: 70000, level: "turbo" },
    { ms: 80000, level: "default" },
    { ms: 90000 }
  ])];
  assert.equal(api.gradeEta(withBogusSample, "").count, 3);
  assert.equal(api.gradeEta(withBogusSample, null).ms, 80000);
});

test("中位数：奇数条取中间值，偶数条取中间两条的平均值", () => {
  const odd = [assignment([
    { ms: 3000, level: "medium" },
    { ms: 1000, level: "medium" },
    { ms: 2000, level: "medium" }
  ])];
  assert.equal(api.gradeEta(odd, "medium").ms, 2000);

  const even = [assignment([
    { ms: 4000, level: "medium" },
    { ms: 1000, level: "medium" },
    { ms: 3000, level: "medium" },
    { ms: 2000, level: "medium" }
  ])];
  assert.equal(api.gradeEta(even, "medium").ms, 2500);
});

test("多份作业的历史一起参与统计；重新批改中的旧 gradeMs 仍是有效样本", () => {
  const assignments = [
    assignment([{ ms: 30000, level: "low" }, { ms: 31000, level: "low" }], "a1"),
    {
      id: "a2",
      title: "作业 2",
      submissions: [
        { id: "s9", status: "grading", gradeMs: 32000, gradeReasoning: "low" }
      ]
    }
  ];
  const eta = api.gradeEta(assignments, "low");
  assert.equal(eta.ms, 31000);
  assert.equal(eta.basis, "level");
  assert.equal(eta.count, 3);
});
