/* ============================================================
   批阅台 · 批量识别结果的入库判定（纯函数，不碰 DOM）
   - 名单匹配规则与 app.js 共用这一份，避免弹窗与核对页各算一套。
   - planRow() 决定一份识别结果能否自动入库：
     名单能对上、且正文非空 → 自动；其余都留在核对弹窗。
   - 挂到 window.DESK_MOD.batchPlan，由 app.js / views/batch.js 调用。
   ============================================================ */
(function () {
  "use strict";

  /* 姓名必须一致；学号能对上优先，题目班级能对上其次；同名学生多于一条时不再猜。 */
  function rosterMatch(roster, name, no, cls) {
    var n = String(name || "").trim().toLowerCase();
    if (!n) return null;
    var list = (roster || []).filter(function (s) {
      return String(s.name || "").trim().toLowerCase() === n;
    });
    if (!list.length) return null;
    if (no) {
      var byNo = list.filter(function (s) { return String(s.no || "") === String(no); })[0];
      if (byNo) return byNo;
    }
    if (cls) {
      var byClass = list.filter(function (s) { return String(s.class || "") === String(cls); })[0];
      if (byClass) return byClass;
    }
    return list.length === 1 ? list[0] : null;
  }

  /* 班级的「不指定」有两种写法：空字符串，或手填的「混合」。读取侧统一折算成空字符串。 */
  function normalizeClass(value) {
    var s = String(value || "").trim();
    if (!s || s === "混合" || s === "混合班级" || s === "混合班级（不指定）") return "";
    return s;
  }

  /* row = { name, no, text }；opts = { roster, assignmentClass }。
     返回 { name, no, text, known, cls, auto, reason }：
       reason = matched（自动入库）/ unmatched（名单里没有）/
                noname（姓名未识别）/ empty-body（名单内但正文为空）。
     cls 与人工核对时一致：名单班级 → 题目班级 → 留空（混合题目）。 */
  function planRow(row, opts) {
    opts = opts || {};
    var name = String((row && row.name) || "").trim();
    var no = String((row && row.no) || "").trim();
    var text = String((row && row.text) || "").trim();
    var assignmentClass = normalizeClass(opts.assignmentClass);
    var known = rosterMatch(opts.roster || [], name, no, assignmentClass);
    var reason = "matched";
    if (!known) reason = name ? "unmatched" : "noname";
    else if (!text) reason = "empty-body";
    return {
      name: name,
      no: no,
      text: text,
      known: known || null,
      cls: (known && known.class) || assignmentClass || "",
      auto: reason === "matched",
      reason: reason
    };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.batchPlan = { rosterMatch: rosterMatch, normalizeClass: normalizeClass, planRow: planRow };
})();
