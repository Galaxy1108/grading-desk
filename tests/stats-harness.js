"use strict";

/**
 * tests/stats-*.test.js 的共用夹具（零依赖，node:test + node:vm）。
 *
 * public/assets/stats.js 是浏览器侧 IIFE：只往 window.DESK_MOD.stats 挂一个 init(ctx)，
 * 真正的纯函数在 init 里通过闭包拿到 S / E / DESK / total / skey / classOf / refreshClasses。
 * 所以这里：
 *   1. 用 node:vm 在沙箱里执行 stats.js（只 stub window，不引入 DOM）；
 *   2. 用与 public/assets/app.js 同语义的桩实现 total / skey / classOf / refreshClasses；
 *   3. 提供自构造的名单 / 作业 / 提交数据，绝不读取 data/ 下的真实文件。
 *
 * 注意：stats.js 里的对象跑在另一个 realm，原型与宿主不同。
 * 需要整体 deepStrictEqual 时先用 plain() 转成宿主普通对象。
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const STATS_PATH = path.join(__dirname, "..", "public", "assets", "stats.js");

/* 与 data.js 的 rubric 同形（这里只关心 key / 满分）。 */
const RUBRIC = [
  { key: "content", label: "内容", max: 6 },
  { key: "logic", label: "逻辑", max: 4 },
  { key: "grammar", label: "语法", max: 5 },
  { key: "vocab", label: "词汇", max: 3 },
  { key: "punct", label: "标点", max: 2 }
];

function readSource() {
  return fs.readFileSync(STATS_PATH, "utf8");
}

/**
 * 在全新的 vm 上下文里加载 stats.js，返回该上下文的 window。
 * seedWindow 可预置 window.DESK_MOD 等，用来验证模块不会覆盖别人的命名空间。
 */
function loadStatsModule(seedWindow) {
  const sandbox = { window: Object.assign({}, seedWindow || {}) };
  vm.createContext(sandbox);
  vm.runInContext(readSource(), sandbox, { filename: STATS_PATH });
  return sandbox.window;
}

/** 把总分按 6/4/5/3/2 的满分顺序摊到五维上，保证 total(scores) === 传入总分。 */
function scoresFor(total) {
  let rest = Math.max(0, Math.min(20, Number(total) || 0));
  const scores = {};
  RUBRIC.forEach((r) => {
    const v = Math.min(r.max, rest);
    scores[r.key] = v;
    rest -= v;
  });
  return scores;
}

function makeSub(name, total, opts) {
  opts = opts || {};
  const hasScores = Object.prototype.hasOwnProperty.call(opts, "scores");
  return {
    name: name,
    no: opts.no || "",
    cls: opts.cls,
    anon: !!opts.anon,
    status: opts.status || "done",
    scores: hasScores ? opts.scores : scoresFor(total === undefined ? 0 : total),
    submitted: opts.submitted || "2026-01-01",
    issues: opts.issues || []
  };
}

function makeAssignment(id, opts) {
  opts = opts || {};
  return {
    id: id,
    title: opts.title || "作业 " + id,
    cls: opts.cls,
    submissions: opts.submissions || []
  };
}

/** 名单条目：{ name, no, class }。 */
function roster(name, cls, no) {
  return { name: name, no: no || "", class: cls };
}

function skey(o) {
  return String(o.name || "").trim() + "|" + String(o.cls || o.class || "未分班");
}

/* app.js 的 skey 在 roster 里叫 class，在提交里叫 cls，这里按实际传参取。 */
function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

function closeTo(actual, expected, eps, message) {
  const tol = eps === undefined ? 1e-9 : eps;
  assert.ok(
    typeof actual === "number" && Math.abs(actual - expected) <= tol,
    (message || "数值不接近") + "：actual=" + actual + " expected=" + expected + " (±" + tol + ")"
  );
}

/**
 * 造一个“世界”：S / E / DESK 桩 + 从 stats.js 拿到的纯函数。
 * 返回的 S 是可变对象，测试可在调用之间增删 assignments（stats.js 通过闭包看到同一份引用）。
 */
function makeWorld(init) {
  init = init || {};
  const rubric = init.rubric || RUBRIC;
  const annotationMap = new Map();
  const counters = { annotations: 0 };

  function totalOf(scores) {
    return rubric.reduce(function (sum, r) {
      return sum + (Number((scores || {})[r.key]) || 0);
    }, 0);
  }

  const S = {
    roster: init.roster || [],
    assignments: init.assignments || [],
    prompts: {}
  };
  const DESK = { rubric: rubric };
  const E = {
    totalOf: totalOf,
    annotationsOf: function (sub) {
      counters.annotations++;
      return annotationMap.get(sub) || [];
    }
  };

  /* 与 app.js 的 rosterMatch 同语义（姓名匹配，班级在 classOf 里另算）。 */
  function rosterMatch(name, no) {
    const n = String(name || "").trim().toLowerCase();
    if (!n) return null;
    const list = S.roster.filter(function (s) {
      return String(s.name).trim().toLowerCase() === n;
    });
    if (!list.length) return null;
    if (no) {
      const byNo = list.filter(function (s) { return String(s.no || "") === String(no); })[0];
      if (byNo) return byNo;
    }
    return list.length === 1 ? list[0] : null;
  }

  function classOf(sub, a) {
    const r = rosterMatch(sub.name, sub.no);
    /* 与 app.js 同语义：空字符串表示没有班级（混合题目），只在全年级口径里比较。 */
    return (r && r.class) || sub.cls || (a && a.cls) || "";
  }

  function refreshClasses() {
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.anon) {
          if (!s.cls) s.cls = a.cls;
          return;
        }
        const c = classOf(s, a);
        if (c) s.cls = c;
      });
    });
  }

  const win = loadStatsModule();
  const mod = win.DESK_MOD && win.DESK_MOD.stats;
  if (!mod || typeof mod.init !== "function") {
    throw new Error("stats.js 没有暴露 window.DESK_MOD.stats.init");
  }
  const api = mod.init({
    S: S,
    E: E,
    DESK: DESK,
    total: function (sub) { return totalOf((sub && sub.scores) || {}); },
    skey: skey,
    classOf: classOf,
    refreshClasses: refreshClasses
  });

  return {
    S: S,
    E: E,
    DESK: DESK,
    api: api,
    totalOf: totalOf,
    classOf: classOf,
    addAssignment: function (a) { S.assignments.push(a); return a; },
    setAssignments: function (list) {
      S.assignments.length = 0;
      Array.prototype.push.apply(S.assignments, list);
      return S.assignments;
    },
    annotate: function (sub, list) { annotationMap.set(sub, list); return sub; },
    annotationCalls: function () { return counters.annotations; }
  };
}

/** 便捷：生成 n 个名字，如 names(3, "学生") → ["学生1","学生2","学生3"]。 */
function names(n, prefix) {
  return Array.from({ length: n }, function (_, i) { return prefix + (i + 1); });
}

module.exports = {
  RUBRIC: RUBRIC,
  STATS_PATH: STATS_PATH,
  readSource: readSource,
  loadStatsModule: loadStatsModule,
  scoresFor: scoresFor,
  makeSub: makeSub,
  makeAssignment: makeAssignment,
  roster: roster,
  skey: skey,
  names: names,
  makeWorld: makeWorld,
  plain: toPlain,
  closeTo: closeTo
};
