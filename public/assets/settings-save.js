/* ============================================================
   设置保存辅助
   ------------------------------------------------------------
   设置弹窗的「应用 / 保存」提交与关闭保护，这里把判定抽成纯函数，
   让 app.js 与 node:vm 测试共用同一套规则：

   1. 思考强度回填：保存成功后以服务端返回的 reasoning 为准回填
      #ai-reasoning-ocr / #ai-reasoning-grade，并把这组值当作
      S.ai.reasoning 的缓存。即使提交时某个字段没被读到，界面也
      立刻显示服务端的真实状态。
   2. 字段缺失中止：两个选择器任一不存在（旧缓存页面、DOM 未挂载）
      时返回 null，调用方必须中止保存，不能悄悄提交旧值。
   3. 未保存改动：打开设置弹窗时给 Base / 模型 / 密钥 / 思考强度 /
      并行份数记一份基线。关闭（取消、点遮罩、ESC、X）时若存在差异，
      第一次只提醒「有未保存的改动」且不关闭；再点一次才放弃改动关闭，
      避免用户误以为改动已自动保存。

   get(selector) 即 app.js 的 $（document.querySelector），测试里传
   一个假实现即可，不依赖真实 DOM。
   ============================================================ */
(function () {
  "use strict";

  var MISSING_UI_MSG = "界面未加载完成，请刷新页面后重试";
  var DIRTY_MSG = "有未保存的改动，再点一次关闭将放弃这些改动";
  var REASONING_IDS = ["ai-reasoning-ocr", "ai-reasoning-grade"];
  var TRACKED_IDS = REASONING_IDS.concat(["ai-base", "ai-model", "ai-key", "ocr-conc", "grade-conc"]);

  function fieldValue(el) {
    return el && el.value != null ? String(el.value) : "";
  }

  /** 读当前两个思考强度选择器；任一不存在返回 null（调用方据此中止保存）。 */
  function readReasoning(get) {
    if (typeof get !== "function") return null;
    var ocr = get("#" + REASONING_IDS[0]);
    var grade = get("#" + REASONING_IDS[1]);
    if (!ocr || !grade) return null;
    return { ocr: fieldValue(ocr), grade: fieldValue(grade) };
  }

  /**
   * 用服务端返回值回填两个选择器，并返回回填后的 { ocr, grade }。
   * 服务端没带某个字段时保留该选择器现有值（不会写空），但返回值仍是
   * 回填后的真实 DOM 值，供调用方同步 S.ai.reasoning。
   */
  function applyReasoning(get, reasoning) {
    if (typeof get !== "function") return null;
    var ocr = get("#" + REASONING_IDS[0]);
    var grade = get("#" + REASONING_IDS[1]);
    if (!ocr || !grade) return null;
    reasoning = reasoning || {};
    if (reasoning.ocr != null) ocr.value = String(reasoning.ocr);
    if (reasoning.grade != null) grade.value = String(reasoning.grade);
    return { ocr: fieldValue(ocr), grade: fieldValue(grade) };
  }

  /** 记录被追踪字段的当前值；缺失的字段记为 null。 */
  function capture(get) {
    var snap = {};
    TRACKED_IDS.forEach(function (id) {
      var el = typeof get === "function" ? get("#" + id) : null;
      snap[id] = el ? fieldValue(el) : null;
    });
    return snap;
  }

  /** 与基线比较，返回改动过的字段 id（界面缺失的字段一律不算改动）。 */
  function changedIds(get, snapshot) {
    if (!snapshot || typeof get !== "function") return [];
    return TRACKED_IDS.filter(function (id) {
      if (snapshot[id] === null) return false;
      var el = get("#" + id);
      if (!el) return false;
      return fieldValue(el) !== snapshot[id];
    });
  }

  /**
   * 一次「打开设置弹窗」的未保存改动追踪器。
   * refresh()：保存成功后重置基线（保存过就不算未保存）；
   * requestClose(notify)：关闭前的守卫，返回：
   *   "clean"   没有改动，调用方直接关闭；
   *   "warn"    第一次带着改动关闭：notify 提示一次，调用方不关闭；
   *   "discard" 同一轮里第二次关闭：用户确认放弃，调用方关闭。
   */
  function createTracker(get) {
    var tracker = {
      snapshot: capture(get),
      discardConfirmed: false,
      changed: function () { return changedIds(get, tracker.snapshot); },
      refresh: function () {
        tracker.snapshot = capture(get);
        // 保存成功后重置：下一轮关闭不会再当成「已确认放弃」。
        tracker.discardConfirmed = false;
        return tracker.snapshot;
      },
      requestClose: function (notify) {
        if (!tracker.changed().length) return "clean";
        if (tracker.discardConfirmed) return "discard";
        tracker.discardConfirmed = true;
        if (typeof notify === "function") notify(DIRTY_MSG);
        return "warn";
      }
    };
    return tracker;
  }

  window.DESK_SETTINGS_SAVE = {
    MISSING_UI_MSG: MISSING_UI_MSG,
    DIRTY_MSG: DIRTY_MSG,
    REASONING_IDS: REASONING_IDS,
    TRACKED_IDS: TRACKED_IDS,
    readReasoning: readReasoning,
    applyReasoning: applyReasoning,
    capture: capture,
    changedIds: changedIds,
    createTracker: createTracker
  };
})();
