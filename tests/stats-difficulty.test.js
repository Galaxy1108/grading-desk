"use strict";

/**
 * public/assets/stats.js：assignmentDifficulty（静态题目难度）。
 *
 * 规则（见 AGENTS.md 第 8 节）：
 * - 只用这道题之前、同班（若作业有班级）的已完成提交做基线；
 * - 本次得分 − 该生此前均分（向全局均分收缩 3 条虚拟样本）的中位数取反，正值表示偏难；
 * - 样本量收缩 n/(n+8)；要求 n≥8 且至少 5 名参赛学生有历史分，否则返回 null。
 *
 * 断言用精确值，因为夹具里的分数都是整数且均值处处可整除；
 * 收缩系数用 closeTo 兜浮点。
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  makeWorld,
  makeSub,
  makeAssignment,
  roster,
  names,
  plain,
  closeTo
} = require("./stats-harness");

/** 8 人前置作业（默认 12 分）+ 8 人目标作业（默认 10 分），全部同班「未分班」。 */
function twoAssignments(priorTotal, targetTotal, count) {
  const n = count || 8;
  const list = names(n, "学生");
  return makeWorld({
    assignments: [
      makeAssignment("p", { title: "前置作业", submissions: list.map((x) => makeSub(x, priorTotal)) }),
      makeAssignment("t", { title: "目标作业", submissions: list.map((x) => makeSub(x, targetTotal)) })
    ]
  });
}

function difficulty(world, index) {
  return world.api.assignmentDifficulty(world.S.assignments[index]);
}

/* ---------------- 返回 null 的条件 ---------------- */

test("assignmentDifficulty：不在 S.assignments 里的对象返回 null", () => {
  const w = twoAssignments(12, 10);
  const detached = makeAssignment("detached", {
    submissions: names(8, "学生").map((x) => makeSub(x, 10))
  });
  assert.equal(w.api.assignmentDifficulty(detached), null);
});

test("assignmentDifficulty：它是第一道题（没有更早的数据）返回 null", () => {
  const w = makeWorld({
    assignments: [makeAssignment("only", {
      submissions: names(8, "学生").map((x) => makeSub(x, 10))
    })]
  });
  assert.equal(difficulty(w, 0), null);
});

test("assignmentDifficulty：参赛人数 n<8 返回 null", () => {
  const w = makeWorld({
    assignments: [
      makeAssignment("p", { submissions: names(8, "老").map((x) => makeSub(x, 12)) }),
      makeAssignment("t", { submissions: names(7, "新").map((x) => makeSub(x, 10)) })
    ]
  });
  assert.equal(difficulty(w, 1), null);
});

test("assignmentDifficulty：前置样本少于 5 条返回 null", () => {
  const w = makeWorld({
    assignments: [
      makeAssignment("p", { submissions: names(4, "老").map((x) => makeSub(x, 12)) }),
      makeAssignment("t", { submissions: names(8, "学生").map((x) => makeSub(x, 10)) })
    ]
  });
  assert.equal(difficulty(w, 1), null, "前置均分只有 4 条时无法定基线");
});

test("assignmentDifficulty：前置样本够但参赛学生里有历史分的不足 5 人时返回 null", () => {
  const priorNames = names(6, "老人");
  const w = makeWorld({
    assignments: [
      makeAssignment("p", { submissions: priorNames.map((x) => makeSub(x, 12)) }),
      makeAssignment("t", {
        submissions: priorNames.slice(0, 4).map((x) => makeSub(x, 10))
          .concat(names(4, "新人").map((x) => makeSub(x, 10)))
      })
    ]
  });
  assert.equal(difficulty(w, 1), null, "withPrior=4 < 5");
});

/* ---------------- 数值与标签 ---------------- */

test("assignmentDifficulty：低于自身历史均分 → 正难度指数（偏难）", () => {
  const w = twoAssignments(12, 10);
  const info = difficulty(w, 1);

  assert.deepEqual(plain(info), {
    n: 8,
    prior: 8,
    d: 1,
    elo: 1025,
    level: "偏难",
    conf: "中等"
  });
});

