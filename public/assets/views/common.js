/* ============================================================
   批阅台 · 共用片段（下拉、状态、姓名链接、难度标签、题目照片入口）
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, esc = ctx.esc, skey = ctx.skey;
    var assignmentDifficulty = ctx.assignmentDifficulty;
    var normalizeClass = ctx.normalizeClass;

  /* 姓名 + 班级（缺省未分班）+ 学号（双方都有时）严格对齐名单，避免同名跨班误判。 */
  function rosterEntry(name, no, cls) {
    var c = cls || "未分班";
    return (S.roster || []).filter(function (r) {
      if (String(r.name || "") !== String(name || "")) return false;
      if (String(r.class || "未分班") !== String(c)) return false;
      return !r.no || !no || String(r.no) === String(no);
    })[0] || null;
  }

  var DD_CHEV = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';
  function ddHTML(id, value, items, label) {
    var cur = items.filter(function (i) { return String(i.v) === String(value); })[0] || items[0] || { label: "" };
    var menuId = "dd-menu-" + String(id).replace(/[^A-Za-z0-9_-]+/g, "-");
    return '<div class="dd" data-dd="' + id + '">' +
      '<button type="button" class="dd-btn" data-act="dd-toggle" data-dd="' + id + '" aria-haspopup="listbox" aria-expanded="false" aria-controls="' + menuId + '"><span>' + esc(cur.label) + "</span>" + DD_CHEV + "</button>" +
      '<div class="dd-menu" id="' + menuId + '" role="listbox" aria-label="' + esc(label || "选项") + '" hidden>' + items.map(function (i) {
        var on = String(i.v) === String(value);
        return '<button type="button" role="option" tabindex="-1" aria-selected="' + (on ? "true" : "false") + '" data-act="dd-pick" data-dd="' + id + '" data-value="' + esc(i.v) + '"' + (on ? ' class="on"' : "") + ">" + esc(i.label) + "</button>";
      }).join("") + "</div></div>";
  }

  function aMeta(a) {
    var parts = [];
    if (a.term) parts.push(a.term);
    if (normalizeClass(a.cls)) parts.push(normalizeClass(a.cls));
    if (a.type) parts.push(a.type);
    return parts.join(" · ") || "英语写作";
  }
  function deskClassFilterHTML(subs) {
    var classes = [];
    subs.forEach(function (s) { var c = s.cls || ""; if (c && classes.indexOf(c) < 0) classes.push(c); });
    var items = [{ v: "", label: "全部班级" }].concat(classes.map(function (c) { return { v: c, label: c }; }));
    return ddHTML("desk-class", S.deskClassFilter, items);
  }

  function statusPill(s) {
    if (s.status === "done") return '<span class="pill pill--done"><i></i>已批改</span>';
    if (s.status === "queued") return '<span class="pill pill--queued"><i></i>排队中</span>';
    if (s.status === "grading") return '<span class="pill pill--grading"><i></i>批改中</span>';
    if (s.status === "error") return '<span class="pill pill--error"><i></i>失败</span>';
    return '<span class="pill pill--wait"><i></i>待批改</span>';
  }

  function nameLink(sub) {
    if (sub.anon) return esc(sub.name || "未命名");
    var inRoster = !!rosterEntry(sub.name, sub.no, sub.cls);
    return '<a class="linkname' + (inRoster ? "" : " linkname--out") + '" href="#/student/' + encodeURIComponent(skey(sub)) + '" data-act="student" data-key="' + esc(skey(sub)) + '">' + esc(sub.name || "未命名") + "</a>" +
      (inRoster ? "" : '<span class="roster-out" title="不在学生名单里；已有的作文与批改记录保留">名单外</span>');
  }

  function difficultyTag(a) {
    var d = assignmentDifficulty(a);
    if (!d) return "";
    return '<span class="tag" title="难度指数 ' + d.elo + '（基准 1000）· 样本 ' + d.n +
      ' 人 · 置信' + d.conf + '"><a class="set-label-help" href="#/help/difficulty" title="难度由历史得分推算，不参与等级分">难度</a> ' +
      d.level + " · " + d.n + " 人</span>";
  }

  function topicDropHTML(pickId, fileId, statusId, prevId) {
    return '<div class="topic-drop" id="' + pickId + '"><span class="td-ic">题</span>' +
      '<div class="td-text"><b>拖入 / 点击上传题目照片</b><span>AI 解析标题、要求和要点，自动填入下面</span></div>' +
      '<span class="tiny muted" id="' + statusId + '">jpg / png / webp</span>' +
      '<input type="file" id="' + fileId + '" accept="image/*" hidden></div>' +
      '<div class="topic-prev" id="' + prevId + '"></div>';
  }

    return { ddHTML: ddHTML, aMeta: aMeta, deskClassFilterHTML: deskClassFilterHTML, statusPill: statusPill, nameLink: nameLink, difficultyTag: difficultyTag, topicDropHTML: topicDropHTML };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.common = { init: init };
})();
