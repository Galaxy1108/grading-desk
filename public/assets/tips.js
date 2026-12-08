/* ============================================================
   批阅台 · 首次使用提示（纯判定 + 文案常量）
   - 浏览器：window.DESK_TIPS
   - Node：module.exports（供 tests/tips.test.js 直接 require）
   设备级偏好由 app.js 用 sync.js 的 persist("tips", ...) 保存，
   不进服务器同步；这里只负责「该不该显示」与文案。
   ============================================================ */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  else root.DESK_TIPS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* 以「提示」为目的的 info 通知：留足阅读时间，不影响错误 / 警告的既有规则。 */
  var TIP_TIMEOUT = 9000;

  var KINDS = {
    // 设置弹窗：一直出现，直到用户点「不再提示」。
    settings: { field: "settingsDismissed" },
    // 第一次真正产生提交后出现一次。
    firstImport: { field: "firstImportSeen" },
    // 第一次发起并行批改后出现一次。
    firstGrade: { field: "firstGradeSeen" }
  };

  var TEXT = {
    settings: "想知道怎么设置？点击设置项的标题可以看说明。",
    firstImport: "批改可以在题目页右上角点『并行批改』一次处理全部。",
    firstGrade: "并发数可以在 设置 → 批改行为 里调整。"
  };

  function fieldOf(kind) {
    var def = KINDS[kind];
    if (!def) throw new Error("未知提示：" + kind);
    return def.field;
  }

  /** 纯函数：按本地偏好判断这条提示现在是否该出现。 */
  function shouldShow(kind, prefs) {
    var field = fieldOf(kind);
    return !(prefs && prefs[field] === true);
  }

  /** 纯函数：返回标记后的新偏好对象，不修改传入对象。 */
  function markSeen(kind, prefs) {
    var field = fieldOf(kind);
    var out = {};
    Object.keys(prefs || {}).forEach(function (k) { out[k] = prefs[k]; });
    out[field] = true;
    return out;
  }

  return {
    TIP_TIMEOUT: TIP_TIMEOUT,
    KINDS: KINDS,
    TEXT: TEXT,
    fieldOf: fieldOf,
    shouldShow: shouldShow,
    markSeen: markSeen
  };
});