test("assignmentDifficulty：高于自身历史均分 → 负难度指数（偏易）", () => {
  const w = twoAssignments(12, 14);
  const info = difficulty(w, 1);

  assert.equal(info.d, -1);
  assert.equal(info.elo, 975);
  assert.equal(info.level, "偏易");
  assert.equal(info.n, 8);
  assert.equal(info.prior, 8);
});

test("assignmentDifficulty：与历史均分持平 → 0，标为适中", () => {
  const w = twoAssignments(12, 12);
  const info = difficulty(w, 1);

  // gap = −medianOf([...])，中位数为 0 时得到 −0，用 === 比较（−0 === 0）。
  assert.equal(info.d === 0, true);
  assert.equal(info.elo, 1000);
  assert.equal(info.level, "适中");
});

test("assignmentDifficulty：难度档位边界 0.5 / −0.5 取到偏难与偏易", () => {
  const hard = difficulty(twoAssignments(12, 11), 1);
  assert.equal(hard.d, 0.5);
  assert.equal(hard.level, "偏难", "d>=0.5 判偏难");
  assert.equal(hard.elo, 1013);

  const easy = difficulty(twoAssignments(12, 13), 1);
  assert.equal(easy.d, -0.5);
  assert.equal(easy.level, "偏易", "d<=−0.5 判偏易");
  assert.equal(easy.elo, 988);
});

test("assignmentDifficulty：n=16 时按 n/(n+8) 收缩，置信度升到较高", () => {
  const w = twoAssignments(12, 10, 16);
  const info = difficulty(w, 1);

  assert.equal(info.n, 16);
  assert.equal(info.prior, 16);
  assert.equal(info.conf, "较高");
  closeTo(info.d, 4 / 3, 1e-12);
  assert.equal(info.elo, 1033);
  assert.equal(info.level, "偏难");
});

test("assignmentDifficulty：多道前置作业时用逐生历史均分，并向全局均分收缩", () => {
  const list = names(8, "学生");
  const w = makeWorld({
    assignments: [
      makeAssignment("p1", { submissions: list.map((x) => makeSub(x, 12)) }),
      makeAssignment("p2", { submissions: list.map((x) => makeSub(x, 14)) }),
      makeAssignment("t", { submissions: list.map((x) => makeSub(x, 10)) })
    ]
  });

  const info = difficulty(w, 2);
  // 逐生历史均分 13，全局均分 13 → 预期 13；目标 10 → 残差 −3 → d = 3 × 8/16。
  closeTo(info.d, 1.5, 1e-12);
  assert.equal(info.n, 8);
  assert.equal(info.prior, 8);
  assert.equal(info.elo, 1038);
  assert.equal(info.level, "偏难");
});

/* ---------------- 无未来信息泄漏 ---------------- */

test("assignmentDifficulty：不改用这道题之后的数据（无未来信息泄漏）", () => {
  const w = twoAssignments(12, 10);
  const beforeTarget = plain(difficulty(w, 1));
  const beforePrior = plain(difficulty(w, 0));

  w.addAssignment(makeAssignment("future", {
    submissions: names(8, "学生").map((x) => makeSub(x, 0))
  }));

  assert.deepEqual(difficulty(w, 0), null, "第一道题仍然没有可用的历史基线");
  assert.deepEqual(plain(difficulty(w, 1)), beforeTarget, "追加未来作业不应改变已有题目的难度");
  assert.deepEqual(plain(difficulty(w, 0)), beforePrior);
});

test("assignmentDifficulty：同一道题继续批改（追加提交）会改变它自己的难度，但不影响更早的题", () => {
  const w = twoAssignments(12, 10);
  const beforePrior = plain(difficulty(w, 0));

  w.S.assignments[1].submissions.push(makeSub("后补学生", 0));
  const after = difficulty(w, 1);

  assert.equal(after.n, 9, "目标题的样本量会随批改增加");
  assert.deepEqual(plain(difficulty(w, 0)), beforePrior, "更早的题只看到自己之前的数据");
});

/* ---------------- 班级口径 ---------------- */

