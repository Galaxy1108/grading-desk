/* ============================================================
   批阅台 · 学生榜页
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, esc = ctx.esc, classesList = ctx.classesList;
    var ddHTML = ctx.ddHTML, sortByMode = ctx.sortByMode;
    var rankedList = ctx.rankedList, rankedByAvg = ctx.rankedByAvg;
    var DESK = ctx.DESK, TOTAL = DESK.rubricTotal;

  /* 姓名 + 班级（缺省未分班）+ 学号（双方都有时）严格对齐名单，避免同名跨班误判。 */
  function rosterEntry(name, no, cls) {
    var c = cls || "未分班";
    return (S.roster || []).filter(function (r) {
      if (String(r.name || "") !== String(name || "")) return false;
      if (String(r.class || "未分班") !== String(c)) return false;
      return !r.no || !no || String(r.no) === String(no);
    })[0] || null;
  }

  function studentsHTML() {
    var cls = S.classFilter;
    var sortMode = S.showElo ? (S.studentSort || "elo") : (S.studentSort === "elo" ? "avg" : S.studentSort);
    var base = S.showElo ? rankedList(cls || null) : rankedByAvg(cls || null);
    var ranked = sortByMode(base, sortMode);
    var classes = classesList();
    var graded = ranked.filter(function (x) { return x.games > 0; });
    var active = ranked.filter(function (x) { return x.count > 0; });
    var avgRating = graded.length ? graded.reduce(function (sum, x) { return sum + x.rating; }, 0) / graded.length : 0;
    var avgScore = active.length ? active.reduce(function (sum, x) { return sum + (x.avg || 0); }, 0) / active.length : 0;
    var best = (S.showElo ? graded : active).slice().sort(function (a, b) {
      if (S.showElo) return b.rating - a.rating;
      return (b.avg || 0) - (a.avg || 0);
    })[0];
    var sortLabel = sortMode === "avg" ? "按平均分排序" : sortMode === "best" ? "按最高分排序" :
      sortMode === "count" ? "按提交数排序" : (cls ? "按班内等级分排序" : "按等级分排序");
    var sortOptions = [];
    if (S.showElo) sortOptions.push({ v: "elo", label: "等级分" });
    sortOptions.push({ v: "avg", label: "平均分" }, { v: "best", label: "最高分" }, { v: "count", label: "提交数" });

    /* 口径行：当前排名用的指标 + 排序方向 + 范围。
       三者都来自本次渲染的 S.classFilter / S.studentSort / S.showElo，
       所以班级筛选、排序切换、等级分开关一改就会跟着变，不需要额外状态。 */
    var caliberName = sortMode === "avg" ? "平均分" : sortMode === "best" ? "最高分" :
      sortMode === "count" ? "提交数" : (cls ? "班内等级分" : "等级分");
    var caliberOrder = sortMode === "avg" ? "按平均分降序" : sortMode === "best" ? "按最高分降序" :
      sortMode === "count" ? "按提交数降序" : "按等级分降序";
    var caliberScope = cls ? "只看 " + cls : "全部学生";
    var caliberNote = sortMode === "elo"
      ? (cls ? "等级分只在本班内比较；基线 1000，只用于相对排序，不是官方分数" : "全年级所有班级混合比较的等级分，只用于跨班排序；基线 1000，不是官方分数")
      : (S.showElo ? "当前排序不看等级分" : "已在设置里关闭等级分，按平均分排序");
    var caliberHTML = '<div class="elo-caliber" title="' + esc(caliberNote) + '">' +
      '<span class="elo-caliber-k">当前：</span>' +
      '<span class="elo-caliber-v"><b>' + esc(caliberName) + "</b>" +
      '<span class="elo-caliber-sep">·</span>' + esc(caliberOrder) + "</span>" +
      '<span class="elo-caliber-scope">' + esc(caliberScope) + "</span></div>";

    var rows = ranked.map(function (s, i) {
      var last = s.subs.slice(-2);
      var trend = "—";
      if (last.length === 2) {
        var d = last[1].score - last[0].score;
        trend = d > 0 ? '<span class="trend-up">↑ +' + d + "</span>" : d < 0 ? '<span class="trend-down">↓ ' + d + "</span>" : '<span class="muted">–</span>';
      }
      var roster = rosterEntry(s.name, s.no, s.cls);
      return '<tr data-act="student" data-key="' + esc(s.key) + '"><td class="num rank">' + (s.count ? i + 1 : "—") + '</td><td class="name"><a class="linkname' + (roster ? "" : " linkname--out") + '" href="#/student/' + encodeURIComponent(s.key) + '">' + esc(s.name) + "</a>" +
        (roster ? "" : '<span class="roster-out" title="不在学生名单里；已有的作文与批改记录保留">名单外</span>') + "</td>" +
        '<td class="muted">' + esc(s.cls) + "</td>" +
        (S.showElo ? '<td class="num score">' + (s.games > 0 ? s.rating : "—") + "</td>" : "") +
        '<td class="num">' + (s.avg === null ? "—" : s.avg.toFixed(1)) + "</td>" +
        '<td class="num">' + (s.count || 0) + "</td><td>" + trend + "</td>" +
        '<td class="row-act">' + (roster ? '<button type="button" class="linkbtn" data-act="remove-from-roster" data-id="' + esc(roster.id) + '" title="只移出名单，不删除作文">移出名单</button>' : "") + "</td></tr>";
    }).join("");

    return '' +
      '<div class="desk-head"><div><div class="eyebrow">' + esc(cls || "全年级") + " · " + (S.showElo ? "等级分" : "平均分") + '</div><h1 class="assignment">学生榜</h1>' +
      '<div class="chips"><span class="tag">' + ranked.length + ' 名学生</span><span class="tag">' + sortLabel + '</span>' + (S.showElo ? '<span class="tag">动态 K</span>' : "") + "</div></div>" +
      '<div class="desk-actions"><button class="btn btn--line" data-act="add-student">＋ 添加学生</button>' +
      '<a class="btn btn--primary" href="#/report">班级报告</a></div></div>' +

      '<section class="stats">' +
      '<div class="stat"><span class="stat-k">学生</span><span class="stat-v">' + ranked.length + '<span class="unit">人</span></span></div>' +
      '<div class="stat"><span class="stat-k">' + (S.showElo ? "平均等级分" : "平均分") + '</span><span class="stat-v">' +
        (S.showElo ? (graded.length ? Math.round(avgRating) : "—") : (active.length ? avgScore.toFixed(1) : "—")) +
        (S.showElo ? "" : '<span class="unit">/ ' + TOTAL + '</span>') + "</span></div>" +
      '<div class="stat"><span class="stat-k">' + (S.showElo ? "最高等级分" : "最高平均分") + '</span><span class="stat-v">' +
        (best ? (S.showElo ? best.rating : (best.avg === null ? "—" : best.avg.toFixed(1))) : "—") + '<em>' + (best ? esc(best.name) : "") + "</em></span></div>" +
      '<div class="stat"><span class="stat-k">班级</span><span class="stat-v">' + (classes.length || 1) + '<span class="unit">个</span></span></div>' +
      "</section>" +

      '<div class="toolbar"><div class="rowflex">' +
      ddHTML("class-filter", cls, [{ v: "", label: "全部班级" }].concat(classes.map(function (c) { return { v: c, label: c }; }))) +
      ddHTML("student-sort", (sortOptions.filter(function (o) { return o.v === sortMode; })[0] || sortOptions[0]).label, sortOptions) + "</div>" +
      '<span class="tiny muted">' + (S.showElo ? "等级分以 1000 为基准；每道题更新一次，K 随已做作业数从 32 降到 16，未命名提交不计入。" : "已切换为平均分视图；可在设置里恢复完整视图。") + "</span></div>" +

      '<section class="panel">' + caliberHTML + '<div class="table-wrap"><table class="tbl matrix-ish"><thead><tr><th class="num">#</th><th>学生</th><th>班级</th>' +
        (S.showElo ? '<th class="num"><a class="set-label-help" href="#/help/rating" title="等级分基线 1000，只用于相对排序">等级分</a></th>' : "") +
      '<th class="num">平均分</th><th class="num">提交</th><th>最近变化</th><th></th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="' + (S.showElo ? 8 : 7) + '"><div class="empty">还没有学生。添加学生或导入学生作文后会自动出现。</div></td></tr>') +
      "</tbody></table></div></section>";
  }

    return { studentsHTML: studentsHTML };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.students = { init: init };
})();
