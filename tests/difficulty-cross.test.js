"use strict";

/**
 * public/assets/stats.js：assignmentDifficultyCross（全年级相对难度）。
 *
 * 规则（新增，不改班内口径）：
 * - 只用目标作业之前的已完成提交（按 S.assignments 的先后判断，不引入未来信息）；
 * - 每班先按班内口径算残差：本次得分 −（该生此前均分 向本班历史均分收缩 3 条虚拟样本）；
 * - 班级锚 = 该班历史残差的均值，从目标作业的残差里减掉，把不同班放到同一刻度；
 * - 去偏残差的中位数取反（正值偏难），再按 n/(n+8) 收缩；
 * - 目标作业 ≥8 名已完成学生、≥5 人带历史分、每个参与班级各有 ≥5 条历史残差，否则 null。
 *
 * 视图部分用 node:vm 加载 common/overview/assignment 三个真实模块，
 * 在桩 E / DESK 上渲染 HTML，核对“全年级相对难度”行与班内标签并列且无异常。
 * 所有数据自构造，不读取 data/。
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
  names,
  skey,
  plain,
  closeTo,
  RUBRIC
} = require("./stats-harness");

const VIEW_DIR = path.join(__dirname, "..", "public", "assets", "views");

/* ---------------- 造数据 ---------------- */

/**
 * 两个班各 8 人（名单定班级），前置作业按轮次混排（每轮一道题、两班同题），
 * 最后一道是目标作业。aPrior / bPrior 为每轮该班的分数数组。
 */
function classWorld(spec) {
  spec = spec || {};
  const aNames = names(spec.aCount || 8, "甲");
  const bNames = names(spec.bCount || 8, "乙");
  const rosterList = aNames.map((n) => roster(n, "一班")).concat(bNames.map((n) => roster(n, "二班")));

  const aPrior = spec.aPrior || [];
  const bPrior = spec.bPrior || [];
  const rounds = Math.max(aPrior.length, bPrior.length);
  const assignments = [];
  for (let i = 0; i < rounds; i++) {
    const subs = [];
    if (i < aPrior.length) aNames.forEach((n) => subs.push(makeSub(n, aPrior[i])));
    if (i < bPrior.length) bNames.forEach((n) => subs.push(makeSub(n, bPrior[i])));
    assignments.push(makeAssignment("p" + (i + 1), { title: "前置 " + (i + 1), submissions: subs }));
  }
  const tSubs = [];
  if (spec.aTarget !== undefined) aNames.forEach((n) => tSubs.push(makeSub(n, spec.aTarget)));
  if (spec.bTarget !== undefined) bNames.forEach((n) => tSubs.push(makeSub(n, spec.bTarget)));
  const target = makeAssignment("t", { title: "目标作业", submissions: tSubs });
  assignments.push(target);

  const w = makeWorld({ roster: rosterList, assignments: assignments });
  return { w: w, target: target, aNames: aNames, bNames: bNames, rosterList: rosterList };
}

function cross(w, a) {
  return w.api.assignmentDifficultyCross(a);
}

/** 只取学生等级分，避免 plain() 深拷贝整个 studentIndex。 */
function ratings(w) {
  const map = w.api.studentIndex();
  const out = {};
  Object.keys(map).forEach((k) => { out[k] = map[k].rating; });
  return out;
}

/* ---------------- 同一刻度：不同班的同等相对难度 ---------------- */

