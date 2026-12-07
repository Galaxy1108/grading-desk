"use strict";

/**
 * 批量核对：名单内自动入库的判定，以及混合班级（班级为空）的等级分口径。
 *
 * 1. public/assets/batch-plan.js 是纯函数模块，用 node:vm 在沙箱里加载；
 *    覆盖姓名匹配 / 姓名空 / 正文空 / 学号不符 / 题目班级预填 / 混合留空。
 * 2. studentIndex 的班内口径复用 tests/stats-harness.js（与 stats.js 的真实源码对接），
 *    只断言「班级为空的提交不参与班内等级分」这一条取舍。
 * 数据全部在测试里构造，不读写 data/。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {
  makeWorld,
  makeSub,
  makeAssignment,
  roster,
  plain
} = require("./stats-harness");

const PLAN_PATH = path.join(__dirname, "..", "public", "assets", "batch-plan.js");

function loadPlan() {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(PLAN_PATH, "utf8"), sandbox, { filename: PLAN_PATH });
  return sandbox.window.DESK_MOD.batchPlan;
}

const PLAN = loadPlan();

const ROSTER = [
  { id: "st_1", name: "王小雨", no: "07", class: "九年级（1）班" },
  { id: "st_2", name: "李昊", no: "", class: "九年级（2）班" },
  { id: "st_3", name: "陈墨", no: "11", class: "九年级（1）班" },
  { id: "st_4", name: "陈墨", no: "12", class: "九年级（2）班" }
];

function plan(name, no, text, assignmentClass) {
  return PLAN.planRow(
    { name: name, no: no, text: text },
    { roster: ROSTER, assignmentClass: assignmentClass || "" }
  );
}

/* ---------------- 模块形态 ---------------- */

test("batch-plan.js：暴露 rosterMatch 与 planRow，不覆盖其它模块", () => {
  const sandbox = { window: { DESK_MOD: { views: { alive: true } } } };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(PLAN_PATH, "utf8"), sandbox, { filename: PLAN_PATH });
  const mod = sandbox.window.DESK_MOD;
  assert.equal(typeof mod.batchPlan.rosterMatch, "function");
  assert.equal(typeof mod.batchPlan.planRow, "function");
  assert.equal(typeof mod.batchPlan.normalizeClass, "function");
  assert.deepEqual(JSON.parse(JSON.stringify(mod.views)), { alive: true });
});

/* ---------------- 是否自动入库 ---------------- */

test("名单内姓名匹配、正文非空 → 自动入库，班级取名单班级", () => {
  const p = plan("王小雨", "07", "I have a dream.");
  assert.equal(p.auto, true);
  assert.equal(p.reason, "matched");
  assert.equal(p.known.id, "st_1");
  assert.equal(p.cls, "九年级（1）班");
});

test("姓名不匹配 → 留在待确认列表", () => {
  const p = plan("赵新同学", "", "I have a dream.");
  assert.equal(p.auto, false);
  assert.equal(p.reason, "unmatched");
  assert.equal(p.known, null);
});

test("姓名未识别（空）→ 留在待确认列表", () => {
  const p = plan("", "", "I have a dream.");
  assert.equal(p.auto, false);
  assert.equal(p.reason, "noname");
});

test("名单内但正文为空 → 不自动入库，留在待确认列表", () => {
  const p = plan("王小雨", "07", "   \n\n ");
  assert.equal(p.auto, false);
  assert.equal(p.reason, "empty-body");
  assert.equal(p.known.id, "st_1");
});

test("学号不符（同名两人、学号对不上）→ 留在待确认列表", () => {
  const p = plan("陈墨", "99", "I have a dream.");
  assert.equal(p.auto, false);
  assert.equal(p.reason, "unmatched");
  assert.equal(p.known, null);
});

test("同名两人但学号能对上 → 自动入库，命中对应学号那一条", () => {
  const p = plan("陈墨", "12", "I have a dream.");
  assert.equal(p.auto, true);
  assert.equal(p.known.id, "st_4");
  assert.equal(p.cls, "九年级（2）班");
});

