/* ============================================================
   批阅台 · 并发规则（单一规则源）
   - 浏览器：window.DESK_LIMITS
   - Node：module.exports（供 tests/concurrency-limits.test.js 直接 require）
   并行批改与并行识别共用这一套阈值与提示渲染，只是提示里的动作名不同。
   判定依据是当前保存/选择的 Base URL 主机名（api.deepseek.com 及其子域）
   或 preset === "deepseek"：
     并发 > 2500 且 DeepSeek 官方 → 错误（设置页标红并阻止保存）；
     并发 > 20 且非官方 → 警告：可能触发服务商并发限制；
     并发 > 100 → 警告：数值过大且未测试，批改可能不稳定。
   SAFETY_MAX 只是实际发起批改时的内部上限，超出的提交继续排队。
   ============================================================ */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  else root.DESK_LIMITS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var SAFETY_MAX = 2500;
  var PROVIDER_WARN_AT = 20;
  var LARGE_WARN_AT = 100;
  var OFFICIAL_MAX = 2500;

  var MSG = {
    provider: "这样的设置可能会触发某些模型提供商的并发限制。",
    huge: "你真的需要如此巨大的并发数吗？由于未经过测试，在此并发数下的批改可能不稳定。",
    hugeOcr: "你真的需要如此巨大的并发数吗？由于未经过测试，在此并发数下的识别可能不稳定。",
    official: "超过了官方模型并发数限制。"
  };

  function hostOf(baseUrl) {
    var raw = String(baseUrl || "").trim();
    if (!raw) return "";
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = "https://" + raw;
    var u;
    try { u = new URL(raw); } catch (e) { return ""; }
    return String(u.hostname || "").toLowerCase();
  }

  /** 官方 API：主机名是 api.deepseek.com 或它的子域，或预设选的就是 deepseek。 */
  function isDeepSeekOfficial(baseUrl, preset) {
    if (String(preset || "").trim().toLowerCase() === "deepseek") return true;
    var host = hostOf(baseUrl);
    return host === "api.deepseek.com" || /\.api\.deepseek\.com$/.test(host);
  }

  function num(value) {
    var n = Number(value);
    return isFinite(n) ? n : NaN;
  }

  /** 分级提示：返回 {value, deepseek, level, blocked, notices:[{level, text}]}。
   *  opts.activity 为 "ocr" 时把「批改」换成「识别」，阈值与判定完全一致。 */
  function concState(opts) {
    opts = opts || {};
    var n = num(opts.value);
    var deepseek = isDeepSeekOfficial(opts.baseUrl, opts.preset);
    var hugeText = String(opts.activity || "grade").toLowerCase() === "ocr" ? MSG.hugeOcr : MSG.huge;
    var notices = [];
    if (isFinite(n) && n > OFFICIAL_MAX && deepseek) {
      // 错误优先：已经不可能保存，不再重复堆叠警告。
      notices.push({ level: "error", text: MSG.official });
    } else {
      if (isFinite(n) && n > PROVIDER_WARN_AT && !deepseek) notices.push({ level: "warn", text: MSG.provider });
      if (isFinite(n) && n > LARGE_WARN_AT) notices.push({ level: "warn", text: hugeText });
    }
    var level = "ok";
    notices.forEach(function (x) {
      if (x.level === "error") level = "error";
      else if (level !== "error") level = "warn";
    });
    return {
      value: n,
      deepseek: deepseek,
      level: level,
      blocked: level === "error",
      notices: notices
    };
  }

  /** 兼容旧调用点：并行批改的命名入口，实际走同一套 concState。 */
  function gradeConcState(opts) {
    return concState(opts);
  }

  /** 实际发起批改时的 worker 数：不小于 1，最多 SAFETY_MAX，其余继续排队。 */
  function workerCount(value) {
    var n = Math.floor(num(value));
    if (!isFinite(n) || n < 1) n = 1;
    return Math.min(SAFETY_MAX, n);
  }

  return {
    SAFETY_MAX: SAFETY_MAX,
    PROVIDER_WARN_AT: PROVIDER_WARN_AT,
    LARGE_WARN_AT: LARGE_WARN_AT,
    OFFICIAL_MAX: OFFICIAL_MAX,
    MSG: MSG,
    hostOf: hostOf,
    isDeepSeekOfficial: isDeepSeekOfficial,
    concState: concState,
    gradeConcState: gradeConcState,
    workerCount: workerCount
  };
});
