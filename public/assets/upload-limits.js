/* ============================================================
   批阅台 · 上传批量规则（单一规则源）
   - 浏览器：window.DESK_UPLOAD_LIMITS
   - Node：module.exports（供 tests/upload-cap.test.js 直接 require）
   图片与文本文件都没有数量硬上限；只在一次上传（含累计选择）
   超过 BULK_WARN_AT 时给一次软提示，不截断任何文件。
   判定本身是纯函数，是否已经提示过由调用方传入，避免重复弹窗。
   ============================================================ */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  else root.DESK_UPLOAD_LIMITS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var BULK_WARN_AT = 50;

  var MSG = {
    image: "一次上传超过 50 张，识别和页面会明显变慢，建议分批",
    text: "一次上传超过 50 份，加入和页面会明显变慢，建议分批"
  };

  /** 纯函数：本次上传（已选 + 新选）是否该弹软提示。已提示过就不再弹。 */
  function shouldWarnBulk(count, alreadyWarned) {
    var n = Number(count);
    if (!isFinite(n)) return false;
    return n > BULK_WARN_AT && !alreadyWarned;
  }

  /** 软提示文案：kind = "image"（图片）或 "text"（文本文件）。 */
  function messageFor(kind) {
    var key = String(kind || "").toLowerCase();
    return MSG[key] || MSG.image;
  }

  return {
    BULK_WARN_AT: BULK_WARN_AT,
    MSG: MSG,
    shouldWarnBulk: shouldWarnBulk,
    messageFor: messageFor
  };
});