test("assignmentDifficulty：作业有班级时只用同班的前置成绩和同班参赛者", () => {
  const oneNames = names(8, "一班");
  const twoNames = names(8, "二班");
  const w = makeWorld({
    roster: oneNames.map((x) => roster(x, "一班")).concat(twoNames.map((x) => roster(x, "二班"))),
    assignments: [
      makeAssignment("p1", { cls: "一班", submissions: oneNames.map((x) => makeSub(x, 12)) }),
      makeAssignment("p2", { cls: "二班", submissions: twoNames.map((x) => makeSub(x, 4)) }),
      makeAssignment("t", {
        cls: "一班",
        submissions: oneNames.map((x) => makeSub(x, 10))
          .concat(twoNames.slice(0, 2).map((x) => makeSub(x, 2)))
      })
    ]
  });

  const info = difficulty(w, 2);
  assert.equal(info.n, 8, "别班提交不计入本班题目的样本量");
  assert.equal(info.prior, 8);
  assert.equal(info.d, 1, "基线只该用一班的历史（12 分），不能被二班的 4 分拉低");
  assert.equal(info.level, "偏难");
});

test("assignmentDifficulty：作业没有班级时按全年级混班口径计算", () => {
  const oneNames = names(8, "一班");
  const twoNames = names(8, "二班");
  const w = makeWorld({
    roster: oneNames.map((x) => roster(x, "一班")).concat(twoNames.map((x) => roster(x, "二班"))),
    assignments: [
      makeAssignment("p1", { submissions: oneNames.map((x) => makeSub(x, 12)) }),
      makeAssignment("p2", { submissions: twoNames.map((x) => makeSub(x, 4)) }),
      makeAssignment("t", {
        submissions: oneNames.map((x) => makeSub(x, 10))
          .concat(twoNames.slice(0, 2).map((x) => makeSub(x, 2)))
      })
    ]
  });

  const info = difficulty(w, 2);
  assert.equal(info.n, 10);
  assert.equal(info.prior, 10);
  // 全局均分 8，收缩后一班预期 9、二班预期 7；残差 [1×8, −5×2] → 中位数 1 → d = −10/18。
  closeTo(info.d, -10 / 18, 1e-12);
  assert.equal(info.level, "偏易");
});

/* ---------------- 数据清洗 ---------------- */

test("assignmentDifficulty：同一学生重复提交只算一人，取第一条完成提交", () => {
  const list = names(8, "学生");
  const targetSubs = [];
  list.forEach((x) => {
    targetSubs.push(makeSub(x, 10, { submitted: "2026-02-01" }));
    targetSubs.push(makeSub(x, 20, { submitted: "2026-02-02" }));
  });
  const w = makeWorld({
    assignments: [
      makeAssignment("p", { submissions: list.map((x) => makeSub(x, 12)) }),
      makeAssignment("t", { submissions: targetSubs })
    ]
  });

  const info = difficulty(w, 1);
  assert.equal(info.n, 8, "提交条数 16，但只有 8 名学生");
  assert.equal(info.prior, 8);
  assert.equal(info.d, 1, "只取第一条提交（10 分），不是后补的 20 分");
});

test("assignmentDifficulty：匿名、未完成、无评分字段的提交都不参与统计", () => {
  const list = names(8, "学生");
  const w = makeWorld({
    assignments: [
      makeAssignment("p", {
        submissions: list.map((x) => makeSub(x, 12))
          .concat([
            makeSub("匿名甲", 20, { anon: true }),
            makeSub("迟交甲", 20, { status: "pending" })
          ])
      }),
      makeAssignment("t", {
        submissions: list.map((x) => makeSub(x, 10))
          .concat([
            makeSub("匿名乙", 0, { anon: true }),
            makeSub("迟交乙", 0, { status: "pending" }),
            makeSub("没分", 0, { scores: null })
          ])
      })
    ]
  });

  const info = difficulty(w, 1);
  assert.equal(info.n, 8);
  assert.equal(info.prior, 8);
  assert.equal(info.d, 1, "异常提交不会污染基线或残差");
});
