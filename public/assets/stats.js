/* ============================================================
   批阅台 · 统计（纯计算：学生索引 / 等级分 / 题目难度 / 分档与弱点）
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, E = ctx.E, DESK = ctx.DESK;
    var total = ctx.total, skey = ctx.skey, classOf = ctx.classOf, refreshClasses = ctx.refreshClasses;
    /* 空字符串与「混合」都表示不指定班级；测试沙箱没有 batch-plan.js 时退化为 trim。 */
    var normalizeClass = ctx.normalizeClass || function (value) {
      var P = typeof window !== "undefined" && window.DESK_MOD && window.DESK_MOD.batchPlan;
      return P ? P.normalizeClass(value) : String(value || "").trim();
    };

  /* ---------- 等级分（Elo） ---------- */
  function studentIndex(scope) {
    var map = {};
    refreshClasses();
    function ensure(o) {
      var k = skey(o);
      if (!map[k]) {
        map[k] = {
          key: k, name: o.name || "", no: o.no || "",
          cls: o.cls || "未分班",
          /* games = 已参与等级分比较的作业次数，不是两两对局数 */
          rating: 1000, games: 0, subs: [], avg: null, ratingHistory: []
        };
      } else if (o.cls && map[k].cls === "未分班") {
        map[k].cls = o.cls;
      }
      return map[k];
    }
    S.roster.forEach(function (r) {
      ensure({ name: r.name, no: r.no, cls: r.class });
    });
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.anon) return;
        ensure({ name: s.name, no: s.no, cls: classOf(s, a) });
      });
    });

    S.assignments.forEach(function (a) {
      var list = a.submissions.filter(function (s) { return s.status === "done" && !s.anon; })
        .map(function (s) { return { key: skey(s), score: total(s), cls: classOf(s, a) }; });
      /* 班内口径只比有班级的提交；班级为空的（混合题目、名单里也没有班级）
         只进全年级混合口径，不参与班内等级分。 */
      if (scope) list = list.filter(function (x) { return x.cls && map[x.key] && map[x.key].cls === scope; });

      /* 一道题只更新一次：先算对全场的期望胜率与实际胜率，再统一落分。
         这样结果与批改顺序无关，也不会因为一道题里几十个两两对局把 K 烧完。 */
      var seen = {}, parts = [];
      list.forEach(function (x) {
        if (seen[x.key]) return;
        seen[x.key] = 1;
        var e = map[x.key];
        if (e) parts.push({ key: x.key, e: e, score: x.score });
      });
      var deltas = {};
      if (parts.length > 1) {
        parts.forEach(function (p) {
          var expected = 0, actual = 0;
          parts.forEach(function (q) {
            if (q === p) return;
            expected += 1 / (1 + Math.pow(10, (q.e.rating - p.e.rating) / 400));
            actual += p.score > q.score ? 1 : p.score < q.score ? 0 : 0.5;
          });
          var k = p.e.games < 5 ? 32 : p.e.games < 15 ? 24 : 16;
          deltas[p.key] = k * (actual - expected) / (parts.length - 1);
        });
      }
      parts.forEach(function (p) {
        if (deltas[p.key] !== undefined) {
          p.e.rating += deltas[p.key];
          p.e.games++;
        }
        p.e.ratingHistory.push({ aid: a.id, title: a.title, rating: Math.round(p.e.rating), score: p.score });
      });
    });

    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.status !== "done" || s.anon) return;
        var e = map[skey(s)];
        if (e) e.subs.push({ a: a, s: s, score: total(s) });
      });
    });
    Object.keys(map).forEach(function (k) {
      var e = map[k];
      e.subs.sort(function (x, y) { return String(x.s.submitted || "").localeCompare(String(y.s.submitted || "")); });
      var list = e.subs.map(function (x) { return x.score; });
      e.avg = list.length ? list.reduce(function (a, b) { return a + b; }, 0) / list.length : null;
      e.best = list.length ? Math.max.apply(null, list) : null;
      e.rating = Math.round(e.rating);
      e.count = list.length;
    });
    return map;
  }

  /* 题目难度是静态统计量：用“该次得分 − 该生此前均分”的中位数，
     再按样本量收缩。它不参与学生 Elo，也不做在线更新。 */
  function meanOf(list) {
    return list.length ? list.reduce(function (a, b) { return a + b; }, 0) / list.length : 0;
  }
  function medianOf(list) {
    if (!list.length) return 0;
    var a = list.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  /* ---------- 批改预计用时：按思考强度档位的历史 gradeMs 估算 ----------
   * 档位取值与服务端 lib/ai.js 的白名单一致；default 表示请求里不指定
   * reasoning_effort。旧提交没有 gradeReasoning 字段，按 default 处理。 */
  var GRADE_REASONING_LABELS = { "default": "默认", low: "低", medium: "中", high: "高" };
  function normalizeGradeReasoning(value) {
    var v = String(value == null ? "" : value).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(GRADE_REASONING_LABELS, v) ? v : "default";
  }
  function gradeReasoningLabel(value) {
    return GRADE_REASONING_LABELS[normalizeGradeReasoning(value)];
  }
  /**
   * 预计剩余用时的估算依据（纯函数）：
   *   - 优先取与当前档位相同的历史 gradeMs 样本；≥3 条时用同档中位数；
   *   - 同档不足 3 条时回退到全部历史的中位数（basis: "all"）；
   *   - 一条历史都没有时返回 null，由调用方显示「通常 1–2 分钟」。
   * 返回 { ms, level, label, basis, count }。
   */
  function gradeEta(assignments, reasoning) {
    var level = normalizeGradeReasoning(reasoning);
    var all = [], same = [];
    (Array.isArray(assignments) ? assignments : []).forEach(function (a) {
      if (!a || !Array.isArray(a.submissions)) return;
      a.submissions.forEach(function (s) {
        if (!s) return;
        var ms = Number(s.gradeMs);
        if (!isFinite(ms) || ms <= 0) return;
        all.push(ms);
        if (normalizeGradeReasoning(s.gradeReasoning) === level) same.push(ms);
      });
    });
    var samples = same.length >= 3 ? same : all;
    if (!samples.length) return null;
    return {
      ms: Math.round(medianOf(samples)),
      level: level,
      label: gradeReasoningLabel(level),
      basis: samples === same ? "level" : "all",
      count: samples.length
    };
  }
  function assignmentDifficulty(a) {
    var cls = normalizeClass(a.cls);
    var ai = S.assignments.indexOf(a);
    if (ai < 0) return null;
    var cohort = {};
    S.assignments.forEach(function (x, xi) {
      if (xi >= ai) return; // 只用这道题之前的数据，避免拿未来成绩当基线
      x.submissions.forEach(function (s) {
        if (s.status !== "done" || s.anon || !s.scores) return;
        var c = classOf(s, x);
        if (cls && c !== cls) return;
        var k = skey({ name: s.name, cls: c });
        if (!cohort[k]) cohort[k] = [];
        cohort[k].push({ aid: x.id, score: total(s) });
      });
    });

    var seen = {}, entries = [];
    a.submissions.forEach(function (s) {
      if (s.status !== "done" || s.anon || !s.scores) return;
      var c = classOf(s, a);
      if (cls && c !== cls) return;
      var k = skey({ name: s.name, cls: c });
      if (seen[k]) return;
      seen[k] = 1;
      entries.push({ key: k, score: total(s) });
    });
    if (entries.length < 8) return null;

    var prior = [];
    Object.keys(cohort).forEach(function (k) {
      cohort[k].forEach(function (x) { prior.push(x.score); });
    });
    if (prior.length < 5) return null;
    var mu = meanOf(prior);
    var residuals = [], withPrior = 0;
    entries.forEach(function (p) {
      var list = (cohort[p.key] || []).map(function (x) { return x.score; });
      if (list.length) withPrior++;
      var m = list.length ? meanOf(list) : mu;
      m = (m * list.length + mu * 3) / (list.length + 3);
      residuals.push(p.score - m);
    });
    if (withPrior < 5) return null;

    var gap = -medianOf(residuals); // 实际分 − 预期分为负 = 题目偏难；取反后正值越大越难
    var d = gap * entries.length / (entries.length + 8);
    return {
      n: entries.length,
      prior: withPrior,
      d: d,
      elo: Math.round(1000 + 25 * d),
      level: d >= 0.5 ? "偏难" : d <= -0.5 ? "偏易" : "适中",
      conf: entries.length >= 16 ? "较高" : "中等"
    };
  }

  /* ---------- 全年级相对难度（跨班刻度） ----------
     班内标签只用本班历史，两个班的难度指数不能直接比。跨班版本把每班放到同一刻度：
     1) 只用目标作业之前的已完成提交（按 S.assignments 的先后判断，杜绝未来信息）；
     2) 每班先按班内口径算残差：本次得分 −（该生此前均分 向本班历史均分收缩 3 条虚拟样本）；
     3) 班级锚 = 该班历史残差的均值（教师尺度 / 班级整体漂移），从目标作业的残差里减掉；
     4) 去偏残差的中位数取反（正值越大越难），再按 n/(n+8) 收缩。
     参与班级任一历史样本不足时返回 null。不参与学生 Elo，也不改班内口径。 */
  var CROSS_MIN_N = 8;       // 目标作业至少 8 名已完成学生（与班内口径一致）
  var CROSS_MIN_PRIOR = 5;   // 至少 5 名参赛学生带有历史分（与班内口径一致）
  var CROSS_MIN_CLASS = 5;   // 参与班级至少 5 条历史残差，否则班级锚不可靠

  function assignmentDifficultyCross(a) {
    var ai = S.assignments.indexOf(a);
    if (ai < 0) return null;

    /* 1) 目标之前、按班分组的已完成提交（同一学生同一作业只取第一条）。 */
    var priors = {};
    S.assignments.forEach(function (x, xi) {
      if (xi >= ai) return;
      var seen = {};
      x.submissions.forEach(function (s) {
        if (s.status !== "done" || s.anon || !s.scores) return;
        var c = classOf(s, x);
        var k = skey({ name: s.name, cls: c });
        if (seen[k]) return;
        seen[k] = 1;
        if (!priors[c]) priors[c] = [];
        priors[c].push({ k: k, score: total(s) });
      });
    });

    /* 2) 每班的收缩基线与班级锚（历史残差 = 本次 − 该生此前均分，向本班均分收缩）。 */
    var anchors = {};
    Object.keys(priors).forEach(function (c) {
      var list = priors[c];
      var mu = meanOf(list.map(function (e) { return e.score; }));
      var hist = {}, residuals = [];
      list.forEach(function (e) {
        var h = hist[e.k] || (hist[e.k] = []);
        if (h.length) {
          var m = (meanOf(h) * h.length + mu * 3) / (h.length + 3);
          residuals.push(e.score - m);
        }
        h.push(e.score);
      });
      anchors[c] = {
        mu: mu,
        anchor: meanOf(residuals),
        samples: residuals.length,
        prior: list.length,
        hist: hist
      };
    });

    /* 3) 目标作业：逐班去偏后合并成全年级刻度。 */
    var entries = [], seenT = {};
    a.submissions.forEach(function (s) {
      if (s.status !== "done" || s.anon || !s.scores) return;
      var c = classOf(s, a);
      if (!c) return; // 没有班级的提交不计入跨班难度统计
      var k = skey({ name: s.name, cls: c });
      if (seenT[k]) return;
      seenT[k] = 1;
      entries.push({ k: k, cls: c, score: total(s) });
    });
    if (entries.length < CROSS_MIN_N) return null;

    var byClass = {}, order = [];
    entries.forEach(function (e) {
      if (!byClass[e.cls]) { byClass[e.cls] = []; order.push(e.cls); }
      byClass[e.cls].push(e);
    });

    var residuals = [], withPrior = 0, classes = [];
    for (var ci = 0; ci < order.length; ci++) {
      var cls = order[ci];
      var list2 = byClass[cls], anc = anchors[cls];
      if (!anc || anc.samples < CROSS_MIN_CLASS || anc.prior < CROSS_MIN_CLASS) return null;
      var cPrior = 0;
      list2.forEach(function (e) {
        var h = anc.hist[e.k] || [];
        var m;
        if (h.length) {
          withPrior++;
          cPrior++;
          m = (meanOf(h) * h.length + anc.mu * 3) / (h.length + 3);
        } else {
          m = anc.mu;
        }
        residuals.push(e.score - m - anc.anchor);
      });
      classes.push({ cls: cls, n: list2.length, prior: cPrior, samples: anc.samples, anchor: anc.anchor });
    }
    if (withPrior < CROSS_MIN_PRIOR) return null;

    var d = -medianOf(residuals) * entries.length / (entries.length + 8);
    return {
      n: entries.length,
      prior: withPrior,
      classes: classes,
      d: d,
      elo: Math.round(1000 + 25 * d),
      level: d >= 0.5 ? "偏难" : d <= -0.5 ? "偏易" : "适中",
      conf: entries.length >= 16 ? "较高" : "中等"
    };
  }

  function rankedByAvg(cls) {
    var map = studentIndex();
    var list = Object.keys(map).map(function (k) { return map[k]; });
    if (cls) list = list.filter(function (s) { return s.cls === cls; });
    list.sort(function (a, b) {
      var av = a.avg === null ? -1 : a.avg, bv = b.avg === null ? -1 : b.avg;
      return bv - av || (b.count || 0) - (a.count || 0) || a.name.localeCompare(b.name, "zh");
    });
    return list;
  }

  function rankedList(cls) {
    var map = studentIndex(cls || undefined);
    var list = Object.keys(map).map(function (k) { return map[k]; });
    if (cls) list = list.filter(function (s) { return s.cls === cls; });
    list.sort(function (a, b) {
      var ga = a.games > 0 ? 1 : 0, gb = b.games > 0 ? 1 : 0;
      if (ga !== gb) return gb - ga;
      return b.rating - a.rating || (b.avg || 0) - (a.avg || 0) || a.name.localeCompare(b.name, "zh");
    });
    return list;
  }

  function avgScores(list) {
    if (!list.length) return null;
    return list.reduce(function (sum, h) { return sum + h.score; }, 0) / list.length;
  }

  function sortByMode(list, mode) {
    var arr = list.slice();
    function nameCmp(a, b) { return a.name.localeCompare(b.name, "zh"); }
    if (mode === "avg") {
      arr.sort(function (a, b) {
        var av = a.avg === null ? -1 : a.avg, bv = b.avg === null ? -1 : b.avg;
        return bv - av || (b.count || 0) - (a.count || 0) || nameCmp(a, b);
      });
    } else if (mode === "best") {
      arr.sort(function (a, b) {
        var av = a.best === null || a.best === undefined ? -1 : a.best;
        var bv = b.best === null || b.best === undefined ? -1 : b.best;
        return bv - av || (b.avg || 0) - (a.avg || 0) || nameCmp(a, b);
      });
    } else if (mode === "count") {
      arr.sort(function (a, b) { return (b.count || 0) - (a.count || 0) || (b.avg || 0) - (a.avg || 0) || nameCmp(a, b); });
    } else {
      arr.sort(function (a, b) {
        var ga = a.games > 0 ? 1 : 0, gb = b.games > 0 ? 1 : 0;
        if (ga !== gb) return gb - ga;
        return b.rating - a.rating || (b.avg || 0) - (a.avg || 0) || nameCmp(a, b);
      });
    }
    return arr;
  }

  function classDimAvgs(cls, key) {
    var sums = {}, count = 0;
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.status !== "done" || s.anon || !s.scores) return;
        var c = classOf(s, a);
        if (skey({ name: s.name, cls: c }) === key) return;
        if (c !== cls) return;
        count++;
        DESK.rubric.forEach(function (r) {
          sums[r.key] = (sums[r.key] || 0) + (Number(s.scores[r.key]) || 0);
        });
      });
    });
    if (!count) return null;
    var out = { __n: count };
    DESK.rubric.forEach(function (r) { out[r.key] = (sums[r.key] || 0) / count; });
    return out;
  }

  function issueStats(list) {
    var cats = {}, subs = {}, ex = {}, total = 0;
    list.forEach(function (h) {
      var issues = (h.s.issues || []).slice();
      if (!issues.length && h.s.essay) {
        issues = (E.annotationsOf(h.s) || []).filter(function (a) { return a.k === "del"; }).map(function (a) {
          return { ty: a.ty, orig: a.text, fix: a.fix, why: a.note };
        });
      }
      issues.forEach(function (it) {
        var parts = String(it.ty || "表达").split(/\s*·\s*/);
        var cat = parts[0] || "表达";
        var sub = parts[1] || "";
        cats[cat] = (cats[cat] || 0) + 1;
        total++;
        if (sub) {
          if (!subs[cat]) subs[cat] = {};
          subs[cat][sub] = (subs[cat][sub] || 0) + 1;
        }
        if (!ex[cat] && it.orig && it.fix) ex[cat] = it;
      });
    });
    var rows = Object.keys(cats).map(function (cat) {
      var topSub = "";
      if (subs[cat]) {
        Object.keys(subs[cat]).forEach(function (s) {
          if (!topSub || subs[cat][s] > subs[cat][topSub]) topSub = s;
        });
      }
      return { cat: cat, n: cats[cat], sub: topSub, ex: ex[cat] || null };
    }).sort(function (a, b) { return b.n - a.n || a.cat.localeCompare(b.cat, "zh"); });
    return { total: total, rows: rows, n: list.length };
  }

    return { studentIndex: studentIndex, meanOf: meanOf, medianOf: medianOf, normalizeGradeReasoning: normalizeGradeReasoning, gradeReasoningLabel: gradeReasoningLabel, gradeEta: gradeEta, assignmentDifficulty: assignmentDifficulty, assignmentDifficultyCross: assignmentDifficultyCross, rankedByAvg: rankedByAvg, rankedList: rankedList, avgScores: avgScores, sortByMode: sortByMode, classDimAvgs: classDimAvgs, issueStats: issueStats };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.stats = { init: init };
})();
