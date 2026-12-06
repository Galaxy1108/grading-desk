/* ============================================================
   批阅台 · 评分维度（单一配置源）
   - 浏览器：window.DESK_RUBRIC
   - Node：module.exports（lib/ai.js 与 tests 直接 require）
   改维度 / 满分只改这里；data.js、engine.js、views/*.js 与
   lib/ai.js 的 MAX / KEYS / 提示词都从这里派生。
   ============================================================ */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  else root.DESK_RUBRIC = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var DIMENSIONS = [
    { key: "content", label: "内容与任务完成度", short: "内容", max: 6 },
    { key: "logic", label: "逻辑与结构", short: "逻辑", max: 4 },
    { key: "grammar", label: "语法准确", short: "语法", max: 5 },
    { key: "vocab", label: "词汇与表达", short: "词汇", max: 3 },
    { key: "punct", label: "标点清晰规范", short: "标点", max: 2 }
  ];

  var TOTAL = DIMENSIONS.reduce(function (sum, d) { return sum + d.max; }, 0);
  var KEYS = DIMENSIONS.map(function (d) { return d.key; });
  var MAX = {};
  DIMENSIONS.forEach(function (d) { MAX[d.key] = d.max; });

  return { DIMENSIONS: DIMENSIONS, TOTAL: TOTAL, KEYS: KEYS, MAX: MAX };
});