test("assignmentDifficultyCross：不同班同等相对跌幅的作业落在同一刻度", () => {
  /* 一班历史 16 分、二班历史 8 分；目标作业两班都掉 2 分。 */
  const both = classWorld({ aPrior: [16, 16, 16], bPrior: [8, 8, 8], aTarget: 14, bTarget: 6 });
  const info = cross(both.w, both.target);

  assert.ok(info, "两个班都满足样本要求时应给出跨班难度");
  assert.equal(info.n, 16);
  assert.equal(info.prior, 16);
  assert.equal(info.classes.length, 2);
  closeTo(info.d, 4 / 3, 1e-12, "中位去偏残差 −2，n=16 收缩 16/24");
  assert.equal(info.elo, 1033);
  assert.equal(info.level, "偏难");
  assert.equal(info.conf, "较高");

  /* 同样的作业只给一个班时，两个班各自得到的 d 也应相同。 */
  const onlyA = classWorld({ aPrior: [16, 16, 16], aTarget: 14 });
  const onlyB = classWorld({ bPrior: [8, 8, 8], bTarget: 6 });
  const da = cross(onlyA.w, onlyA.target);
  const db = cross(onlyB.w, onlyB.target);
  assert.ok(da && db);
  assert.equal(da.classes.length, 1);
  assert.equal(da.classes[0].cls, "一班");
  assert.equal(db.classes[0].cls, "二班");
  closeTo(da.d, 1, 1e-12, "n=8 收缩 8/16");
  closeTo(db.d, 1, 1e-12);
  closeTo(da.d, db.d, 1e-12, "不同班同等相对难度必须落在同一刻度");
});

test("assignmentDifficultyCross：班级锚用本班历史残差，不把班级整体水平当成难度", () => {
  /* 一班在进步（12→14→16），二班平稳（14→14→14）；目标作业都是 16 分。
     不去偏的话两班都会显示“偏易 2 分”；去偏后一班只剩 0.55 分缺口（≈适中），
     二班仍是 2 分缺口（偏易）。 */
  const drifting = classWorld({ aPrior: [12, 14, 16], aTarget: 16 });
  const flat = classWorld({ bPrior: [14, 14, 14], bTarget: 16 });
  const da = cross(drifting.w, drifting.target);
  const db = cross(flat.w, flat.target);

  assert.ok(da && db);
  closeTo(da.d, -0.275, 1e-12, "去偏后 (16−14−1.45) 的残差 × 8/16");
  closeTo(db.d, -1, 1e-12, "平稳班没有锚偏移");
  assert.equal(da.level, "适中");
  assert.equal(db.level, "偏易");
  assert.ok(da.d > db.d, "去掉班级漂移后，进步班的这次作业不应被判得更容易");
});

test("assignmentDifficultyCross：班级锚的可信样本数会出现在结果里", () => {
  const built = classWorld({ aPrior: [16, 16, 16], bPrior: [8, 8, 8], aTarget: 14, bTarget: 6 });
  const info = cross(built.w, built.target);
  const byCls = {};
  info.classes.forEach((c) => { byCls[c.cls] = c; });

  assert.equal(byCls["一班"].n, 8, "一班参赛 8 人");
  assert.equal(byCls["一班"].prior, 8, "8 人带历史分");
  assert.equal(byCls["一班"].samples, 16, "两轮前置各 8 条历史残差");
  assert.equal(byCls["二班"].samples, 16);
  closeTo(byCls["一班"].anchor, 0, 1e-12);
  closeTo(byCls["二班"].anchor, 0, 1e-12);
});

/* ---------------- 样本不足返回 null ---------------- */

test("assignmentDifficultyCross：不在作业列表里、或是第一道题时返回 null", () => {
  const built = classWorld({ aPrior: [16, 16, 16], aTarget: 14 });
  const detached = makeAssignment("detached", { submissions: names(8, "甲").map((n) => makeSub(n, 14)) });
  assert.equal(cross(built.w, detached), null, "对象不在 S.assignments 里");

  const first = classWorld({ aTarget: 14 });
  assert.equal(cross(first.w, first.target), null, "没有更早的数据可做基线");
});

test("assignmentDifficultyCross：目标人数 n<8 返回 null", () => {
  const built = classWorld({ aPrior: [16, 16, 16], aCount: 7, aTarget: 14 });
  assert.equal(cross(built.w, built.target), null);
});

