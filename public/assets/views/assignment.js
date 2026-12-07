/* ============================================================
   批阅台 · 作业页与班级报告
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, E = ctx.E, DESK = ctx.DESK, ICON = ctx.ICON, esc = ctx.esc;
    var $ = ctx.$, total = ctx.total, wordsOf = ctx.wordsOf;
    var currentAssignment = ctx.currentAssignment, formatRequirement = ctx.formatRequirement;
    var difficultyTag = ctx.difficultyTag, ddHTML = ctx.ddHTML, aMeta = ctx.aMeta;
    var normalizeClass = ctx.normalizeClass;
    var assignmentDifficultyCross = ctx.assignmentDifficultyCross;
    var statusPill = ctx.statusPill, nameLink = ctx.nameLink, deskClassFilterHTML = ctx.deskClassFilterHTML;
    var TOTAL = DESK.rubricTotal;

  /* ---------- desk ---------- */

  /* 全年级相对刻度：与班内标签并列，口径写在标签和悬停提示里。
     计算方法见 stats.js 的 assignmentDifficultyCross；样本不足时显示“待样本”，
     并说明需要哪些前置样本，避免让人误以为难度为 0。 */
  function crossTag(a) {
    var d = assignmentDifficultyCross ? assignmentDifficultyCross(a) : null;
    if (!d) {
      return '<span class="tag tag--line" title="' + esc("全年级相对难度：把各班历史提交的平均残差作为锚去偏，放到同一个 0–" + TOTAL + " 刻度上比较（正值偏难，0 = 与历史水平持平）。只用本作业之前的已完成提交；要求本作业至少 8 名已完成学生、每个参与班级各有至少 5 条历史残差。当前样本不足，暂不给出数值。") + '">全年级相对难度 待样本</span>';
    }
    var per = d.classes.map(function (c) {
      return esc(c.cls) + " " + c.n + " 人 / 锚 " + c.samples + " 条";
    }).join("；");
    var tip = "全年级相对难度：以各班历史提交的平均残差为锚去偏，再取残差中位数并取反（正值偏难，0 = 与历史水平持平）。只用本作业之前的已完成提交；样本 " +
      d.n + " 人 / " + d.classes.length + " 班（" + per + "）。不参与学生等级分。";
    return '<span class="tag tag--line" title="' + esc(tip) + '">全年级相对难度 ' + d.level + " · " + d.n + " 人 / " + d.classes.length + " 班</span>";
  }

  /* 班级为空的作业面向多个班：报告里用「混合班级」当标题，不显示空括号或假的班名。 */
  function classLabel(a) {
    return normalizeClass(a && a.cls) || "混合班级";
  }

  function deskHTML() {
    var a = currentAssignment();
    var subs = a.submissions.slice();
    if (S.subSort === "score-desc" || S.subSort === "score-asc") {
      var dir = S.subSort === "score-desc" ? -1 : 1;
      subs.sort(function (x, y) {
        var dx = x.status === "done" ? total(x) : null;
        var dy = y.status === "done" ? total(y) : null;
        if (dx === null && dy === null) return String(x.submitted || "").localeCompare(String(y.submitted || ""));
        if (dx === null) return 1;
        if (dy === null) return -1;
        return dir * (dx - dy) || String(x.submitted || "").localeCompare(String(y.submitted || ""));
      });
    }
    var st = E.stats(subs);
    var cs = E.classSummary(subs);
    var pending = subs.filter(function (s) { return s.status !== "done"; }).length;
    var range = st.done ? st.min + "–" + st.max : "—";

    var rows = subs.map(subRowHTML).join("");

    var table = subs.length
      ? '<div class="table-wrap"><table class="tbl sub-table"><thead><tr><th>学生</th><th>学号</th><th>状态</th><th class="num">字数</th><th class="num"><button type="button" class="th-sort" data-act="sub-sort" title="按得分排序">得分' + (S.subSort === "score-desc" ? " ↓" : S.subSort === "score-asc" ? " ↑" : "") + "</button></th><th>档位</th><th>提交</th><th></th></tr></thead><tbody>" + rows + "</tbody></table></div>"
      : '<div class="empty"><b>这份作业还没有提交</b>上传图片或文本，AI 会识别姓名与正文。<br><button class="btn btn--primary" data-act="upload" style="margin-top:12px">导入学生作文</button></div>';

    var jobbar = "";
    if (S.job) {
      var pct = S.job.total ? Math.round(S.job.done / S.job.total * 100) : 0;
      jobbar = '<div class="jobbar"><span>正在批改 · ' + S.job.total + ' 份 · 并行 ' + (S.job.workers || "?") + '</span><span class="track"><span class="fill" id="job-fill" style="width:' + pct + '%"></span></span><span class="pct" id="job-pct">' + S.job.done + "/" + S.job.total + "</span></div>";
    } else if (S.recovering) {
      jobbar = '<div class="jobbar jobbar--recover"><span>正在批改 · 已完成 ' + S.recoverDone + "/" + S.recoverTotal + '</span><span class="track"><span class="fill" style="width:' + (S.recoverTotal ? Math.round(S.recoverDone / S.recoverTotal * 100) : 0) + '%"></span></span></div>';
    } else if (S.lastJob && S.lastJob.assignmentId === a.id && S.lastJob.interrupted) {
      var lp = S.lastJob.total ? Math.round(S.lastJob.done / S.lastJob.total * 100) : 0;
      jobbar = '<div class="jobbar jobbar--err"><span>上次批改中断 · ' + S.lastJob.done + "/" + S.lastJob.total + '</span><span class="track"><span class="fill" style="width:' + lp + '%"></span></span><button class="linkbtn" data-act="grade-all">重试失败项</button></div>';
    }

    var pts = a.points.map(function (p) { return "<li><span>" + esc(p.t) + "</span></li>"; }).join("");

    return '' +
      '<div class="crumb"><a href="#/">工作台</a><span class="sep">/</span><span class="now">' + esc(a.title) + "</span></div>" +
      '<div class="desk-head"><div class="desk-title">' +
      '<div class="eyebrow">' + esc(S.deskTab === "report" ? [classLabel(a), a.term].filter(Boolean).join(" · ") : aMeta(a)) + "</div>" +
      '<h1 class="assignment">' + esc(a.title) + "</h1>" +
      '<div class="chips"><span class="tag">' + TOTAL + ' 分制 · 五维</span>' + difficultyTag(a) + crossTag(a) + '<span class="tag">' + subs.length + " 份</span>" + (a.due ? '<span class="tag">截止 ' + esc(a.due) + "</span>" : "") +
      (pending ? '<span class="tag tag--blue">' + pending + " 份待批</span>" : "") + "</div></div>" +
      '<div class="desk-actions"><button class="btn btn--danger" data-act="delete-assignment">删除题目</button><button class="btn btn--ghost" data-act="edit-assignment">编辑题目</button>' +
      '<div class="menu-wrap"><button class="btn btn--line" data-act="export-menu">' + ICON.down + '导出</button></div>' +
      '<button class="btn btn--line" data-act="grade-all">并行批改</button>' +
      '<button class="btn btn--primary" data-act="upload">' + ICON.plus + "导入学生作文</button></div></div>" +

      '<div class="subtabs"><button class="subtab' + (S.deskTab === "list" ? " on" : "") + '" data-act="desk-tab" data-tab="list">作业列表</button>' +
      '<button class="subtab' + (S.deskTab === "report" ? " on" : "") + '" data-act="desk-tab" data-tab="report">班级报告</button>' +
      (S.deskTab === "report" ? '<span class="spacer"></span><button class="btn btn--line btn--sm" data-act="export-pdf-class">导出 PDF</button><button class="btn btn--line btn--sm" data-act="export-class-md">导出 MD</button><button class="btn btn--primary btn--sm" data-act="export-class-html">导出 HTML</button>' : "") +
      "</div>" +
      (S.deskTab === "report" ? reportHTML(true) : "") +
      (S.deskTab === "report" ? "" :
      '<section class="stats">' +
      '<div class="stat"><span class="stat-k">已批改</span><span class="stat-v">' + st.done + "<em>/ " + subs.length + "</em></span></div>" +
      '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.done ? st.avg.toFixed(1) : "—") + '<span class="unit">/ ' + TOTAL + '</span></span></div>' +
      '<div class="stat"><span class="stat-k">得分区间</span><span class="stat-v">' + range + "</span></div>" +
      '<div class="stat"><span class="stat-k">待处理</span><span class="stat-v">' + pending + '<span class="unit">份</span></span></div>' +
      "</section>" +

      '<div class="desk-grid">' +
      '<section class="panel list-panel"><div class="panel-h"><span class="panel-t">作业列表</span><span class="count">' + subs.length + " 份</span>" +
      '<span class="right">' + deskClassFilterHTML(subs) + '<input class="input input--sm" id="filter" placeholder="筛选姓名或学号" autocomplete="off"></span></div>' +
      jobbar + table + "</section>" +

      '<aside class="rail">' +
      '<section class="panel"><div class="panel-h"><span class="panel-t">题目要求</span></div><div class="rail-body"><p class="req">' + esc(formatRequirement(a.requirement)) + '</p><ol class="pts">' + pts + "</ol></div></section>" +
      '<section class="panel"><div class="panel-h"><span class="panel-t">教研摘要</span><button class="linkbtn" data-act="regen">重新生成</button></div>' +
      '<div class="sum-card"><p class="sum">' + esc(cs.lead) + "</p>" +
      (cs.items.length ? '<ul class="sum-list">' + cs.items.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "") +
      "</div></section></aside></div>");
  }

  function subRowHTML(s) {
    var done = s.status === "done";
    var t = done ? total(s) : "—";
    var band = done ? E.bandOf(t) : null;
    var words = wordsOf(s);
    return '<tr data-act="open" data-id="' + esc(s.id) + '" data-cls="' + esc(s.cls || "") + '" tabindex="0">' +
      '<td class="name">' + nameLink(s) + "</td>" +
      '<td class="no">' + esc(s.no) + "</td>" +
      "<td>" + statusPill(s) + "</td>" +
      '<td class="num">' + (words || "—") + "</td>" +
      '<td class="num score">' + t + "</td>" +
      "<td>" + (band ? '<span class="band band--' + band.id + '">' + band.name + "</span>" : '<span class="muted">—</span>') + "</td>" +
      '<td class="time">' + esc(s.time) + "</td>" +
      '<td class="go">→</td></tr>';
  }

  function refreshRow(sub) {
    var row = $('.sub-table tbody tr[data-id="' + sub.id + '"]');
    if (!row) return;
    var tmp = document.createElement("tbody");
    tmp.innerHTML = subRowHTML(sub);
    row.replaceWith(tmp.firstElementChild);
  }

  /* ---------- class report ---------- */
  function reportHTML(embed) {
    var a = currentAssignment();
    var subs = a.submissions;
    var st = E.stats(subs);
    var cs = E.classSummary(subs);
    var maxCount = Math.max.apply(null, DESK.bands.map(function (b) { return st.dist[b.id] || 0; }).concat([1]));

    var distBars = DESK.bands.map(function (b) {
      var n = st.dist[b.id] || 0;
      return '<div class="bar-row"><span>' + b.name + " " + b.range + '</span><span class="bar-track"><span class="bar-fill" style="width:' + (n / maxCount * 100) + '%"></span></span><span class="n">' + n + "</span></div>";
    }).join("");
    var dimBars = st.dims.map(function (d) {
      return '<div class="bar-row"><span>' + d.label + '</span><span class="bar-track"><span class="bar-fill" style="width:' + (d.avg / d.max * 100) + '%"></span></span><span class="n">' + d.avg.toFixed(1) + "</span></div>";
    }).join("");
    var issueCards = st.common.slice(0, 4).map(function (c) {
      var first = c.example;
      return '<div class="issue"><div class="t"><span>' + esc(c.cat) + "</span><span>" + c.students + " 人 · " + c.count + ' 处</span></div><div class="d">' + esc(first ? first.orig : "") + " → " + esc(first ? first.fix : "") + "</div></div>";
    }).join("");

    var rows = subs.map(function (s) {
      var t = s.status === "done" ? total(s) : "—";
      var b = s.status === "done" ? E.bandOf(t) : null;
      return '<tr data-act="open" data-id="' + esc(s.id) + '"><td class="name">' + nameLink(s) + '</td><td class="num">' + esc(s.no) + "</td>" +
        DESK.rubric.map(function (r) { return '<td class="num">' + (s.scores ? s.scores[r.key] : "—") + "</td>"; }).join("") +
        '<td class="num"><b>' + t + "</b></td><td>" + (b ? '<span class="band band--' + b.id + '">' + b.name + "</span>" : "—") + "</td>" +
        '<td class="sum">' + esc(s.status === "done" ? s.summary : "待批改") + "</td></tr>";
    }).join("");

    var out = '' +
      '<div class="desk-head"><div><div class="eyebrow">' + esc([classLabel(a), a.term].filter(Boolean).join(" · ")) + '</div><h1 class="assignment">班级批改报告</h1>' +
      '<div class="chips"><span class="tag">' + st.done + " / " + subs.length + ' 份</span><span class="tag">' + TOTAL + ' 分制</span>' + difficultyTag(a) + crossTag(a) + '<span class="tag">' + esc(a.title) + "</span></div></div>" +
      '<div class="desk-actions">' + ddHTML("report-assign", a.id, S.assignments.map(function (x) { return { v: x.id, label: x.title }; })) +
      '<button class="btn btn--line" data-act="export-pdf-class">导出 PDF</button>' +
      '<button class="btn btn--line" data-act="export-class-md">导出 MD</button>' +
      '<button class="btn btn--primary" data-act="export-class-html">导出 HTML</button></div></div>' +

      '<section class="kpis">' +
      '<div class="kpi"><div class="k">平均分</div><div class="v">' + (st.done ? st.avg.toFixed(1) : "—") + '</div><div class="s">满分 ' + TOTAL + '</div></div>' +
      '<div class="kpi"><div class="k">最高 / 最低</div><div class="v">' + st.max + ' <span style="font-size:14px;color:var(--muted)">/ ' + st.min + '</span></div><div class="s">' + st.done + " 份已批</div></div>" +
      '<div class="kpi"><div class="k">五档</div><div class="v">' + (st.dist[5] || 0) + '<span style="font-size:12px;color:var(--muted)"> 份</span></div><div class="s">' + DESK.bands[0].range + ' 分</div></div>' +
      '<div class="kpi"><div class="k">共性问题</div><div class="v">' + st.common.length + '</div><div class="s">' + esc(st.common.length ? st.common.slice(0, 2).map(function (c) { return c.cat; }).join("、") : "样本不足") + "</div></div>" +
      "</section>" +

      '<div class="report-grid">' +
      '<div class="rg-main">' +
      '<section class="panel rg-sec"><h3>分数分布 <span>按五档统计</span></h3><div class="bars">' + distBars + "</div></section>" +
      '<section class="panel rg-sec"><h3>维度均分 <span>满分占比</span></h3><div class="bars">' + dimBars + "</div></section>" +
      '<section class="panel rg-sec"><h3>学生明细 <span>点击行进入批改</span></h3><div class="table-wrap"><table class="tbl cls-table"><thead><tr><th>学生</th><th class="num">学号</th>' +
      DESK.rubric.map(function (r) { return '<th class="num">' + r.short + "</th>"; }).join("") +
      '<th class="num">总分</th><th>档位</th><th>评语摘要</th></tr></thead><tbody>' + rows + "</tbody></table></div></section>" +
      "</div>" +
      '<aside class="rail">' +
      '<section class="panel"><div class="panel-h"><span class="panel-t">教研摘要</span><button class="linkbtn" data-act="regen">重新生成</button></div>' +
      '<div class="sum-card"><p class="sum">' + esc(cs.lead) + "</p>" +
      (cs.items.length ? '<ul class="sum-list">' + cs.items.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "") +

      '<section class="panel"><div class="panel-h"><span class="panel-t">共性问题</span><span class="count">' + st.common.length + ' 类</span></div><div class="rail-body">' +
      (issueCards ? '<div class="issue-grid" style="grid-template-columns:1fr">' + issueCards + "</div>" : '<p class="rail-note">还没有跨学生重复的问题，样本少时不强行归纳。</p>') +
      "</div></section></aside></div>";
    return embed ? out.slice(out.indexOf('<section class="kpis">')) : out;
  }

    return { deskHTML: deskHTML, subRowHTML: subRowHTML, refreshRow: refreshRow, reportHTML: reportHTML };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.assignment = { init: init };
})();