test("同名两人且没有学号、题目班级能区分 → 按班级命中", () => {
  const p = plan("陈墨", "", "I have a dream.", "九年级（1）班");
  assert.equal(p.auto, true);
  assert.equal(p.known.id, "st_3");
});

/* ---------------- 班级预填 ---------------- */

test("题目指定班级时，名单外的一行预填该班级", () => {
  const p = plan("赵新同学", "", "Hello.", "九年级（3）班");
  assert.equal(p.auto, false);
  assert.equal(p.cls, "九年级（3）班");
});

test("混合班级（题目班级为空）时，名单外的一行班级留空", () => {
  const p = plan("赵新同学", "", "Hello.", "");
  assert.equal(p.auto, false);
  assert.equal(p.cls, "");
});

test("班级写「混合」也视为不指定：不预填、不建伪班级", () => {
  ["", "混合", "混合班级", "混合班级（不指定）", "   "].forEach((v) => {
    assert.equal(PLAN.normalizeClass(v), "", "应为空：" + JSON.stringify(v));
    assert.equal(plan("赵新同学", "", "Hello.", v).cls, "");
  });
  assert.equal(PLAN.normalizeClass(" 九年级（1）班 "), "九年级（1）班");
});

test("混合班级时，名单内的行仍用名单班级", () => {
  const p = plan("王小雨", "07", "Hello.", "");
  assert.equal(p.auto, true);
  assert.equal(p.cls, "九年级（1）班");
});

test("姓名匹配大小写与首尾空格不敏感", () => {
  const p = plan("  wang  ", "", "Hello.", "");
  const lower = PLAN.planRow({ name: "Li Hao", no: "", text: "Hi." }, {
    roster: [{ id: "st_l", name: "li hao", class: "一班" }],
    assignmentClass: ""
  });
  assert.equal(p.auto, false, "整名不一致时不算匹配");
  assert.equal(lower.auto, true);
  assert.equal(lower.known.id, "st_l");
});

/* ---------------- 班内等级分口径 ---------------- */

test("studentIndex：班级为空的提交只进全年级口径，不参与班内等级分", () => {
  const w = makeWorld({
    roster: [roster("甲", "一班"), roster("乙", "一班")],
    assignments: [
      makeAssignment("a1", {
        cls: "",
        submissions: [
          makeSub("甲", 16, { cls: "" }),
          makeSub("乙", 10, { cls: "" }),
          makeSub("丙", 20, { cls: "" }),
          makeSub("丁", 8, { cls: "" })
        ]
      })
    ]
  });

  const all = w.api.studentIndex();
  assert.equal(all["丙|未分班"].games, 1, "全年级口径里四人互相比较");
  assert.equal(all["丁|未分班"].games, 1);
  assert.ok(all["丙|未分班"].rating > 1000, "最高分在混合口径里涨分");

  const scoped = w.api.studentIndex("一班");
  assert.equal(scoped["甲|一班"].games, 1, "有班级的学生照常在班内比较");
  assert.equal(scoped["乙|一班"].games, 1);
  assert.equal(scoped["丙|未分班"].games, 0, "班级为空的提交不参与班内比较");
  assert.equal(scoped["丙|未分班"].rating, 1000);
  assert.equal(scoped["丁|未分班"].games, 0);
  assert.deepEqual(plain(scoped["丙|未分班"].ratingHistory), []);
});

test("studentIndex：题目标了班级时，名单外提交按题目班级参与班内比较", () => {
  const w = makeWorld({
    roster: [roster("甲", "一班")],
    assignments: [
      makeAssignment("a1", {
        cls: "一班",
        submissions: [makeSub("甲", 16), makeSub("插班生", 10)]
      })
    ]
  });
  const scoped = w.api.studentIndex("一班");
  assert.equal(scoped["甲|一班"].games, 1);
  assert.equal(scoped["插班生|一班"].games, 1, "题目班级会兜底成真的班级");
  assert.ok(scoped["甲|一班"].rating > scoped["插班生|一班"].rating);
});