test("assignmentDifficultyCross：只有一次前置作业、没有历史残差可做锚时返回 null", () => {
  const built = classWorld({ aPrior: [16], bPrior: [8], aTarget: 14, bTarget: 6 });
  assert.equal(cross(built.w, built.target), null, "每班只有一次前置 → 锚样本 0 条");
});

test("assignmentDifficultyCross：参与班级历史残差不足 5 条时返回 null", () => {
  const aNames = names(8, "甲");
  const bNames = names(8, "乙");
  const rosterList = aNames.map((n) => roster(n, "一班")).concat(bNames.map((n) => roster(n, "二班")));
  const w = makeWorld({
    roster: rosterList,
    assignments: [
      makeAssignment("p1", {
        submissions: aNames.map((n) => makeSub(n, 16)).concat(bNames.slice(0, 4).map((n) => makeSub(n, 8)))
      }),
      makeAssignment("p2", {
        submissions: aNames.map((n) => makeSub(n, 16)).concat(bNames.slice(0, 4).map((n) => makeSub(n, 8)))
      }),
      makeAssignment("t", {
        submissions: aNames.map((n) => makeSub(n, 14)).concat(bNames.map((n) => makeSub(n, 6)))
      })
    ]
  });

  assert.equal(w.api.assignmentDifficultyCross(w.S.assignments[2]), null, "二班历史残差只有 4 条");
});

test("assignmentDifficultyCross：参赛学生带历史分的不足 5 人时返回 null", () => {
  const oldNames = names(8, "甲");
  const newcomer = names(4, "新人");
  const rosterList = oldNames.concat(newcomer).map((n) => roster(n, "一班"));
  const w = makeWorld({
    roster: rosterList,
    assignments: [
      makeAssignment("p1", { submissions: oldNames.map((n) => makeSub(n, 16)) }),
      makeAssignment("p2", { submissions: oldNames.map((n) => makeSub(n, 16)) }),
      makeAssignment("t", {
        submissions: oldNames.slice(0, 4).map((n) => makeSub(n, 14)).concat(newcomer.map((n) => makeSub(n, 6)))
      })
    ]
  });

  assert.equal(w.api.assignmentDifficultyCross(w.S.assignments[2]), null, "withPrior=4 < 5");
});

test("assignmentDifficultyCross：目标里出现没有历史样本的新班级时返回 null", () => {
  const built = classWorld({ aPrior: [16, 16, 16], aTarget: 14 });
  const cNames = names(8, "丙");
  built.w.S.roster = built.w.S.roster.concat(cNames.map((n) => roster(n, "三班")));
  built.target.submissions = built.target.submissions.concat(cNames.map((n) => makeSub(n, 4)));

  assert.equal(cross(built.w, built.target), null, "三班没有可用的前置数据，不能校准");
});

/* ---------------- 无未来信息 ---------------- */

test("assignmentDifficultyCross：追加更晚的作业不改变已算出的跨班难度", () => {
  const built = classWorld({ aPrior: [16, 16, 16], bPrior: [8, 8, 8], aTarget: 14, bTarget: 6 });
  const before = plain(cross(built.w, built.target));
  assert.ok(before);

  built.w.addAssignment(makeAssignment("future", {
    submissions: names(8, "甲").map((n) => makeSub(n, 0))
      .concat(names(8, "乙").map((n) => makeSub(n, 0)))
  }));

  assert.deepEqual(plain(cross(built.w, built.target)), before, "未来作业不能反过来影响这道题");
});

test("assignmentDifficultyCross：同一学生重复提交只算一人，且不改变班级锚", () => {
  const built = classWorld({ aPrior: [16, 16, 16], aTarget: 14 });
  const before = plain(cross(built.w, built.target));

  /* 目标作业自己的提交（含后补的 0 分）不能进入班级锚。 */
  built.target.submissions.push(makeSub("甲1", 0, { submitted: "2026-12-01" }));
  const after = plain(cross(built.w, built.target));

  assert.equal(after.n, before.n, "同一学生重复提交只算一人");
  assert.deepEqual(after.classes, before.classes, "锚不受目标作业自身提交影响");
});

