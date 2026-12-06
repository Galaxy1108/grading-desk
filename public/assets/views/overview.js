/* ============================================================
   批阅台 · 总览页
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, E = ctx.E, DESK = ctx.DESK, ICON = ctx.ICON;
    var esc = ctx.esc, today = ctx.today, total = ctx.total;
    var rankedList = ctx.rankedList, rankedByAvg = ctx.rankedByAvg, assignmentDifficulty = ctx.assignmentDifficulty;
    var assignmentDifficultyCross = ctx.assignmentDifficultyCross;
    var nameLink = ctx.nameLink;
    var TOTAL = DESK.rubricTotal;

  /* ---------- overview ---------- */

  /* 卡片里与班内“难度”并列的全年级口径；方法、样本数放在悬停提示里。 */
  function crossNote(a) {
    var c = assignmentDifficultyCross ? assignmentDifficultyCross(a) : null;
    if (!c) {
      return ' · <span title="' + esc("全年级相对难度：把各班历史提交的平均残差作为锚去偏，放到同一个 0–" + TOTAL + " 刻度上比较（正值偏难，0 = 与历史水平持平）。只用本作业之前的已完成提交；要求本作业至少 8 名已完成学生、每个参与班级各有至少 5 条历史残差。当前样本不足。") + '">全年级相对难度 待样本</span>';
    }
    var per = c.classes.map(function (x) {
      return esc(x.cls) + " " + x.n + " 人 / 锚 " + x.samples + " 条";
    }).join("；");
    var tip = "全年级相对难度：以各班历史提交的平均残差为锚去偏，再取残差中位数并取反（正值偏难，0 = 与历史水平持平）。只用本作业之前的已完成提交；样本 " +
      c.n + " 人 / " + c.classes.length + " 班（" + per + "）。不参与学生等级分。";
    return ' · <span title="' + esc(tip) + '">全年级相对难度 ' + c.level + "（" + c.n + " 人 / " + c.classes.length + " 班）</span>";
  }

  function overviewHTML() {
    var all = [];
    S.assignments.forEach(function (a) { a.submissions.forEach(function (s) { all.push({ a: a, s: s }); }); });
    var done = all.filter(function (x) { return x.s.status === "done"; });
    var st = E.stats(done.map(function (x) { return x.s; }));
    var ranked = rankedList();
    var pending = all.length - done.length;

    var cards = S.assignments.map(function (a) {
      var d = a.submissions.filter(function (s) { return s.status === "done"; });
      var avg = d.length ? E.stats(d).avg.toFixed(1) : "—";
      var pct = a.submissions.length ? Math.round(d.length / a.submissions.length * 100) : 0;
      var diff = assignmentDifficulty(a);
      return '<a class="acard" href="#/a/' + esc(a.id) + '">' +
        '<div class="ac-top"><span class="tag">' + esc(a.type || "英语写作") + '</span>' + ((a.term || a.cls) ? '<span class="ac-term">' + esc(a.term || a.cls) + "</span>" : "") + "</div>" +
        "<h3>" + esc(a.title) + "</h3>" +
        '<div class="ac-meta">' + a.submissions.length + " 份 · 平均 " + avg + " · 待批 " + (a.submissions.length - d.length) + (diff ? " · 难度" + diff.level : "") + crossNote(a) + "</div>" +
        '<div class="ac-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="ac-foot"><span>' + d.length + "/" + a.submissions.length + " 已批</span><span>打开 →</span></div></a>";
    }).join("");

    var recent = done.slice().sort(function (x, y) {
      return String(y.s.submitted || "").localeCompare(String(x.s.submitted || ""));
    }).slice(0, 8).map(function (x) {
      var b = E.bandOf(total(x.s));
      return "<tr data-act=\"open\" data-id=\"" + esc(x.s.id) + '">' +
        '<td class="name">' + nameLink(x.s) + "</td>" +
        '<td class="muted">' + esc(x.a.title) + "</td>" +
        '<td class="num score">' + total(x.s) + "</td>" +
        '<td><span class="band band--' + b.id + '">' + b.name + "</span></td>" +
        '<td class="time">' + esc((x.s.submitted || "").slice(0, 10)) + "</td></tr>";
    }).join("");

    var topList = (S.showElo ? rankedList() : rankedByAvg()).filter(function (s) { return s.count > 0; }).slice(0, 5);
    var top = topList.map(function (s, i) {
      return '<a class="rankrow" href="#/student/' + encodeURIComponent(s.key) + '">' +
        '<span class="rn">' + (i + 1) + "</span>" +
        '<span class="rname">' + esc(s.name) + '<span class="rcls">' + esc(s.cls) + "</span></span>" +
        '<span class="rval">' + (S.showElo ? s.rating : (s.avg === null ? "—" : s.avg.toFixed(1))) + "</span></a>";
    }).join("");

    return '' +
      '<div class="desk-head"><div><div class="eyebrow">教学总览 · ' + esc(today()) + '</div><h1 class="assignment">工作台</h1>' +
      '<div class="chips"><span class="tag">' + S.assignments.length + ' 次作业</span><span class="tag">' + done.length + " 份已批</span>" +
      '<span class="tag">' + ranked.length + " 名学生</span>" + (pending ? '<span class="tag tag--blue">' + pending + " 份待批</span>" : "") + "</div></div>" +
      '<div class="desk-actions"><a class="btn btn--line" href="#/students">学生榜</a>' +
      '<button class="btn btn--primary" data-act="new-assignment">' + ICON.plus + "新建题目</button></div></div>" +

      '<section class="stats">' +
      '<div class="stat"><span class="stat-k">作业</span><span class="stat-v">' + S.assignments.length + '<span class="unit">次</span></span></div>' +
      '<div class="stat"><span class="stat-k">已批改</span><span class="stat-v">' + done.length + '<em>/ ' + all.length + "</em></span></div>" +
      '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.done ? st.avg.toFixed(1) : "—") + '<span class="unit">/ ' + TOTAL + '</span></span></div>' +
      '<div class="stat"><span class="stat-k">学生</span><span class="stat-v">' + ranked.length + '<span class="unit">人</span></span></div>' +
      "</section>" +

      '<div class="overview-grid">' +
      '<div class="ov-main">' +
      '<div class="assign-grid">' + cards + '<button class="acard acard--add" data-act="new-assignment"><span>＋</span>新建题目</button></div>' +
      '<section class="panel"><div class="panel-h"><span class="panel-t">最近批改</span><span class="count">' + done.length + " 份</span></div>" +
      (recent ? '<div class="table-wrap"><table class="tbl ov-table"><thead><tr><th>学生</th><th>作业</th><th class="num">得分</th><th>档位</th><th>时间</th></tr></thead><tbody>' + recent + "</tbody></table></div>" : '<div class="empty">还没有批改记录。</div>') +
      "</section></div>" +
      '<aside class="rail">' +
      '<section class="panel"><div class="panel-h"><span class="panel-t">学生榜</span><a class="linkbtn" href="#/students">全部</a></div>' +
      '<div class="ranklist">' + (top || '<div class="empty tiny">还没有学生数据。</div>') + "</div>" +

      '<section class="panel"><div class="panel-h"><span class="panel-t">批改口径</span></div>' +
      '<div class="rail-body"><p class="rail-note">五维：内容 6 · 逻辑 4 · 语法 5 · 词汇 3 · 标点 2。提示词可以在「编辑题目」里修改。</p>' +
      '<div class="rowflex" style="margin-top:10px"><button class="btn btn--ghost btn--sm" data-act="settings">模型设置</button></div></div></section>' +
      "</aside></div>";
  }

    return { overviewHTML: overviewHTML };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.overview = { init: init };
})();