/* ---------------- 数据清洗 ---------------- */

test("assignmentDifficultyCross：匿名、未完成、无评分与重复提交都不参与统计", () => {
  const built = classWorld({ aPrior: [16, 16, 16], aTarget: 14 });
  const base = plain(cross(built.w, built.target));

  built.target.submissions.push(makeSub("甲1", 20, { submitted: "2026-09-09" }));
  built.target.submissions.push(makeSub("匿名甲", 0, { anon: true }));
  built.target.submissions.push(makeSub("迟交甲", 0, { status: "pending" }));
  built.target.submissions.push(makeSub("无分甲", 0, { scores: null }));
  built.w.S.assignments[0].submissions.push(makeSub("匿名乙", 20, { anon: true }));
  built.w.S.assignments[0].submissions.push(makeSub("迟交乙", 20, { status: "pending" }));

  assert.deepEqual(plain(cross(built.w, built.target)), base);
});

/* ---------------- 既有口径不变 ---------------- */

test("assignmentDifficultyCross：新增函数不改变班内难度与等级分", () => {
  const built = classWorld({ aPrior: [16, 16, 16], aTarget: 14 });
  const before = plain(built.w.api.assignmentDifficulty(built.target));
  const ratingsBefore = ratings(built.w);

  const crossInfo = cross(built.w, built.target);
  assert.ok(crossInfo);
  assert.deepEqual(plain(built.w.api.assignmentDifficulty(built.target)), before, "调用跨班函数不应改动班内结果");
  assert.equal(before.n, 8);
  assert.equal(before.d, 1);
  assert.equal(before.level, "偏难");

  assert.deepEqual(ratings(built.w), ratingsBefore, "学生等级分不受跨班难度影响");
  assert.ok(Object.keys(ratingsBefore).length > 0);
});

/* ---------------- 渲染：作业页 / 总览页 ---------------- */

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const BANDS = [
  { id: 5, name: "五档", range: "17–20" },
  { id: 4, name: "四档", range: "13–16" },
  { id: 3, name: "三档", range: "9–12" },
  { id: 2, name: "二档", range: "5–8" },
  { id: 1, name: "一档", range: "1–4" }
];

/** 用 node:vm 加载真实的 views 模块，在桩 ctx 上渲染。 */
function renderViews(built) {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  ["../batch-plan.js", "../views/common.js", "../views/overview.js", "../views/assignment.js"].forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(VIEW_DIR, f), "utf8"), sandbox, { filename: f });
  });

  const w = built.w;
  const S = w.S;
  S.deskTab = "list";
  S.subSort = "";
  S.job = null;
  S.recovering = false;
  S.lastJob = null;
  S.deskClassFilter = "";
  S.assignments.forEach((a) => {
    a.points = a.points || [{ t: "覆盖要点" }];
    a.requirement = a.requirement || "按要点展开";
    a.term = a.term || "2026 春";
    a.type = a.type || "英语写作";
  });

  function statsOf(subs) {
    const done = subs.filter((s) => s.status === "done");
    const vals = done.map((s) => w.totalOf(s.scores));
    const sum = vals.reduce((x, y) => x + y, 0);
    return {
      done: done.length,
      avg: vals.length ? sum / vals.length : 0,
      min: vals.length ? Math.min.apply(null, vals) : 0,
      max: vals.length ? Math.max.apply(null, vals) : 0,
      dist: { 1: 0, 2: 0, 3: 0, 4: 0, 5: done.length },
      dims: RUBRIC.map((r) => ({ key: r.key, label: r.label, max: r.max, avg: 0 })),
      common: []
    };
  }

  const E = {
    esc: esc,
    stats: statsOf,
    classSummary: () => ({ lead: "整体表达清楚。", items: [] }),
    bandOf: () => BANDS[0]
  };
  const DESK = {
    rubric: RUBRIC.map((r) => ({ key: r.key, label: r.label, short: r.label, max: r.max })),
    rubricTotal: 20,
    bands: BANDS
  };
  const ctx = {
    S: S,
    E: E,
    DESK: DESK,
    ICON: { plus: "＋", down: "▾" },
    esc: esc,
    skey: skey,
    $: () => null,
    total: (s) => w.totalOf(s.scores),
    wordsOf: () => 120,
    currentAssignment: () => built.target,
    formatRequirement: (r) => String(r || ""),
    normalizeClass: sandbox.window.DESK_MOD.batchPlan.normalizeClass,
    classOf: w.classOf,
    assignmentDifficulty: w.api.assignmentDifficulty,
    assignmentDifficultyCross: w.api.assignmentDifficultyCross,
    rankedList: w.api.rankedList,
    rankedByAvg: w.api.rankedByAvg,
    today: () => "2026-12-06"
  };

  const M = sandbox.window.DESK_MOD;
  Object.assign(ctx, M.common.init(ctx));
  Object.assign(ctx, M.overview.init(ctx));
  Object.assign(ctx, M.assignment.init(ctx));
  return { ctx: ctx, S: S };
}

test("作业页：全年级相对难度与班内难度并列，悬停提示说明方法与样本数", () => {
  const built = classWorld({ aPrior: [16, 16, 16], bPrior: [8, 8, 8], aTarget: 14, bTarget: 6 });
  const view = renderViews(built);
  const html = view.ctx.deskHTML();

  assert.match(html, /全年级相对难度 偏难 · 16 人 \/ 2 班/, "口径行带样本与班级数");
  assert.match(html, /难度 偏难 · 16 人/, "班内标签保留");
  assert.match(html, /以各班历史提交的平均残差为锚去偏/, "悬停提示说明方法");
  assert.match(html, /只用本作业之前的已完成提交/, "悬停提示说明无未来信息");
  assert.match(html, /样本 16 人 \/ 2 班（一班 8 人 \/ 锚 16 条；二班 8 人 \/ 锚 16 条）/, "悬停提示给出样本数");
  assert.match(html, /不参与学生等级分/);
});

test("班级报告头（导出用）同样显示全年级相对难度", () => {
  const built = classWorld({ aPrior: [16, 16, 16], bPrior: [8, 8, 8], aTarget: 14, bTarget: 6 });
  const view = renderViews(built);
  const html = view.ctx.reportHTML(false);

  assert.match(html, /班级批改报告/);
  assert.match(html, /全年级相对难度 偏难 · 16 人 \/ 2 班/);
  assert.match(html, /难度 偏难 · 16 人/, "班内标签保留");
});

test("总览页：作业卡片同时显示班内难度与全年级相对难度", () => {
  const built = classWorld({ aPrior: [16, 16, 16], bPrior: [8, 8, 8], aTarget: 14, bTarget: 6 });
  const view = renderViews(built);
  const html = view.ctx.overviewHTML();

  assert.match(html, /难度偏难/, "班内难度仍在卡片上");
  assert.match(html, /全年级相对难度 偏难（16 人 \/ 2 班）/, "跨班口径与样本数");
  assert.match(html, /以各班历史提交的平均残差为锚去偏/, "卡片提示说明方法");
  assert.match(html, /只用本作业之前的已完成提交/);
});

test("样本不足时显示“待样本”，渲染不抛异常", () => {
  const built = classWorld({ aTarget: 14 });
  const view = renderViews(built);

  view.S.deskTab = "list";
  const desk = view.ctx.deskHTML();
  assert.match(desk, /全年级相对难度 待样本/);
  assert.match(desk, /至少 5 条历史残差/, "说明需要什么样本");

  const overview = view.ctx.overviewHTML();
  assert.match(overview, /全年级相对难度 待样本/);
});
