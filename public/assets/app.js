/* ============================================================
   批阅台 · 应用
   工作台总览 / 多作业 / AI 批改 / 图片识别 / 学生榜 / 报告
   ============================================================ */
(function () {
  "use strict";

  var DESK = window.DESK;
  var E = window.Engine;
  /* 并发规则（阈值、文案、内部安全上限）集中在 public/assets/limits.js，设置页与保存校验共用。 */
  var LIMITS = window.DESK_LIMITS || {};
  var GRADE_CONC_MAX = LIMITS.SAFETY_MAX || 2500;
  /* 首次使用提示的判定与文案在 public/assets/tips.js，设备级偏好写进 persist("tips", ...)。 */
  var TIPS = window.DESK_TIPS || {};
  /* 设置保存的判定（思考强度回填、字段缺失、未保存改动）在 public/assets/settings-save.js。 */
  var SETTINGS_SAVE = window.DESK_SETTINGS_SAVE || {};
  /* 上传批量软提示（阈值与文案）在 public/assets/upload-limits.js，不限制文件数量。 */
  var UPLOAD_LIMITS = window.DESK_UPLOAD_LIMITS || {};

  var S = {
    assignments: [],
    assignmentId: null,
    route: { name: "overview" },
    tab: "essay",
    user: null,
    local: false,
    ai: {
      configured: false, model: "", baseUrl: "", preset: "deepseek", hasKey: false, source: "none", presets: [],
      reasoning: { ocr: "low", grade: "default" },
      reasoningLevels: ["default", "low", "medium", "high"]
    },
    aiTest: "",
    aiTestAt: 0,
    aiTestInfo: "",
    roster: [],
    prompts: {},
    theme: "auto",
    job: null,
    grading: false,
    filterText: "",
    classFilter: "",
    deskClassFilter: "",
    deskTab: "list",
    metaOverrides: {},
    deleted: {},
    deletedAssignments: {},
    extraClasses: [],
    gradeConc: Number(readLS("desk.gradeConc")) || 10,
    ocrConc: Number(readLS("desk.ocrConc")) || 10,
    showElo: readLS("desk.showElo") !== "0",
    usageRange: readLS("desk.usageRange") || "day",
    chartRange: Number(readLS("desk.chartRange")) || 0,
    studentSort: readLS("desk.studentSort") || "elo",
    subSort: readLS("desk.subSort") || "",
    lastJob: null,
    recovering: false,
    recoverTotal: 0,
    recoverDone: 0,
    recoverErrors: 0,
    logs: [],
    tips: {},
    usage: { calls: 0, input: 0, output: 0, cost: 0, byModel: {} },
    upFiles: [],
    upImages: [],
    ocr: null,
    ocrRosterId: null
  };

  /* 进行中的批改令牌：取消后令牌被删除，晚到的请求结果据此丢弃（不改服务端已发出的请求）。 */
  var GRADE_TOKENS = {};

  var ICON = {
    sun: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="8" cy="8" r="3"/><path d="M8 1.2v1.5M8 13.3v1.5M1.2 8h1.5M13.3 8h1.5M3.2 3.2l1 1M11.8 11.8l1 1M12.8 3.2l-1 1M4.2 11.8l-1 1"/></svg>',
    moon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z"/></svg>',
    down: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 3v10M4 9l4 4 4-4"/></svg>',
    plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 3v10M3 8h10"/></svg>',
    close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
  };

  /* ---------- 拆分模块导出（由文件末尾 initModules() 注入；调用点保持原函数名） ---------- */
  var studentIndex, assignmentDifficulty, normalizeGradeReasoning;
  var SYNC, queueSync, loadDeskFromServer, beginOfflineBaseline, startDeskSync;
  var persist;
  var ddHTML, refreshRow;
  var overviewHTML, deskHTML, detailHTML, studentsHTML, studentHTML, usageHTML;
  var helpHTML;
  var uploadModal, renderFileList, renderThumbs, syncUploadFooter, openBatchReview, updateRosterNote, editSubMeta;
  var newAssignmentModal, renderNewTopic, confirmNewAssignment, editAssignmentModal, promptModal, settingsModal, addStudentModal;
  /* 当前这次「打开设置弹窗」的未保存改动基线；关闭弹窗时用一次就丢。 */
  var settingsTracker = null;

  /* ---------- utils ---------- */
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) { return E.esc(s); }
  function readLS(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function writeLS(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function rmLs(k) { try { localStorage.removeItem(k); } catch (e) { } }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function total(sub) { return E.totalOf(sub.scores || {}); }
  function nowTime() { var d = new Date(); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }
  function today() { return new Date().toISOString().slice(0, 10); }
  function key(name) { return "desk:" + (S.user ? S.user.username : "local") + ":" + name; }
  function pad2(n) { return ("0" + n).slice(-2); }
  function fileSafe(s) { return String(s).replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 80); }

  /* ---------- toast（右下角堆叠通知） ----------
   * toast(msg, head, opts)：
   *   opts.type    info | ok | warn | error（默认 info）
   *   opts.timeout 毫秒；默认 info/ok 3200、warn 5000、error 10000，0 表示不自动消失
   *   opts.action  { label, act }，act 为函数或动作名；点击后先关闭再执行
   * 旧调用 toast(msg, head) 完全兼容；也接受 toast(msg, opts) 省略标题。
   * 右下角最多同时保留 3 条，超出时移除最旧的一条；顺序按到达先后从上往下排列。
   * 会自动消失的通知底部带 3px 进度条：轨道贴底、填充用该类型的语义色，
   * 由 CSS animation 匀速收缩；关闭时机由同一个 animation 的 animationend 触发，
   * 进度与倒计时同源，悬停 / 聚焦时一起暂停，不会出现“进度走完通知还在”。
   */
  var TOAST_MAX = 3;
  var TOAST_TIMEOUT = { info: 3200, ok: 3200, warn: 5000, error: 10000 };

  function toastHost() {
    var host = $("#toasts");
    if (!host) {
      host = document.createElement("div");
      host.id = "toasts";
      host.className = "toasts";
      host.setAttribute("aria-live", "polite");
      host.setAttribute("aria-atomic", "false");
      document.body.appendChild(host);
    }
    return host;
  }

  function toast(msg, head, opts) {
    if (head && typeof head === "object") { opts = head; head = ""; }
    opts = opts || {};
    var type = String(opts.type || "info").toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(TOAST_TIMEOUT, type)) type = "info";
    // 显式 opts.timeout（0 = 不自动消失）优先，否则用类型默认值；该值也是进度条动画时长。
    var rawDelay = opts.timeout == null ? TOAST_TIMEOUT[type] : Number(opts.timeout);
    var delay = isFinite(rawDelay) && rawDelay > 0 ? Math.max(1, Math.round(rawDelay)) : 0;
    var host = toastHost();
    var items = toast._items || (toast._items = []);
    while (items.length >= TOAST_MAX) items[0].dismiss(true);

    var el = document.createElement("div");
    el.className = "toast-item toast-item--" + type;
    el.setAttribute("role", type === "error" ? "alert" : "status");

    var dot = document.createElement("i");
    dot.className = "toast-item__dot";
    dot.setAttribute("aria-hidden", "true");
    el.appendChild(dot);

    var body = document.createElement("div");
    body.className = "toast-item__body";
    if (head) {
      var h = document.createElement("b");
      h.className = "toast-item__head";
      h.textContent = String(head);
      body.appendChild(h);
    }
    var text = document.createElement("span");
    text.className = "toast-item__msg";
    text.textContent = msg == null ? "" : String(msg);
    body.appendChild(text);
    el.appendChild(body);

    if (opts.action && opts.action.label) {
      var actionBtn = document.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "toast-item__act";
      actionBtn.textContent = String(opts.action.label);
      actionBtn.addEventListener("click", function () {
        var fn = opts.action.act;
        dismiss();
        try {
          if (typeof fn === "function") fn();
          else if (typeof fn === "string" && typeof act === "function") act(fn);
        } catch (e) { }
      });
      el.appendChild(actionBtn);
    }

    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-item__x";
    closeBtn.setAttribute("aria-label", "关闭通知");
    closeBtn.setAttribute("title", "关闭通知");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", function () { dismiss(); });
    el.appendChild(closeBtn);

    // 进度条：只有会自动消失的通知才有。轨道贴底撑满，填充按类型着色；
    // 动画时长 = delay，animationend 就是关闭时机，因此不存在两套计时器互相漂移。
    var bar = null, barFill = null;
    if (delay) {
      bar = document.createElement("i");
      bar.className = "toast-item__bar";
      bar.setAttribute("aria-hidden", "true");
      barFill = document.createElement("i");
      barFill.className = "toast-item__bar-fill";
      barFill.style.animationDuration = delay + "ms";
      bar.appendChild(barFill);
      el.appendChild(bar);
    }

    var done = false;
    var api = { el: el, dismiss: dismiss };

    function setPaused(paused) {
      if (!barFill || done) return;
      barFill.style.animationPlayState = paused ? "paused" : "running";
    }
    function hold() { setPaused(true); }
    function resume() { setPaused(false); }
    function onBarEnd(e) { if (e.target === barFill) dismiss(); }
    function dismiss(immediate) {
      if (done) return;
      done = true;
      if (barFill) {
        // 手动关闭：立刻停在当前进度，跟随卡片一起滑出，不再继续走完。
        barFill.style.animationPlayState = "paused";
        barFill.removeEventListener("animationend", onBarEnd);
      }
      var idx = items.indexOf(api);
      if (idx >= 0) items.splice(idx, 1);
      el.removeEventListener("mouseenter", hold);
      el.removeEventListener("mouseleave", resume);
      el.removeEventListener("focusin", hold);
      el.removeEventListener("focusout", resume);
      if (immediate) {
        if (el.parentNode) el.parentNode.removeChild(el);
        return;
      }
      el.classList.remove("is-in");
      el.classList.add("is-out");
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
    }

    el.addEventListener("mouseenter", hold);
    el.addEventListener("mouseleave", resume);
    el.addEventListener("focusin", hold);
    el.addEventListener("focusout", resume);
    if (barFill) barFill.addEventListener("animationend", onBarEnd);
    host.appendChild(el);
    items.push(api);
    requestAnimationFrame(function () { if (!done) el.classList.add("is-in"); });
    return api;
  }

  /* ---------- AI 可用性（未配置 / 上次连接测试失败 → 一律引导去设置） ---------- */
  /**
   * 连接测试结论存成 { state, at, info } JSON；兼容早期的纯 "ok" / "fail"。
   * at 是本机时间戳，用于设置弹窗里显示“最近一次结果与时间”。
   */
  function loadAITest() {
    S.aiTest = "";
    S.aiTestAt = 0;
    S.aiTestInfo = "";
    var raw = readLS(key("ai-test")) || "";
    if (!raw) return;
    if (raw.charAt(0) === "{") {
      try {
        var o = JSON.parse(raw) || {};
        if (o.state === "ok" || o.state === "fail") S.aiTest = o.state;
        S.aiTestAt = Number(o.at) || 0;
        S.aiTestInfo = String(o.info || "").slice(0, 120);
      } catch (e) { }
      return;
    }
    if (raw === "ok" || raw === "fail") S.aiTest = raw;
  }
  function aiReady() { return !!(S.ai && S.ai.configured) && S.aiTest !== "fail"; }
  function setAITest(state, info) {
    S.aiTest = state || "";
    if (S.aiTest) {
      S.aiTestAt = Date.now();
      S.aiTestInfo = aiTestInfoText(S.aiTest, info);
      writeLS(key("ai-test"), JSON.stringify({ state: S.aiTest, at: S.aiTestAt, info: S.aiTestInfo }));
    } else {
      S.aiTestAt = 0;
      S.aiTestInfo = "";
      rmLs(key("ai-test"));
    }
    paintAISettings();
    renderTopbar();
    if (S.route && $("#view").childNodes.length) render();
  }
  /**
   * 「去设置」入口：打开设置并把 AI 模型区块滚到视野中间。
   * 设置弹窗左侧是分区导航，AI 模型是其中一个锚定区块；
   * 这里直接打开并定位、高亮该区块，等价于“直接打开 AI 模型页”。
   */
  function openAISettings() {
    settingsModal("ai");
    setTimeout(function () {
      var base = $("#ai-base");
      var box = base && base.closest ? base.closest(".field") : null;
      if (!box) return;
      box.classList.add("field--ai-focus");
      try { box.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) { }
      setTimeout(function () { box.classList.remove("field--ai-focus"); }, 2400);
    }, 90);
  }

  /* 「前往设置」：打开设置并定位到「批改行为」，供首次并行批改提示使用。 */
  function openBehaviorSettings() {
    settingsModal("behavior");
    setTimeout(function () {
      var sec = $("#set-sec-behavior");
      if (!sec) return;
      try { sec.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) { }
      sec.classList.add("field--ai-focus");
      setTimeout(function () { sec.classList.remove("field--ai-focus"); }, 2400);
    }, 120);
  }

  /* ---------- 首次使用提示（设备级偏好，不进服务器同步） ---------- */
  function loadTips() {
    var raw = readLS(key("tips.v1"));
    if (!raw) { S.tips = {}; return; }
    try {
      var parsed = JSON.parse(raw);
      S.tips = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (e) { S.tips = {}; }
  }
  function tipShouldShow(kind) {
    if (!TIPS.shouldShow) return false;
    try { return TIPS.shouldShow(kind, S.tips); } catch (e) { return false; }
  }
  function markTipSeen(kind) {
    if (!TIPS.markSeen) return;
    S.tips = TIPS.markSeen(kind, S.tips);
    try { persist("tips", S.tips); } catch (e) { logEvent("tips.persist", { error: e.message }); }
  }
  /* 第一次真正产生提交（自动加入、确认加入、文本导入都走 createSubmission）后提示一次。 */
  function maybeFirstImportTip() {
    if (!tipShouldShow("firstImport")) return;
    markTipSeen("firstImport");
    toast(TIPS.TEXT.firstImport, "提示", { type: "info", timeout: TIPS.TIP_TIMEOUT });
  }
  /* 第一次发起并行批改后提示一次；不必等全部完成。 */
  function maybeFirstGradeTip() {
    if (!tipShouldShow("firstGrade")) return;
    markTipSeen("firstGrade");
    toast(TIPS.TEXT.firstGrade, "提示", {
      type: "info",
      timeout: TIPS.TIP_TIMEOUT,
      action: { label: "前往设置", act: openBehaviorSettings }
    });
  }
  function aiGate() {
    if (aiReady()) return true;
    toast("没有可用的模型，请配置模型后重试", "模型不可用", {
      type: "error",
      action: { label: "去设置", act: openAISettings }
    });
    return false;
  }
  /** 按钮文案跟随模型可用性；不改 data-act，点击仍走原动作，由 aiGate() 统一引导去设置。 */
  function syncAIGateLabels() {
    var ready = aiReady();
    $$('[data-act="grade-all"],[data-act="grade-one"],[data-act="regrade"]').forEach(function (btn) {
      syncGateLabel(btn, ready);
    });
    var go = $("#up-go");
    if (go) {
      var modeEl = $("#up-mode .on");
      var mode = modeEl ? modeEl.dataset.mode : "";
      if (!ready && mode === "image") {
        syncGateLabel(go, false);
        // 没模型时这个按钮是「去设置」入口，不能因为还没选图片就禁用。
        go.disabled = false;
      }
      else if (go.getAttribute("data-ai-gate")) {
        delete go.dataset.aiGate;
        go.removeAttribute("data-ai-label");
        go.classList.remove("btn--ai-gate");
        go.removeAttribute("title");
        syncUploadFooter();
      }
    }
  }
  function syncGateLabel(btn, ready) {
    if (!ready) {
      if (!btn.getAttribute("data-ai-gate")) {
        btn.setAttribute("data-ai-gate", "1");
        btn.setAttribute("data-ai-label", btn.textContent);
        btn.setAttribute("title", "先配置 AI 模型并测试连接");
        btn.classList.add("btn--ai-gate");
      }
      if (btn.textContent !== "去设置") btn.textContent = "去设置";
    } else if (btn.getAttribute("data-ai-gate")) {
      var label = btn.getAttribute("data-ai-label");
      if (label) btn.textContent = label;
      btn.removeAttribute("data-ai-gate");
      btn.removeAttribute("data-ai-label");
      btn.classList.remove("btn--ai-gate");
      btn.removeAttribute("title");
    }
  }

  /* ---------- 批改等待：已用时间 / 预计剩余（历史批改耗时中位数） ---------- */
  function fmtWait(ms) {
    var s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    return Math.floor(s / 60) + ":" + pad2(s % 60);
  }
  function fmtRemain(ms) {
    if (ms <= 0) return "可能还需一会儿";
    var s = Math.max(1, Math.round(ms / 1000));
    return s < 60 ? "约 " + s + " 秒" : "约 " + Math.ceil(s / 60) + " 分钟";
  }
  /* 本次批改实际使用的思考强度档位（账号配置 reasoning.grade，服务端已按白名单归一）。
     与 gradeMs 一起写入提交，详情页的「预计剩余」据此优先匹配同档历史。 */
  function gradeReasoningNow() {
    return normalizeGradeReasoning(S.ai && S.ai.reasoning && S.ai.reasoning.grade);
  }
  function paintGradeWaits() {
    var nodes = $$("[data-grade-wait]");
    if (!nodes.length) return;
    var now = Date.now();
    nodes.forEach(function (node) {
      var since = Number(node.getAttribute("data-since")) || 0;
      if (!since) return;
      var elapsed = Math.max(0, now - since);
      var el = node.querySelector("[data-grade-elapsed]");
      if (el) { var t = fmtWait(elapsed); if (el.textContent !== t) el.textContent = t; }
      var est = Number(node.getAttribute("data-est")) || 0;
      if (!est) return;
      var r = node.querySelector("[data-grade-remain]");
      if (r) { var txt = fmtRemain(est - elapsed); if (r.textContent !== txt) r.textContent = txt; }
      var fill = node.querySelector("[data-grade-fill]");
      if (fill) fill.style.width = Math.max(2, Math.min(96, elapsed / est * 100)).toFixed(1) + "%";
    });
  }

  /* 服务商不支持 response_format 时，服务端会把这名账号的 JSON 模式永久关掉，并在本次请求里
     以纯文本模式重试成功（响应带 jsonModeDisabled: true）。这里只提示一次，避免并行批改时
     每个响应都弹一遍。设置页目前没有 JSON 模式开关，所以文案不指向具体控件。 */
  var jsonModeNoticeShown = false;
  function noteJsonModeDisabled() {
    if (jsonModeNoticeShown) return;
    jsonModeNoticeShown = true;
    toast("该服务商不支持 JSON 模式，已自动关闭；已记住该设置，后续不再尝试",
      "已降级为纯文本 JSON", { type: "warn", timeout: 12000 });
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = opts.headers || {};
    if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    var started = Date.now();
    return fetch(path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body,
      credentials: "same-origin"
    }).then(function (r) {
      if (r.status === 401) {
        location.replace("/login?next=" + encodeURIComponent(location.pathname + location.search + location.hash));
        return null;
      }
      return r.json().catch(function () { return {}; }).then(function (body) {
        body = body || {};
        body.__status = r.status;
        body.__ms = Date.now() - started;
        // 限流响应带 Retry-After 时透出给同步层做退避（不影响其它调用方）。
        var ra = Number(r.headers.get("Retry-After"));
        if (ra > 0) body.__retryAfter = ra;
        if (body.jsonModeDisabled) noteJsonModeDisabled();
        if (r.status >= 400) logEvent("api.error", { path: path, status: r.status, ms: body.__ms, message: body.message || "" });
        return body;
      });
    }).catch(function (e) {
      logEvent("api.network", { path: path, ms: Date.now() - started, message: e && e.message || "network" });
      return null;
    });
  }

  /* ---------- 用量与估算花费 ---------- */
  var PRICING = {
    "deepseek-v4.1-flash": { in: 0.28, out: 0.42 },
    "deepseek-chat": { in: 0.28, out: 0.42 },
    "deepseek-reasoner": { in: 0.28, out: 0.42 }
  };
  function isOffPeak(d) {
    var t = d.getHours() * 60 + d.getMinutes();
    return t >= 30 && t <= 510; // 北京时间 00:30–08:30
  }
  function estimateCost(input, output, model, at) {
    var p = PRICING[model] || { in: 0.28, out: 0.42 };
    var usd = ((input || 0) * p.in + (output || 0) * p.out) / 1e6;
    if (isOffPeak(at || new Date())) usd *= 0.5;
    return usd;
  }
  function loadUsage() {
    var u;
    try { u = JSON.parse(readLS(key("usage.v1")) || "{}"); } catch (e) { u = {}; }
    if (!u || typeof u !== "object") u = {};
    if (!Array.isArray(u.events)) u.events = [];
    return u;
  }
  // 本地缓存写入与同步排队统一走 persist()（实现在 sync.js，按类型登记缓存键/同步字段）。
  function saveUsage() { persist("usage", S.usage); }
  function loadLastJob() {
    try { return JSON.parse(readLS(key("job.v1")) || "null"); } catch (e) { return null; }
  }
  function saveLastJob() {
    persist("job", S.lastJob); // 无任务时 persist 会删掉缓存键
  }
  function loadLogs() {
    try { return JSON.parse(readLS(key("logs.v1")) || "[]") || []; } catch (e) { return []; }
  }
  function logEvent(event, data) {
    var row = Object.assign({ t: new Date().toISOString(), event: event }, data || {});
    if (!Array.isArray(S.logs)) S.logs = [];
    S.logs.push(row);
    if (S.logs.length > 300) S.logs.splice(0, S.logs.length - 300);
    persist("logs", S.logs, { sync: false }); // 诊断日志只落本地缓存，不参与同步
    try { console.log("[desk]", event, data || {}); } catch (e) { }
  }
  function recordUsage(op, usage, model, sub) {
    if (!usage) return;
    var input = Number(usage.prompt_tokens || 0);
    var output = Number(usage.completion_tokens || 0);
    var at = new Date();
    var cost = estimateCost(input, output, model, at);
    if (!S.usage || typeof S.usage !== "object") S.usage = { calls: 0, input: 0, output: 0, cost: 0, byModel: {} };
    var u = S.usage;
    u.calls = (u.calls || 0) + 1;
    u.input = (u.input || 0) + input;
    u.output = (u.output || 0) + output;
    u.cost = (u.cost || 0) + cost;
    if (!u.events) u.events = [];
    u.events.push({ at: at.toISOString(), input: input, output: output, cost: cost, model: model || "unknown", op: op });
    if (u.events.length > 2000) u.events.splice(0, u.events.length - 2000);
    if (!u.byModel) u.byModel = {};
    var keyName = model || "unknown";
    if (!u.byModel[keyName]) u.byModel[keyName] = { calls: 0, input: 0, output: 0, cost: 0 };
    u.byModel[keyName].calls++;
    u.byModel[keyName].input += input;
    u.byModel[keyName].output += output;
    u.byModel[keyName].cost += cost;
    saveUsage();
    if (sub) {
      sub.usage = { op: op, input: input, output: output, cost: cost, model: keyName, at: at.toISOString() };
      if (sub.custom) saveCustom(); else saveStates();
    }
  }

  /* ---------- data helpers ---------- */
  function formatRequirement(text) {
    var t = String(text || "").replace(/\r\n?/g, "\n").trim();
    t = t.replace(/([^\n])\s*(?=\d{1,2}[.、)]\s+)/g, "$1\n");
    t = t.replace(/\n{2,}/g, "\n");
    return t;
  }

  function normalizePoints(points) {
    return (Array.isArray(points) ? points : []).map(function (p) {
      if (p && typeof p === "object") return { t: String(p.t || "").trim(), hint: String(p.hint || "").trim() };
      return { t: String(p || "").trim(), hint: "" };
    }).filter(function (p) { return p.t; });
  }
  function findAssignment(id) { return S.assignments.filter(function (a) { return a.id === id; })[0]; }
  function assignmentMeta(a) {
    var meta = {};
    Object.keys(a).forEach(function (k) { if (k !== "submissions" && k !== "difficulty") meta[k] = a[k]; });
    return meta;
  }
  function currentAssignment() {
    var a = findAssignment(S.assignmentId) || S.assignments[0];
    if (a) a.difficulty = assignmentDifficulty(a);
    return a;
  }
  function findSubGlobal(sid) {
    for (var i = 0; i < S.assignments.length; i++) {
      var a = S.assignments[i];
      for (var j = 0; j < a.submissions.length; j++) if (a.submissions[j].id === sid) return { a: a, sub: a.submissions[j] };
    }
    return null;
  }
  function plainParas(sub) {
    return sub.essay.paras.map(function (segs) {
      return segs.map(function (s) { return typeof s === "string" ? s : s.t; }).join("");
    }).filter(function (s) { return s.trim().length; });
  }
  function wordsOf(sub) { return E.countWords(plainParas(sub).join(" ")); }
  function nextNo(a) {
    var max = 0;
    a.submissions.forEach(function (s) {
      var n = parseInt(String(s.no).replace(/\D/g, ""), 10);
      if (n > max) max = n;
    });
    return ("00" + (max + 1)).slice(-3);
  }
  function skey(o) { return String(o.name || "").trim() + "|" + String(o.cls || o.class || "未分班"); }

  function refreshClasses() {
    S.assignments.forEach(function (a) {
      a.cls = normalizeClass(a.cls);
      a.submissions.forEach(function (s) {
        if (s.anon) { if (!s.cls) s.cls = a.cls; return; }
        var c = classOf(s, a);
        if (c) s.cls = c;
      });
    });
  }
  function promptFor(a) { return (a && S.prompts[a.id]) || DESK.standardPrompt; }

  function rosterMatch(name, no, cls) {
    return window.DESK_MOD.batchPlan.rosterMatch(S.roster, name, no, cls);
  }
  /* 空字符串与手填的「混合」都表示不指定班级，统一折算成空字符串再读。 */
  function normalizeClass(value) {
    return window.DESK_MOD.batchPlan.normalizeClass(value);
  }

  function classesList() {
    var out = [];
    (S.extraClasses || []).forEach(function (c) { if (c && out.indexOf(c) < 0) out.push(c); });
    S.roster.forEach(function (s) { if (s.class && out.indexOf(s.class) < 0) out.push(s.class); });
    S.assignments.forEach(function (a) {
      var c = normalizeClass(a.cls);
      if (c && out.indexOf(c) < 0) out.push(c);
    });
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        var c = normalizeClass(s.cls);
        if (c && out.indexOf(c) < 0) out.push(c);
      });
    });
    return out;
  }
  function loadExtraClasses() {
    try { S.extraClasses = JSON.parse(readLS(key("classes.v1")) || "[]") || []; } catch (e) { S.extraClasses = []; }
  }
  function addExtraClass(name) {
    name = String(name || "").trim();
    if (!name || (S.extraClasses || []).indexOf(name) >= 0) return;
    S.extraClasses = S.extraClasses || [];
    S.extraClasses.push(name);
    persist("classes", S.extraClasses);
  }
  /* opts.mixed   班级可以为空：空值表示「混合班级（不指定）」。
     opts.empty   空值占位文案（默认「选择班级」）。 */
  function classDDItems(selected, opts) {
    opts = opts || {};
    selected = normalizeClass(selected);
    var list = classesList().slice();
    if (selected && list.indexOf(selected) < 0) list.push(selected);
    var emptyLabel = opts.mixed ? "混合班级（不指定）" : (opts.empty || "选择班级");
    var items = [{ v: "", label: emptyLabel }].concat(list.map(function (c) { return { v: c, label: c }; }));
    items.push({ v: "__new__", label: "＋ 新建班级" });
    return items;
  }
  /* label 用于空值：不同场景的空值占位不同（选择班级 / 未分班 / 混合班级（不指定））。 */
  function setClassValue(inputId, ddId, value, label) {
    var hidden = $("#" + inputId);
    if (hidden) hidden.value = value || "";
    var dd = $('.dd[data-dd="' + ddId + '"]');
    if (!dd) return;
    var txt = dd.querySelector(".dd-btn span");
    if (txt) txt.textContent = value || label || "选择班级";
  }

  function classOf(sub, a) {
    var r = rosterMatch(sub.name, sub.no);
    /* 空字符串表示没有班级（题目为「混合班级」且名单里也没有）：只在全年级口径里比较。 */
    return (r && r.class) || normalizeClass(sub.cls) || normalizeClass(a && a.cls) || "";
  }

  /* ---------- theme ---------- */
  var darkQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function effectiveTheme() {
    if (S.theme === "auto") return darkQuery && darkQuery.matches ? "dark" : "light";
    return S.theme;
  }
  function applyTheme() {
    var t = effectiveTheme();
    document.documentElement.setAttribute("data-theme", t);
    var btn = $("#btn-theme");
    if (btn) btn.innerHTML = t === "dark" ? ICON.sun : ICON.moon;
    var meta = $('meta[name="theme-color"]');
    if (!meta) { meta = document.createElement("meta"); meta.name = "theme-color"; document.head.appendChild(meta); }
    meta.content = t === "dark" ? "#0d0f12" : "#f4f4f1";
  }
  if (darkQuery && darkQuery.addEventListener) {
    darkQuery.addEventListener("change", function () { if (S.theme === "auto") applyTheme(); });
  }

  /* ---------- storage ---------- */
  function saveCustom() {
    var out = [];
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (!s.custom) return;
        var rec = clone(s);
        // 以下划线开头的是本页临时状态（批改令牌 / 计时 / 取消前状态），不落盘。
        Object.keys(rec).forEach(function (k) { if (k.charAt(0) === "_") delete rec[k]; });
        out.push({ assignmentId: a.id, sub: rec });
      });
    });
    if (!persist("custom", out).ok) {
      toast(
        S.user && !S.local ? "本地缓存空间不足，正在同步到服务器" : "本地存储不足：扫描件或作文未能保存",
        "存储空间",
        { type: S.user && !S.local ? "warn" : "error" }
      );
    }
  }
  function loadCustom() {
    var raw = readLS(key("subs.v2")) || readLS(key("subs.v1"));
    if (!raw) return;
    try {
      JSON.parse(raw).forEach(function (rec) {
        var a = findAssignment(rec.assignmentId);
        if (a && rec.sub) {
          rec.sub.custom = true;
          if (rec.sub.status === "grading" || rec.sub.status === "queued") {
            rec.sub.status = "error";
            rec.sub.error = "批改中断（页面刷新/关闭），请重试";
          }
          a.submissions.push(rec.sub);
        }
      });
    } catch (e) { }
  }
  function saveAssignments() {
    var list = S.assignments.filter(function (a) { return a.custom; }).map(function (a) {
      return assignmentMeta(a);
    });
    persist("assignments", list);
  }
  function loadAssignments() {
    var raw = readLS(key("assignments.v2")) || readLS(key("assignments.v1"));
    if (!raw) return;
    try {
      JSON.parse(raw).forEach(function (m) {
        if (!findAssignment(m.id)) { m.submissions = []; m.points = normalizePoints(m.points); S.assignments.push(m); }
      });
    } catch (e) { }
  }
  function loadMetaOverrides() {
    try { S.metaOverrides = JSON.parse(readLS(key("meta.v1")) || "{}") || {}; } catch (e) { S.metaOverrides = {}; }
    S.assignments.forEach(function (a) {
      var o = S.metaOverrides[a.id];
      if (!o) return;
      ["title", "cls", "term", "type", "due", "requirement"].forEach(function (f) { if (o[f] !== undefined) a[f] = o[f]; });
      if (o.points) a.points = normalizePoints(o.points);
    });
  }
  function loadDeleted() {
    try { S.deleted = JSON.parse(readLS(key("deleted.v1")) || "{}") || {}; } catch (e) { S.deleted = {}; }
    try { S.deletedAssignments = JSON.parse(readLS(key("deleted-assignments.v1")) || "{}") || {}; } catch (e) { S.deletedAssignments = {}; }
    if (Object.keys(S.deletedAssignments).length) {
      S.assignments = S.assignments.filter(function (a) { return !S.deletedAssignments[a.id]; });
    }
    S.assignments.forEach(function (a) {
      a.submissions = a.submissions.filter(function (s) { return !S.deleted[s.id]; });
    });
  }
  function normalizeAnonNames() {
    S.assignments.forEach(function (a) {
      var n = 0;
      a.submissions.forEach(function (s) {
        if (!s.anon) return;
        n++;
        s.name = "未命名#" + n;
      });
    });
  }
  function markDeleted(id) {
    S.deleted[id] = 1;
    persist("deleted", S.deleted);
  }
  function saveMetaOverride(a) {
    S.metaOverrides[a.id] = {
      title: a.title, cls: a.cls, term: a.term, type: a.type, due: a.due,
      requirement: a.requirement, points: a.points
    };
    persist("meta", S.metaOverrides);
  }
  function savePrompts() { persist("prompts", S.prompts); }
  function loadPrompts() {
    var raw = readLS(key("prompts.v1"));
    if (!raw) return;
    try { S.prompts = JSON.parse(raw) || {}; } catch (e) { S.prompts = {}; }
  }

  var STATE_FIELDS = ["status", "scores", "summary", "lever", "evidence", "task", "essay",
    "issues", "strengths", "upgrades", "chunks", "rewrite", "fixes", "merge",
    "gradedBy", "gradedAt", "comment", "cls", "no", "error", "anon", "needsReview", "scan", "handwriting", "usage", "jobId",
    "adjust", "gradeMs", "gradeReasoning"];
  function saveStates() {
    var map = {};
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.custom) return;
        if (s.status === "pending" && !s.scores && !s.comment) return;
        var rec = {};
        STATE_FIELDS.forEach(function (f) { if (s[f] !== undefined) rec[f] = s[f]; });
        map[s.id] = rec;
      });
    });
    persist("states", map);
  }
  function loadStates() {
    var raw = readLS(key("states.v1"));
    if (!raw) return;
    try {
      var map = JSON.parse(raw) || {};
      S.assignments.forEach(function (a) {
        a.submissions.forEach(function (s) {
          if (!s.custom && map[s.id]) {
            Object.assign(s, map[s.id]);
            if (s.status === "grading" || s.status === "queued") {
              s.status = "error";
              s.error = "批改中断（页面刷新/关闭），请重试";
            }
          }
        });
      });
    } catch (e) { }
  }

  /* ---------- routing ---------- */
  function parseHash() {
    var h = location.hash.replace(/^#/, "");
    if (!h || h === "/") return { name: "overview" };
    var m;
    if ((m = h.match(/^\/a\/([\w-]+)/))) return { name: "desk", aid: m[1] };
    if ((m = h.match(/^\/s\/([\w-]+)/))) return { name: "detail", sid: m[1] };
    if ((m = h.match(/^\/student\/([^/]+)/))) return { name: "student", key: decodeURIComponent(m[1]) };
    if (/^\/students/.test(h)) return { name: "students" };
    if (/^\/usage/.test(h)) return { name: "usage" };
    if (/^\/report/.test(h)) return { name: "report" };
    if ((m = h.match(/^\/help(?:\/([\w-]+))?(?:#(.+))?$/))) {
      return { name: "help", slug: m[1] || "", anchor: m[2] ? decodeURIComponent(m[2]) : "" };
    }
    return { name: "overview" };
  }
  function resolveRoute() {
    var r = parseHash();
    if (r.name === "detail") {
      var found = findSubGlobal(r.sid);
      if (!found) { location.hash = "#/"; return false; }
      S.assignmentId = found.a.id;
    } else if (r.aid) {
      if (!findAssignment(r.aid)) { location.hash = "#/"; return false; }
      S.assignmentId = r.aid;
      writeLS("desk.assign", r.aid);
    } else if (!S.assignmentId || !findAssignment(S.assignmentId)) {
      S.assignmentId = S.assignments[0] ? S.assignments[0].id : null;
    }
    S.route = r;
    return true;
  }
  var lastPageHash = "#/";
  function navigate() {
    if (!resolveRoute()) return;
    if (S.route.name !== "help") lastPageHash = location.hash || "#/";
    S.tab = "essay";
    render();
    var view = $("#view");
    if (view) {
      view.classList.remove("view-in");
      void view.offsetWidth;
      view.classList.add("view-in");
    }
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", navigate);
  /* 路由自己控制滚动位置（回到页首 / 跳到帮助章节），关掉浏览器的自动恢复。 */
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  window.addEventListener("beforeunload", function () {
    try {
      // 刷新 / 关闭页面不再把「批改中」标成中断：服务端会继续跑完并保留结果，
      // 重新打开后由 resumeJobs() 按 jobId 自动续接。这里只把当前状态落盘并同步，
      // 避免把已完成的部分丢掉（批改中的状态与 jobId 也要同步，续接才有据可查）。
      saveCustom();
      saveStates();
    } catch (e) { }
  });

  /* ---------- topbar ---------- */
  function renderTopbar() {
    var active = S.route.name === "students" || S.route.name === "student" ? "students"
      : S.route.name === "usage" ? "usage" : S.route.name === "report" ? "report"
        : S.route.name === "help" ? "help" : "desk";
    $$(".topnav a").forEach(function (a) { a.classList.toggle("on", a.getAttribute("data-nav") === active); });

    var chip = $("#model-label");
    if (chip) chip.textContent = S.ai && S.ai.configured ? (S.ai.model || "模型") : "未配置模型";
    var mc = $("#model-chip");
    if (mc) {
      mc.title = S.ai.configured ? "模型设置 · " + (S.ai.model || "") : "尚未配置模型，点击打开设置";
      var dot = mc.querySelector("i");
      if (dot) dot.style.background = S.ai.configured ? "var(--ok)" : "var(--warn)";
    }
    var ub = $("#user-btn");
    if (ub) {
      var name = S.user ? (S.user.name || S.user.username) : "本地";
      ub.textContent = name.slice(0, 1);
      ub.title = S.user ? name + " · 已登录" : "本地预览（未连接服务端）";
    }
  }

  /* ---------- 自定义下拉浮层 ----------
   * 菜单打开时从 .dd 里移到 body 级 #dd-layer，按按钮的 getBoundingClientRect() 以 fixed 定位。
   * 这样既不会被 .mbody / .table-wrap 的 overflow 裁切，也不会被弹窗或表格里的兄弟元素遮挡。
   * 滚动、窗口尺寸变化、Esc、点击外部、选中条目、关闭弹窗与重新渲染时一律收起。 */
  var DD_GAP = 5, DD_PAD = 12, DD_MAX_W = 320;
  var ddActive = null;

  function ensureDDLayer() {
    var layer = document.getElementById("dd-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "dd-layer";
      layer.addEventListener("keydown", ddLayerKeydown);
      document.body.appendChild(layer);
    }
    return layer;
  }

  function ddOptions(menu) {
    return menu ? Array.prototype.slice.call(menu.querySelectorAll('button[data-act="dd-pick"]')) : [];
  }

  function ddFocusOption(opt) {
    if (!opt) return;
    try { opt.focus({ preventScroll: true }); } catch (e) { try { opt.focus(); } catch (err) { } }
    if (opt.scrollIntoView) opt.scrollIntoView({ block: "nearest" });
  }

  function ddReset(menu) {
    menu.hidden = true;
    menu.classList.remove("dd-menu--float");
    menu.style.left = "";
    menu.style.top = "";
    menu.style.width = "";
    menu.style.minWidth = "";
    menu.style.maxWidth = "";
    var home = menu.__ddHome;
    menu.__ddHome = null;
    if (home && home.isConnected) home.appendChild(menu);
    else if (menu.parentNode) menu.parentNode.removeChild(menu);
  }

  function ddOpen(btn) {
    if (!btn || btn.disabled) return;
    closeAllDD();
    var wrap = btn.closest(".dd");
    var menu = wrap ? $(".dd-menu", wrap) : null;
    if (!menu) return;
    menu.__ddHome = menu.parentNode;
    menu.hidden = false;
    menu.classList.add("dd-menu--float");
    menu.style.left = "0px";
    menu.style.top = "0px";
    menu.style.width = "";
    menu.style.minWidth = "0px";
    menu.style.maxWidth = "";
    ensureDDLayer().appendChild(menu);

    var r = btn.getBoundingClientRect();
    var vw = document.documentElement.clientWidth || window.innerWidth || 0;
    var vh = document.documentElement.clientHeight || window.innerHeight || 0;
    var maxW = Math.min(DD_MAX_W, Math.max(0, vw - DD_PAD * 2));
    menu.style.minWidth = Math.min(Math.round(r.width), maxW) + "px";
    menu.style.maxWidth = maxW + "px";
    var mw = Math.min(menu.offsetWidth, maxW);
    var mh = menu.offsetHeight;
    var left = Math.min(Math.max(DD_PAD, Math.round(r.left)), Math.max(DD_PAD, vw - DD_PAD - mw));
    var top = Math.round(r.bottom) + DD_GAP;
    if (top + mh > vh - DD_PAD) {
      var above = Math.round(r.top) - DD_GAP - mh;
      top = above >= DD_PAD ? above : Math.max(DD_PAD, vh - DD_PAD - mh);
    }
    menu.style.left = left + "px";
    menu.style.top = top + "px";
    menu.style.width = Math.round(mw) + "px";

    wrap.classList.add("open");
    btn.setAttribute("aria-expanded", "true");
    ddActive = { menu: menu, btn: btn };
  }

  function closeAllDD(focusBack) {
    var btn = ddActive ? ddActive.btn : null;
    ddActive = null;
    var layer = document.getElementById("dd-layer");
    if (layer) Array.prototype.forEach.call(layer.querySelectorAll(".dd-menu--float"), ddReset);
    $$(".dd-menu").forEach(function (m) { if (!m.classList.contains("dd-menu--float")) m.hidden = true; });
    $$(".dd").forEach(function (d) { d.classList.remove("open"); });
    $$('.dd-btn[aria-expanded="true"]').forEach(function (b) { b.setAttribute("aria-expanded", "false"); });
    if (focusBack && btn && btn.isConnected) {
      try { btn.focus({ preventScroll: true }); } catch (e) { try { btn.focus(); } catch (err) { } }
    }
  }

  /* 菜单里的键盘操作：↑↓ 移动高亮、Enter/Space 选中、Esc 关闭并把焦点还给按钮。 */
  function ddLayerKeydown(e) {
    var menu = e.target && e.target.closest ? e.target.closest(".dd-menu") : null;
    if (!menu || !menu.classList.contains("dd-menu--float")) return;
    var opts = ddOptions(menu);
    var idx = opts.indexOf(document.activeElement);
    var key = e.key;
    if (key === "Escape" || key === "Esc") {
      e.preventDefault(); e.stopPropagation();
      closeAllDD(true);
      return;
    }
    if (key === "Tab") {
      e.preventDefault(); e.stopPropagation();
      closeAllDD(true);
      return;
    }
    if (key === "ArrowDown" || key === "Down") {
      e.preventDefault(); e.stopPropagation();
      ddFocusOption(opts[idx < 0 ? 0 : (idx + 1) % opts.length]);
      return;
    }
    if (key === "ArrowUp" || key === "Up") {
      e.preventDefault(); e.stopPropagation();
      ddFocusOption(opts[idx < 0 ? opts.length - 1 : (idx - 1 + opts.length) % opts.length]);
      return;
    }
    if (key === "Home") { e.preventDefault(); e.stopPropagation(); ddFocusOption(opts[0]); return; }
    if (key === "End") { e.preventDefault(); e.stopPropagation(); ddFocusOption(opts[opts.length - 1]); return; }
    if (key === "Enter" || key === " " || key === "Spacebar") {
      e.preventDefault(); e.stopPropagation();
      var pick = e.target.closest ? e.target.closest('button[data-act="dd-pick"]') : null;
      if (!pick) pick = opts[idx];
      if (!pick) return;
      var btn = ddActive ? ddActive.btn : null;
      pick.click();
      if (btn && btn.isConnected) setTimeout(function () {
        if (!btn.isConnected) return;
        try { btn.focus({ preventScroll: true }); } catch (err) { try { btn.focus(); } catch (err2) { } }
      }, 0);
    }
  }

  /* ---------- render ---------- */
  function render() {
    closeAllDD();
    refreshClasses();
    var view = $("#view");
    if (S.route.name === "detail") {
      var found = findSubGlobal(S.route.sid);
      if (!found) { location.hash = "#/"; return; }
      found.a.difficulty = assignmentDifficulty(found.a);
      E.setAssignment(found.a);
      view.className = "view view--detail";
      view.innerHTML = detailHTML(found.a, found.sub);
    } else if (S.route.name === "student") {
      E.setAssignment(currentAssignment());
      view.className = "view";
      view.innerHTML = studentHTML(S.route.key);
    } else if (S.route.name === "usage") {
      E.setAssignment(currentAssignment());
      view.className = "view";
      view.innerHTML = usageHTML();
    } else if (S.route.name === "students") {
      E.setAssignment(currentAssignment());
      view.className = "view";
      view.innerHTML = studentsHTML();
    } else if (S.route.name === "help") {
      view.className = "view view--help";
      view.innerHTML = helpHTML(S.route.slug, S.route.anchor, lastPageHash);
    } else if (S.route.name === "report") {
      if (!currentAssignment()) { location.hash = "#/"; return; }
      S.deskTab = "report";
      location.hash = "#/a/" + currentAssignment().id;
      return;
    } else if (S.route.name === "desk") {
      E.setAssignment(currentAssignment());
      view.className = "view";
      view.innerHTML = deskHTML();
      var f = $("#filter");
      if (f) { if (S.filterText) f.value = S.filterText; applyFilter(); }
    } else {
      E.setAssignment(currentAssignment());
      view.className = "view";
      view.innerHTML = overviewHTML();
    }
    renderTopbar();
    syncAIGateLabels();
  }

  function applyFilter() {
    var q = ($("#filter") || {}).value || "";
    S.filterText = q;
    q = q.trim().toLowerCase();
    var cls = S.deskClassFilter || "";
    $$(".sub-table tbody tr").forEach(function (row) {
      var text = row.textContent.toLowerCase();
      var hitCls = !cls || row.dataset.cls === cls;
      row.style.display = (!q || text.indexOf(q) >= 0) && hitCls ? "" : "none";
    });
  }

  /* ---------- grading ---------- */
  function applyResult(sub, r) {
    var scores = {};
    DESK.rubric.forEach(function (x) {
      var v = Number(r.scores && r.scores[x.key]);
      scores[x.key] = isFinite(v) ? Math.max(0, Math.min(x.max, Math.round(v))) : 0;
    });
    var paras = plainParas(sub);
    sub.scores = scores;
    sub.summary = r.summary || "";
    sub.lever = r.lever || "";
    sub.evidence = r.evidence || {};
    sub.task = (r.task || []).slice(0, 3).map(function (t) {
      var st = t && t.state;
      return { state: st === "done" || st === "partial" || st === "missing" ? st : "partial", evidence: (t && t.evidence) || "" };
    });
    while (sub.task.length < 3) sub.task.push({ state: "partial", evidence: "待人工核对" });
    sub.essay.paras = E.segmentsFromAnnotations(paras, r.annotations || []);
    sub.issues = r.issues || [];
    sub.strengths = r.strengths || [];
    sub.upgrades = r.upgrades || [];
    sub.chunks = r.chunks || [];
    sub.rewrite = r.rewrite || "";
    sub.fixes = r.fixes || { now: [], then: [] };
    sub.merge = r.merge || [];
    sub.handwriting = r.handwriting || "";
    sub.gradedBy = "AI";
    sub.gradedAt = new Date().toISOString();
    // 重新批改后分数来自模型，旧的人工调整记录不再适用。
    delete sub.adjust;
  }

  function newJobId() {
    return "job-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  /* ---------- 刷新后续接服务端批改 ----------
   * 服务端批改不随页面刷新中断：请求跑完后结果写在 data/jobs/<用户>/<jobId>.json
   * （默认保留 7 天），GET /api/job/:jobId 可取回。启动或拉取服务器状态后，
   * 对仍处于「批改中」且带 jobId 的提交轮询该接口，拿回结果继续走 applyResult
   * 路径（含用量记录），不会重新调用模型。
   * - 202：服务端任务仍在进行，退避后继续等；
   * - 200：写回结果并标记已批改；ok=false 时显示服务端给出的失败原因；
   * - 404：服务端已没有这个任务（已过保留期 / 服务重启），才标记「批改中断」等手动重试；
   * - 排队中：并行队列只存在于发起批改的那个页面，刷新后不会再继续，退回待批改。
   * 单飞：同一份提交本页只允许一个轮询；本页已有模型请求在飞时不轮询。
   */
  var RESUME_ACTIVE = {};                    // subId -> true，本页正在续接轮询
  var RESUME_POLL_MAX_MS = 5 * 60 * 1000;    // 单份续接的最长可见等待（模型超时 180s，留足余量）
  var RESUME_SCAN_MS = 15000;                // 扫描其它窗口/设备发起的批改（只扫内存，不发请求）
  var resumeTimer = null;

  /** 轮询退避：1.5s 起按 1.35 倍增长，封顶 15s，±15% 抖动避免多份同时打点。 */
  function jobPollDelay(attempt) {
    var delay = Math.min(15000, 1500 * Math.pow(1.35, Math.min(16, attempt || 0)));
    return Math.round(delay * (0.85 + Math.random() * 0.3));
  }
  function jobRetryAfter(body, fallback) {
    var sec = Number(body && body.__retryAfter);
    return isFinite(sec) && sec > 0 ? Math.max(1000, Math.min(60000, sec * 1000)) : fallback;
  }
  function saveGradeState(sub) {
    if (sub.custom) saveCustom(); else saveStates();
  }
  /** 服务端返回结果：走和在线批改完全相同的落库路径（分数、批注、用量、gradeMs）。 */
  function applyJobResult(sub, body, startedAt) {
    applyResult(sub, body.result);
    recordUsage("批改", body.usage, body.model, sub);
    sub.status = "done";
    sub.error = "";
    sub.gradeMs = Math.max(1000, Date.now() - (Number(startedAt) || Date.now()));
    sub.gradeReasoning = gradeReasoningNow();
    delete sub._gradeStartedAt;
  }
  function finishRecovery(sub, ok) {
    S.recoverDone++;
    if (!ok) S.recoverErrors++;
    if (S.lastJob) {
      S.lastJob.done = Math.min(S.lastJob.total, (S.lastJob.done || 0) + 1);
      S.lastJob.interrupted = true;
      saveLastJob();
    }
    if (S.recoverDone >= S.recoverTotal) {
      S.recovering = false;
      if (S.recoverErrors === 0) {
        S.lastJob = null;
        saveLastJob();
      }
    }
    render();
  }

  async function pollJob(sub) {
    if (!sub || !sub.jobId) return;
    if (RESUME_ACTIVE[sub.id]) return;       // 单飞：本页已在轮询这份
    if (GRADE_TOKENS[sub.id]) return;        // 本页正在发模型请求，等它自己返回
    RESUME_ACTIVE[sub.id] = true;
    var started = Number(sub._gradeStartedAt) || Date.now();
    if (!sub._gradeStartedAt) sub._gradeStartedAt = started;
    var deadline = Date.now() + RESUME_POLL_MAX_MS;
    var attempt = 0;
    try {
      while (Date.now() < deadline) {
        // 本页取消后（状态被置回待批改）不再继续轮询，也不把结果写回去。
        if (sub.status !== "grading") {
          logEvent("grade.recover.cancel", { sub: sub.id, jobId: sub.jobId });
          finishRecovery(sub, true);
          return;
        }
        // 隐藏页暂停轮询（不计入等待上限）：切回来再继续，避免后台标签压查询额度。
        if (document.hidden) {
          var hiddenAt = Date.now();
          await sleep(12000);
          deadline += Date.now() - hiddenAt;
          continue;
        }
        var body = await api("/api/job/" + encodeURIComponent(sub.jobId));
        if (!body) { await sleep(jobPollDelay(attempt++)); continue; } // 网络中断：任务仍在服务端，继续等
        if (body.__status === 200) {
          if (body.ok) {
            applyJobResult(sub, body, started);
            logEvent("grade.recover.ok", { sub: sub.id, jobId: sub.jobId, requestId: body.requestId || "" });
          } else {
            sub.status = "error";
            sub.error = body.message || "批改失败";
            logEvent("grade.recover.error", { sub: sub.id, jobId: sub.jobId, message: sub.error });
          }
          saveGradeState(sub);
          finishRecovery(sub, !!body.ok);
          return;
        }
        if (body.__status === 404) {
          // 服务端确实没有这次任务了（超过保留期或服务重启）：这才标「批改中断」。
          sub.status = "error";
          sub.error = "批改中断（服务端没有找到这次任务，可能已过期或服务已重启），请重试";
          saveGradeState(sub);
          logEvent("grade.recover.gone", { sub: sub.id, jobId: sub.jobId, message: sub.error });
          finishRecovery(sub, false);
          return;
        }
        if (body.__status === 401) return;   // 会话过期，api() 已经跳登录页
        // 202 仍在批改 / 429 限流 / 5xx 暂时不可用：退避后再查。
        var wait = jobPollDelay(attempt++);
        if (body.__status === 429) wait = jobRetryAfter(body, Math.max(wait, 3000));
        await sleep(wait);
      }
      sub.status = "error";
      sub.error = "批改结果仍未返回（可能耗时较长），请稍后刷新页面查看";
      saveGradeState(sub);
      logEvent("grade.recover.timeout", { sub: sub.id, jobId: sub.jobId });
      finishRecovery(sub, false);
    } finally {
      delete RESUME_ACTIVE[sub.id];
    }
  }

  /**
   * 扫描本页内存里「服务端还在批改」的提交并续接。
   * 启动、拉取服务器状态后、以及每 RESUME_SCAN_MS 扫一次；没有可续接的提交时
   * 不发请求、不重绘。返回本次接管的份数。
   */
  function resumeJobs() {
    if (!S.user || S.local) return 0;
    var jobs = [], errors = 0, changed = false;
    S.assignments.forEach(function (a) {
      (a.submissions || []).forEach(function (s) {
        if (RESUME_ACTIVE[s.id] || GRADE_TOKENS[s.id]) return;
        if (s.status === "grading") {
          if (s.jobId) jobs.push({ a: a, s: s });
          else {
            // 没有任务号就没法续接（老数据 / 发请求前就关了页面）：回到可重试的失败态。
            s.status = "error";
            s.error = "批改中断（缺少任务号），请重试";
            errors++;
            changed = true;
          }
        } else if (s.status === "queued" && !S.grading) {
          // 并行队列只存在于发起批改的页面里；刷新后队列没了，退回待批改等用户重新开始。
          s.status = "pending";
          s.error = "";
          changed = true;
        }
      });
    });
    if (changed) { saveCustom(); saveStates(); }
    if (!jobs.length) {
      if (errors) {
        if (S.lastJob) { S.lastJob.interrupted = true; saveLastJob(); }
        render();
      }
      return 0;
    }
    if (S.recovering) {
      // 上一轮续接还没结束（例如另一个窗口又发起了一份）：并入同一轮，不重置进度。
      S.recoverTotal += jobs.length;
    } else {
      S.recovering = true;
      S.recoverDone = 0;
      S.recoverTotal = jobs.length;
      S.recoverErrors = 0;
    }
    if (!S.lastJob) S.lastJob = { assignmentId: S.assignmentId, total: S.recoverTotal, done: S.recoverDone, interrupted: true };
    S.lastJob.interrupted = true;
    saveLastJob();
    render();
    jobs.forEach(function (x) {
      logEvent("grade.recover.start", { sub: x.s.id, jobId: x.s.jobId, name: x.s.name });
      pollJob(x.s);
    });
    return jobs.length;
  }

  function startResumeScan() {
    if (resumeTimer || !S.user || S.local) return;
    resumeTimer = setInterval(function () {
      // 隐藏页不主动接管（切回可见时再扫），避免后台标签无谓占用查询额度。
      if (document.hidden) return;
      resumeJobs();
    }, RESUME_SCAN_MS);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) resumeJobs();
    });
  }

  async function gradeSubmission(sub) {
    if (!S.ai.configured) throw new Error("模型未配置");
    var found = findSubGlobal(sub.id);
    var a = found ? found.a : currentAssignment();
    // 重新批改时记住原来的「已批改」：取消后恢复旧结果，而不是把已有结果弄丢。
    delete sub._prevStatus;
    if (sub.status === "done") sub._prevStatus = "done";
    sub.status = "grading";
    sub.error = "";
    sub._gradeStartedAt = Date.now();
    // 每次批改都用新的 jobId：服务端结果按 jobId 落盘，复用旧号会让续接读到上一次的结果。
    sub.jobId = newJobId();
    var gradeStarted = sub._gradeStartedAt;
    // 取消令牌：cancel-grade 会删除它；请求照样在服务端跑完，但晚到的结果直接丢弃。
    var token = newJobId();
    GRADE_TOKENS[sub.id] = token;
    logEvent("grade.start", { sub: sub.id, name: sub.name, assignment: a.id, model: S.ai.model || "", hasImage: !!(sub.scan && sub.scan.length) });
    if (sub.custom) saveCustom(); else saveStates();
    refreshRow(sub);
    if (S.route.name === "detail" && S.route.sid === sub.id) render();
    /* 扫描件可能已是服务端资产引用；批改接口只收 data URL，先取回转码 */
    var scanImages = [];
    if (sub.scan && sub.scan.length) {
      try { scanImages = [await scanDataURL(sub.scan[0])]; }
      catch (e) { logEvent("grade.scan", { sub: sub.id, error: e.message }); }
    }
    var body = null, failMsg = "";
    try {
      body = await api("/api/grade", {
        method: "POST",
        body: JSON.stringify({
          assignment: { title: a.title, requirement: a.requirement, points: a.points.map(function (p) { return p.t; }), cls: a.cls },
          student: { name: sub.name, no: sub.no },
          jobId: sub.jobId,
          paras: plainParas(sub),
          images: scanImages,
          prompt: promptFor(a)
        })
      });
      if (!body) throw new Error("网络中断");
      if (body.__status !== 200) throw new Error(body.message || "模型返回异常");
    } catch (e) {
      failMsg = String(e.message || "批改失败");
    }
    // 已经被取消：结果丢弃，状态由 cancelGrade() 维持为「待批改」。
    if (GRADE_TOKENS[sub.id] !== token) {
      delete GRADE_TOKENS[sub.id];
      logEvent("grade.cancel.discard", { sub: sub.id, name: sub.name, assignment: a.id });
      return;
    }
    delete GRADE_TOKENS[sub.id];
    delete sub._prevStatus;
    if (failMsg) {
      sub.status = "error";
      sub.error = failMsg;
      logEvent("grade.error", { sub: sub.id, name: sub.name, assignment: a.id, ms: Date.now() - gradeStarted, message: failMsg, requestId: body && body.requestId || "" });
      toast(failMsg, "批改失败", { type: "error" });
    } else {
      applyResult(sub, body.result);
      recordUsage("批改", body.usage, body.model, sub);
      sub.status = "done";
      sub.gradeMs = Math.max(1000, Date.now() - gradeStarted);
      sub.gradeReasoning = gradeReasoningNow();
      delete sub._gradeStartedAt;
      logEvent("grade.ok", { sub: sub.id, name: sub.name, assignment: a.id, requestId: body.requestId || "", ms: Date.now() - gradeStarted, input: body.usage && body.usage.prompt_tokens, output: body.usage && body.usage.completion_tokens });
    }
    refreshRow(sub);
    if (sub.custom) saveCustom();
    else saveStates();
    if (S.route.name === "detail" && S.route.sid === sub.id) render();
  }

  async function gradeAll() {
    var a = currentAssignment();
    if (!aiGate()) return;
    var pending = a.submissions.filter(function (s) { return s.status !== "done" && s.status !== "grading"; });
    if (!pending.length) { toast("全部习作都已批改", "", { type: "ok" }); return; }
    if (S.grading) { toast("正在批改，请稍候", "", { type: "warn" }); return; }
    S.grading = true;
    // 设置里可以填任意大的数；这里只按内部安全上限取 worker，超出的份继续排队。
    S.job = { assignmentId: a.id, total: pending.length, done: 0, workers: LIMITS.workerCount ? LIMITS.workerCount(S.gradeConc || 10) : Math.max(1, Math.min(GRADE_CONC_MAX, S.gradeConc || 10)) };
    S.lastJob = { assignmentId: a.id, total: pending.length, done: 0, interrupted: false };
    saveLastJob();
    logEvent("grade.queue", { assignment: a.id, total: pending.length, workers: S.job.workers });
    maybeFirstGradeTip();
    pending.forEach(function (s) { s.status = "queued"; });
    saveCustom(); saveStates();
    render();
    var queue = pending.slice();
    async function worker() {
      while (queue.length) {
        if (S.job && S.job.cancelled) break;
        var s = queue.shift();
        // 排队期间被「取消」的份已回到待批改，不再启动。
        if (!s || s.status !== "queued") continue;
        await gradeSubmission(s);
        if (S.job && S.job.cancelled) break;
        S.job.done++;
        var fill = $("#job-fill"), pct = $("#job-pct");
        if (fill) fill.style.width = Math.round(S.job.done / S.job.total * 100) + "%";
        if (pct) pct.textContent = S.job.done + "/" + S.job.total;
        if (S.lastJob) { S.lastJob.done = S.job.done; saveLastJob(); }
      }
    }
    var workers = S.job.workers;
    var tasks = [];
    var startCount = Math.min(workers, queue.length);
    for (var w = 0; w < startCount; w++) tasks.push(worker());
    await Promise.all(tasks);
    S.grading = false;
    S.job = null;
    S.lastJob = null;
    saveLastJob();
    render();
  }

  async function gradeOne(id) {
    if (!aiGate()) return;
    var found = findSubGlobal(id);
    if (!found) return;
    if (found.sub.status === "grading") { toast("正在批改，请稍候", "", { type: "warn" }); return; }
    S.assignmentId = found.a.id;
    await gradeSubmission(found.sub);
    render();
  }

  /**
   * 取消：只停止本页的等待与后续排队，不撤回已经发给服务端的请求。
   * - 正在批改：删掉令牌让晚到的结果被丢弃；状态回到「待批改」。
   * - 正在并行批改：后续排队份也回到「待批改」（已发出的其他份会继续完成）。
   * - 排队中：只把这一份退回「待批改」，不影响正在跑的份。
   */
  function cancelGrade(id) {
    var found = findSubGlobal(id);
    if (!found) return;
    var sub = found.sub;
    if (sub.status === "grading") {
      delete GRADE_TOKENS[sub.id];
      sub.status = sub._prevStatus === "done" ? "done" : "pending";
      delete sub._prevStatus;
      sub.error = "";
      delete sub.jobId;
      delete sub._gradeStartedAt;
      var stopped = 0;
      if (S.job) {
        S.job.cancelled = true;
        found.a.submissions.forEach(function (s) {
          if (s.status === "queued") { s.status = "pending"; stopped++; }
        });
      }
      if (sub.custom) saveCustom(); else saveStates();
      logEvent("grade.cancel", { sub: sub.id, name: sub.name, assignment: found.a.id, stopped: stopped });
      render();
      toast(stopped ? "已取消本页等待；后续 " + stopped + " 份回到待批改" : "已取消本页等待，结果将丢弃", "已取消", { type: "info" });
    } else if (sub.status === "queued") {
      sub.status = "pending";
      sub.error = "";
      if (sub.custom) saveCustom(); else saveStates();
      logEvent("grade.cancel.queued", { sub: sub.id, name: sub.name, assignment: found.a.id });
      render();
      toast("已取消排队，这份回到待批改", "已取消", { type: "info" });
    } else {
      toast("这份已经不在批改中", "", { type: "warn" });
    }
  }

  /* ---------- image helpers ---------- */
  function compressImage(file, maxDim) {
    maxDim = maxDim || 1600;
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        var c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        var ctx = c.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("图片读取失败")); };
      img.src = url;
    });
  }

  /**
   * 扫描件在状态里只存引用（/api/desk/asset/<name>，旧数据仍是 data URL）。
   * 需要把图片发给模型时（/api/grade 只接受 data URL），先按会话读取再转码。
   */
  function scanDataURL(src) {
    if (!src) return Promise.reject(new Error("没有扫描件"));
    if (/^data:image\//i.test(src)) return Promise.resolve(src);
    return fetch(src, { credentials: "same-origin" }).then(function (resp) {
      if (!resp.ok) throw new Error("扫描件读取失败（" + resp.status + "）");
      return resp.blob();
    }).then(function (blob) {
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(String(fr.result || "")); };
        fr.onerror = function () { reject(new Error("扫描件读取失败")); };
        fr.readAsDataURL(blob);
      });
    }).then(function (dataUrl) {
      if (!/^data:image\//.test(dataUrl)) throw new Error("扫描件格式不支持");
      return dataUrl;
    });
  }

  /* ---------- upload ---------- */

  /** 大批量上传的软提示：不截断文件，同一次上传只提示一次（判定见 upload-limits.js）。 */
  function warnBulkUpload(kind, total) {
    if (!UPLOAD_LIMITS.shouldWarnBulk) return;
    S.bulkWarned = S.bulkWarned || {};
    if (!UPLOAD_LIMITS.shouldWarnBulk(total, !!S.bulkWarned[kind])) return;
    S.bulkWarned[kind] = true;
    toast(UPLOAD_LIMITS.messageFor(kind), "", { type: "warn" });
  }

  function readFiles(list) {
    var files = Array.prototype.slice.call(list);
    warnBulkUpload("text", S.upFiles.length + files.length);
    files.forEach(function (f) {
      var reader = new FileReader();
      reader.onload = function () {
        S.upFiles.push({ name: f.name.replace(/\.[^.]+$/, ""), size: f.size, text: String(reader.result || "") });
        renderFileList();
      };
      reader.onerror = function () { toast("文件读取失败：" + f.name, "上传失败", { type: "error" }); };
      reader.readAsText(f, "utf-8");
    });
  }

  async function readImages(list) {
    var files = Array.prototype.slice.call(list);
    warnBulkUpload("image", S.upImages.length + files.length);
    for (var i = 0; i < files.length; i++) {
      try {
        var url = await compressImage(files[i], 1600);
        var grade = await compressImage(files[i], 1200);
        var thumb = await compressImage(files[i], 640);
        S.upImages.push({
          name: files[i].name.replace(/\.[^.]+$/, ""), url: url, grade: grade, thumb: thumb,
          status: "pending", ocr: null, error: ""
        });
      } catch (e) { toast("有一张图片读取失败", "读取失败", { type: "error" }); }
    }
    renderThumbs();
  }

  async function ocrStart() {
    if (!S.upImages.length) return;
    if (S.upImages.some(function (x) { return x.status === "recognizing"; })) return;
    if (!aiGate()) return;
    var queue = S.upImages.filter(function (x) { return x.status !== "done"; });
    var ocrFail = 0;
    async function worker() {
      while (queue.length) {
        var im = queue.shift();
        im.status = "recognizing";
        renderThumbs();
        var body = await api("/api/ocr", {
          method: "POST",
          body: JSON.stringify({ images: [im.url] })
        });
        if (body && body.__status === 200) {
          recordUsage("识别", body.usage, body.model);
          im.ocr = { name: body.name || "", no: body.no || "", paras: body.paras || [] };
          im.status = "done";
        } else {
          im.status = "error";
          im.error = (body && body.message) || "识别失败";
          ocrFail++;
        }
        renderThumbs();
      }
    }
    var workers = LIMITS.workerCount ? LIMITS.workerCount(S.ocrConc || 10) : Math.max(1, Math.min(GRADE_CONC_MAX, S.ocrConc || 10));
    var startCount = Math.min(workers, queue.length);
    logEvent("ocr.queue", { total: queue.length, workers: startCount });
    var tasks = [];
    for (var w = 0; w < startCount; w++) tasks.push(worker());
    await Promise.all(tasks);
    var ok = S.upImages.filter(function (x) { return x.status === "done"; });
    if (!ok.length) { toast("没有识别成功的图片", "识别失败", { type: "error" }); return; }
    if (ocrFail) toast(ocrFail + " 张图片识别失败，可重试", "识别失败", { type: "error" });
    openBatchReview();
  }

  async function confirmOCR() {
    var name = ($("#rv-name").value || "").trim();
    var no = ($("#rv-no").value || "").trim();
    var cls = normalizeClass($("#rv-class").value);
    var text = ($("#rv-text").value || "").trim();
    var add = $("#rv-add").checked;
    var anon = !name;
    if (!text) { toast("正文不能为空", "", { type: "warn" }); return; }
    if (add && !anon) await addRoster({ id: S.ocrRosterId || undefined, name: name, no: no, class: cls });
    var sub = createSubmission(anon ? "未命名" : name, no, cls, text, anon);
    sub.scan = S.upImages.map(function (im) { return im.grade || im.thumb || im.url; });
    saveCustom();
    S.upImages = [];
    S.upFiles = [];
    S.ocrRosterId = null;
    closeModal();
    render();
    toast(anon ? "已保存为未命名，不计入等级分" : "已加入，点「并行批改」开始批改", "待批改", { type: "ok" });
  }

  async function confirmBatch() {
    var a = currentAssignment();
    var rows = $$(".batch-row");
    var emptyRows = rows.filter(function (row) {
      var t = $("[data-b-text]", row);
      return !t || !String(t.value || "").trim();
    });
    if (emptyRows.length) {
      var pos = rows.indexOf(emptyRows[0]) + 1;
      toast("还有 " + emptyRows.length + " 份没有正文（第 " + pos + " 行起），补上后再加入", "", { type: "warn" });
      var det = emptyRows[0].querySelector("details");
      if (det) det.open = true;
      var firstText = $("[data-b-text]", emptyRows[0]);
      if (firstText) { try { firstText.focus(); } catch (e) { } }
      return;
    }
    var added = 0;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var idx = Number(row.dataset.idx);
      var im = S.upImages[idx];
      if (!im) continue;
      var name = ($("[data-b-name]", row).value || "").trim();
      var no = ($("[data-b-no]", row).value || "").trim();
      var cls = ($("[data-b-class]", row).value || "").trim() || a.cls;
      var text = ($("[data-b-text]", row).value || "").trim();
      var addEl = $("[data-b-add]", row);
      var add = addEl ? addEl.checked : false;
      var anon = !name;
      if (add && !anon) {
        var rosterEntry = S.roster.filter(function (r) {
          return r.name === name && (!r.no || !no || String(r.no) === String(no));
        })[0];
        await addRoster({ id: rosterEntry && rosterEntry.id, name: name, no: no, class: cls });
      }
      var sub = createSubmission(anon ? "未命名" : name, no, cls, text, anon);
      sub.scan = [im.grade || im.thumb];
      added++;
    }
    saveCustom();
    S.upImages = [];
    S.upFiles = [];
    closeModal();
    render();
    toast("已加入 " + added + " 份，点「并行批改」开始", "待批改", { type: "ok" });
  }

  function nextAnonName(a) {
    var max = 0;
    a.submissions.forEach(function (s) {
      if (!s.anon) return;
      var m = /#(\d+)$/.exec(s.name || "");
      if (m) max = Math.max(max, Number(m[1]));
    });
    return "未命名#" + (max + 1);
  }

  function createSubmission(name, no, cls, text, anon) {
    var a = currentAssignment();
    if (anon) name = nextAnonName(a);
    var paras = String(text).replace(/\r/g, "").split(/\n\s*\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (paras.length === 1) paras = text.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
    var sub = {
      id: "s-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      no: no || nextNo(a), name: name || "未命名", cls: cls || a.cls, anon: !!anon, needsReview: false,
      time: nowTime(), submitted: new Date().toISOString().slice(0, 19).replace("T", " "),
      status: "pending", scores: null, summary: "",
      essay: { title: a.title, paras: paras.map(function (p) { return [p]; }) },
      issues: [], strengths: [], upgrades: [], chunks: [], rewrite: "",
      fixes: { now: [], then: [] }, merge: [], custom: true
    };
    a.submissions.push(sub);
    saveCustom();
    maybeFirstImportTip();
    return sub;
  }

  function doUpload() {
    var mode = $("#up-mode .on").dataset.mode;
    if (mode === "image") { if (!aiGate()) return; ocrStart(); return; }
    var items = [];
    if (mode === "file") {
      items = S.upFiles.map(function (f) { return { name: f.name, text: f.text }; });
    } else {
      var name = ($("#p-name").value || "").trim() || "未命名";
      var text = ($("#p-text").value || "").trim();
      if (!text) { toast("先粘贴作文正文", "", { type: "warn" }); return; }
      items = [{ name: name, text: text }];
    }
    if (!items.length) { toast("先选择文件", "", { type: "warn" }); return; }
    var a = currentAssignment();
    items.forEach(function (it) {
      var anon = !it.name || it.name === "未命名";
      createSubmission(anon ? "未命名" : it.name, nextNo(a), a.cls, it.text, anon);
    });
    saveCustom();
    closeModal();
    render();
    toast("已加入 " + items.length + " 份，点「并行批改」开始", "待批改", { type: "ok" });
  }

  async function addRoster(entry) {
    var body = await api("/api/roster", { method: "POST", body: JSON.stringify(entry) });
    if (body && body.__status === 200) {
      S.roster = body.students || S.roster;
      return body.student;
    }
    // 本地兜底
    var exists = null;
    if (entry.id) exists = S.roster.filter(function (x) { return x.id === entry.id; })[0] || null;
    if (!exists) exists = S.roster.filter(function (x) { return x.name === entry.name && x.class === (entry.class || "未分班"); })[0] || null;
    if (exists) { exists.class = entry.class || exists.class; }
    else S.roster.push({ id: "local-" + Date.now(), name: entry.name, no: entry.no, class: entry.class || "未分班" });
    return null;
  }

  /* ---------- 移出学生名单 ----------
   * 只调用 DELETE /api/roster/<id> 删除名单记录；提交与批改数据一行不动。
   * 学生页、学生榜都从这里进二次确认，避免误点。
   */
  function rosterById(id) {
    return S.roster.filter(function (r) { return r.id === id; })[0] || null;
  }
  function studentHasActiveGrading(name, no) {
    var matchName = String(name || "").trim();
    if (!matchName) return false;
    var found = false;
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (found || s.anon || String(s.name || "").trim() !== matchName) return;
        if (no && s.no && String(s.no) !== String(no)) return;
        if (s.status === "grading" || s.status === "queued") found = true;
      });
    });
    return found;
  }
  function openRemoveRosterModal(id) {
    var r = rosterById(id);
    if (!r) { toast("这名学生已经不在名单里", "", { type: "warn" }); return; }
    var busy = studentHasActiveGrading(r.name, r.no);
    openModal(
      '<div class="mhead"><div><h3>移出名单？</h3><p>' + esc(r.name) + (r.class ? " · " + esc(r.class) : "") + "。</p></div>" +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody"><p class="set-hint">移出后该学生不再出现在名单与班级筛选里，已有的作文与批改记录会保留。</p>' +
      (busy ? '<p class="set-hint is-bad">该学生的批改仍在进行。</p>' : "") +
      "</div>" +
      '<div class="mfoot"><span class="hint">只移出名单，不删除作文</span><span class="spacer"></span>' +
      '<button class="btn btn--ghost" data-close>取消</button>' +
      '<button class="btn btn--primary" data-act="remove-from-roster-confirm" data-id="' + esc(r.id) + '">移出名单</button></div>',
      "modal--confirm"
    );
  }
  async function removeFromRoster(id) {
    var body = await api("/api/roster/" + encodeURIComponent(id), { method: "DELETE" });
    if (!body) return;
    if (body.__status !== 200) { toast(body.message || "移出失败，请重试", "移出失败", { type: "error" }); return; }
    S.roster = body.students || [];
    // 当前筛选的班级可能随着这条名单记录一起消失，回到全部班级避免空列表。
    if (S.classFilter && classesList().indexOf(S.classFilter) < 0) S.classFilter = "";
    closeModal();
    render();
    toast("已移出名单", "", { type: "ok" });
  }

  /* ---------- new assignment ---------- */
  var NEW_TOPIC = { file: null, preview: "" };

  function newTopicSelected() {
    var input = $("#new-topic-img");
    var f = input && input.files && input.files[0];
    if (!f) return;
    if (NEW_TOPIC.preview) URL.revokeObjectURL(NEW_TOPIC.preview);
    NEW_TOPIC.file = f;
    NEW_TOPIC.preview = URL.createObjectURL(f);
    renderNewTopic();
  }

  async function startNewAssignment() {
    if (!NEW_TOPIC.file) { toast("先选择题目照片", "", { type: "warn" }); return; }
    if (!aiReady()) { aiGate(); return; }
    var btn = $("#new-topic-go");
    var st = $("#new-topic-status");
    if (btn) { btn.disabled = true; btn.classList.add("is-loading"); btn.textContent = "识别中…"; }
    if (st) st.textContent = "AI 识别题目并生成评分标准…";
    try {
      var url = await compressImage(NEW_TOPIC.file, 2000);
      var body = await api("/api/parse-topic", { method: "POST", body: JSON.stringify({ images: [url] }) });
      if (!body) throw new Error("网络中断");
      if (body.__status !== 200) throw new Error(body.message || "解析失败");
      recordUsage("题目解析", body.usage, body.model);
      var parsed = {
        title: body.title || "",
        requirement: formatRequirement(body.requirement || ""),
        points: body.points || []
      };
      var prompt = DESK.standardPrompt;
      try {
        var draft = await api("/api/prompt-draft", {
          method: "POST",
          body: JSON.stringify({ assignment: parsed, basePrompt: DESK.standardPrompt })
        });
        if (draft && draft.__status === 200) {
          recordUsage("提示词初稿", draft.usage, draft.model);
          if (draft.prompt) prompt = draft.prompt;
        }
      } catch (e) { }
      confirmNewAssignment(parsed, prompt, NEW_TOPIC.preview, false);
    } catch (e) {
      if (st) st.textContent = "识别失败 · 可以重试或手动填写";
      toast(e.message || "识别失败", "识别失败", { type: "error" });
    } finally {
      if (btn) { btn.disabled = false; btn.classList.remove("is-loading"); btn.textContent = "识别题目并生成评分标准"; }
    }
  }

  function manualNewAssignment() {
    confirmNewAssignment({ title: "", requirement: "", points: [] }, DESK.standardPrompt, "", true);
  }

  async function parseTopicFile(file, prefix) {
    if (!file) return;
    if (!aiGate()) return;
    var status = $("#" + (prefix === "na" ? "topic-status" : "etopic-status"));
    var prev = $("#" + (prefix === "na" ? "topic-prev" : "etopic-prev"));
    if (status) status.textContent = "AI 解析题目中…";
    try {
      var url = await compressImage(file, 2000);
      var body = await api("/api/parse-topic", { method: "POST", body: JSON.stringify({ images: [url] }) });
      if (!body) return;
      if (body.__status !== 200) { if (status) status.textContent = body.message || "解析失败"; return; }
      recordUsage("题目解析", body.usage, body.model);
      if (body.title) $("#" + prefix + "-title").value = body.title;
      if (body.requirement) $("#" + prefix + "-req").value = formatRequirement(body.requirement);
      if (body.points && body.points.length) $("#" + prefix + "-pts").value = body.points.join("\n");
      if (prev) prev.innerHTML = '<img src="' + esc(url) + '" alt="题目照片">';
      if (status) status.textContent = "已解析 · 请核对";
    } catch (e) { if (status) status.textContent = "解析失败"; }
  }

  function parseTopicImage() {
    var input = $("#topic-img");
    return parseTopicFile(input && input.files[0], "na");
  }

  function parseTopicEdit() {
    var input = $("#topic-img-edit");
    return parseTopicFile(input && input.files[0], "ea");
  }

  async function draftEditPrompt() {
    var a = {
      title: ($("#ea-title").value || "").trim(),
      requirement: ($("#ea-req").value || "").trim(),
      points: ($("#ea-pts").value || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean),
      cls: normalizeClass($("#ea-cls").value)
    };
    if (!a.requirement) { toast("先填写题目要求", "", { type: "warn" }); return; }
    if (!aiGate()) return;
    var el = $("#edit-draft-status");
    if (el) el.textContent = "生成中…";
    var body = await api("/api/prompt-draft", { method: "POST", body: JSON.stringify({ assignment: a, basePrompt: DESK.standardPrompt }) });
    if (!body) return;
    if (body.__status !== 200) { if (el) el.textContent = body.message || "失败"; return; }
    recordUsage("提示词初稿", body.usage, body.model);
    $("#ea-prompt").value = body.prompt || "";
    if (el) el.textContent = "已生成，可修改";
  }

  async function draftPrompt() {
    var a = {
      title: ($("#na-title").value || "").trim() || currentAssignment().title,
      requirement: ($("#na-req").value || "").trim(),
      points: ($("#na-pts").value || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean),
      cls: normalizeClass($("#na-cls").value) || normalizeClass(currentAssignment().cls)
    };
    if (!a.requirement) { toast("先填写题目要求", "", { type: "warn" }); return; }
    if (!aiGate()) return;
    var el = $("#draft-status");
    if (el) el.textContent = "生成中…";
    var body = await api("/api/prompt-draft", { method: "POST", body: JSON.stringify({ assignment: a, basePrompt: DESK.standardPrompt }) });
    if (!body) return;
    if (body.__status !== 200) { if (el) el.textContent = body.message || "失败"; return; }
    recordUsage("提示词初稿", body.usage, body.model);
    $("#na-prompt").value = body.prompt || "";
    if (el) el.textContent = "已生成，可修改";
  }

  /* ---------- prompt editor ---------- */

  async function draftCurrentPrompt() {
    var a = currentAssignment();
    var st = $("#prompt-status");
    if (!aiGate()) return;
    if (st) st.textContent = "生成中…";
    var body = await api("/api/prompt-draft", { method: "POST", body: JSON.stringify({ assignment: a, basePrompt: DESK.standardPrompt }) });
    if (!body) return;
    if (body.__status !== 200) { if (st) st.textContent = body.message || "失败"; return; }
    recordUsage("提示词初稿", body.usage, body.model);
    $("#prompt-text").value = body.prompt;
    if (st) st.textContent = "已生成，可修改";
  }

  /* ---------- modal ---------- */
  function openModal(html, cls) {
    closeAllDD();
    var root = $("#overlay");
    root.innerHTML = '<div class="scrim" data-close></div><div class="modal ' + (cls || "") + '">' + html + "</div>";
    requestAnimationFrame(function () {
      // 连续开关弹窗时，这一帧可能落在内容已被替换之后；查不到就跳过，不影响后续弹窗。
      var scrim = $(".scrim", root), modal = $(".modal", root);
      if (scrim) scrim.classList.add("on");
      if (modal) modal.classList.add("on");
    });
    root.dataset.open = "1";
    // 设置弹窗刚挂载完就记基线：关闭时用它判断有没有没保存的改动。
    if (cls && String(cls).indexOf("modal--settings") >= 0) {
      settingsTracker = SETTINGS_SAVE.createTracker ? SETTINGS_SAVE.createTracker($) : null;
    }
    var first = $(".modal input, .modal textarea, .modal select", root);
    if (first) setTimeout(function () { first.focus(); }, 60);
  }
  function closeModal(force) {
    closeAllDD();
    var root = $("#overlay");
    // 设置弹窗的关闭保护：有未保存改动时第一次只提示「有未保存的改动」且不关闭，
    // 再点一次（取消 / X / 遮罩 / ESC）才放弃改动关闭。force 用于保存成功后的关闭。
    if (settingsModalOpen() && settingsTracker) {
      var tracker = settingsTracker;
      if (!force) {
        var action = tracker.requestClose(function (msg) {
          toast(msg, "提示", { type: "warn", timeout: 6000 });
        });
        if (action === "warn") return; // 弹窗保持打开，等用户确认或去点保存
      }
      settingsTracker = null;
    }
    var scrim = $(".scrim", root), modal = $(".modal", root);
    if (scrim) scrim.classList.remove("on");
    if (modal) modal.classList.remove("on");
    root.dataset.open = "";
    setTimeout(function () { if (!root.dataset.open) root.innerHTML = ""; }, 180);
  }

  /* ---------- AI config ---------- */
  async function loadAI() {
    var body = await api("/api/ai-config");
    if (body) {
      if (body.__status === 200) S.ai = body;
      else if (body.__status === 404) S.ai = {
        configured: false, presets: [], model: "", baseUrl: "", hasKey: false, source: "none",
        reasoning: { ocr: "low", grade: "default" },
        reasoningLevels: ["default", "low", "medium", "high"]
      };
    }
    loadAITest();
    syncAIGateLabels();
  }

  /* ---------- 改名成功后的客户端状态更新 ----------
   * 服务端已在 lib/account.js 里把该账号的全部数据迁移到新用户名，并换发了新会话。
   * 这里只做客户端该做的三件事：
   *   1) 停掉旧账号的同步队列，防止旧缓存被当成增量写进新账号；
   *   2) 清掉 localStorage 里 desk:<旧用户名>:* 的缓存（设备级键如 desk.theme 不动）；
   *   3) 换成新用户名，从服务器重新拉一遍批阅台状态、名单与模型配置。
   * 其他已打开的窗口持有的是旧会话：它们下一次请求会收到 401，被引导重新登录。
   */
  async function applyRenamedAccount(user) {
    if (!user || !user.username) return false;
    var oldName = S.user ? S.user.username : "";
    var newName = String(user.username);
    if (oldName === newName) return true;
    var prevAssignmentId = S.assignmentId;

    // 1) 旧账号的同步队列就地作废：改名后第一次上传必须以新账号的全量拉取为基线。
    clearTimeout(SYNC.timer);
    SYNC.timer = null;
    SYNC.dirty = false;
    SYNC.version++;
    SYNC.pendingRemote = false;
    SYNC.snapA = {};
    SYNC.snapS = {};
    SYNC.snapF = {};
    SYNC.baseReady = false;
    SYNC.loaded = false;
    SYNC.rev = 0;

    // 2) 清掉旧用户名的本地缓存；循环里从后往前删，避免索引错位。
    var cleaned = 0;
    if (oldName) {
      var prefix = "desk:" + oldName + ":";
      try {
        for (var i = localStorage.length - 1; i >= 0; i--) {
          var k = localStorage.key(i);
          if (k && k.indexOf(prefix) === 0) { localStorage.removeItem(k); cleaned++; }
        }
      } catch (e) {
        logEvent("account.rename.cache", { error: e && e.message || "localStorage" });
      }
    }

    // 3) 内存里的账号级状态先归零，避免旧账号数据短暂显示在新账号下。
    S.user = { username: newName, name: user.name || newName };
    S.local = false;
    S.assignments = [];
    S.assignmentId = null;
    S.prompts = {};
    S.metaOverrides = {};
    S.deleted = {};
    S.deletedAssignments = {};
    S.extraClasses = [];
    S.roster = [];
    S.usage = { calls: 0, input: 0, output: 0, cost: 0, byModel: {} };
    S.lastJob = null;
    S.logs = [];
    S.ai = {
      configured: false, model: "", baseUrl: "", preset: "deepseek", hasKey: false, source: "none", presets: [],
      reasoning: { ocr: "low", grade: "default" },
      reasoningLevels: ["default", "low", "medium", "high"]
    };

    // 4) 按新账号重新拉取。
    try {
      await loadDeskFromServer();
    } catch (e) {
      logEvent("account.rename.load", { error: e && e.message });
    }
    try {
      var roster = await api("/api/roster");
      if (roster && Array.isArray(roster.students)) S.roster = roster.students;
    } catch (e) { }
    await loadAI();
    S.lastJob = loadLastJob();
    normalizeAnonNames();
    // 数据是同一份，题目 id 不变：尽量停在改名前看的作业上。
    if (prevAssignmentId && findAssignment(prevAssignmentId)) S.assignmentId = prevAssignmentId;
    if (!S.assignmentId || !findAssignment(S.assignmentId)) {
      S.assignmentId = S.assignments[0] ? S.assignments[0].id : null;
    }
    logEvent("account.rename.client", { from: oldName, to: newName, cacheKeys: cleaned });
    if (resolveRoute()) render();
    return true;
  }

  async function fetchModels() {
    var base = ($("#ai-base").value || "").trim();
    var key = ($("#ai-key").value || "").trim();
    var onPreset = $("#ai-presets .on");
    var preset = onPreset ? onPreset.dataset.preset : "custom";
    if (!base) { setAIStatus("先填 Base URL", "err"); return; }
    setAIStatus("正在获取模型列表…", "");
    var body = await api("/api/models", { method: "POST", body: JSON.stringify({ baseUrl: base, apiKey: key, preset: preset }) });
    if (!body) return;
    if (body.__status !== 200) { setAIStatus(body.message || "获取模型列表失败", "err"); return; }
    var models = body.models || [];
    if (!models.length) { setAIStatus("接口没有返回模型列表", "err"); return; }
    var wrap = $("#ai-model-wrap");
    if (wrap) {
      wrap.innerHTML = '<div class="tiny muted" style="margin:2px 0 6px">接口返回 ' + models.length + ' 个模型，选择后填入上方模型名：</div>' +
        ddHTML("ai-model-dd", ($("#ai-model").value || "").trim(), models.map(function (m) { return { v: m, label: m }; }));
    }
    setAIStatus("已获取 " + models.length + " 个模型", "ok");
  }

  /* ---------- 设置保存 ----------
   * 弹窗底部「应用」「保存」共用 saveAI(opts)，不另起第二套保存逻辑：
   *   应用：写服务端，留在弹窗内，成功 toast「已应用」；
   *   保存：写服务端，成功后关闭弹窗；
   * 失败都留在弹窗里，错误显示在 AI / 批改行为区块的状态位（setAIStatus 同时更新两处）。
   * 「取消」、X、遮罩、ESC 都走 closeModal()：有未保存改动时第一次只提示、不关闭。
   */
  function settingsModalOpen() {
    var root = $("#overlay");
    return !!(root && root.dataset.open && $(".modal--settings", root));
  }

  /* 并行识别 / 并行批改的并发校验：返回第一个被阻止的字段，规则在 limits.js。 */
  function concBlocked(baseUrl, preset) {
    var checks = [
      { id: "ocr-conc", value: ($("#ocr-conc") || {}).value, fallback: S.ocrConc || 10, activity: "ocr" },
      { id: "grade-conc", value: ($("#grade-conc") || {}).value, fallback: S.gradeConc || 10, activity: "grade" }
    ];
    for (var i = 0; i < checks.length; i++) {
      var check = checks[i];
      var conc = LIMITS.concState
        ? LIMITS.concState({ value: check.value == null ? check.fallback : check.value, baseUrl: baseUrl, preset: preset, activity: check.activity })
        : null;
      if (conc && conc.blocked) {
        return { id: check.id, notice: conc.notices[0].text };
      }
    }
    return null;
  }

  function reportConcBlocked(blocked) {
    toast(blocked.notice, "无法保存配置", { type: "error" });
    var concSec = $("#set-sec-behavior");
    if (concSec) { try { concSec.scrollIntoView({ block: "center" }); } catch (e) { } }
    var concInput = $("#" + blocked.id);
    if (concInput) { concInput.setAttribute("aria-invalid", "true"); concInput.focus(); }
  }

  async function saveAI(opts) {
    opts = opts || {};
    // 思考强度选择器任一缺失（旧缓存页面、设置弹窗未挂载）时必须中止，
    // 否则会像以前那样静默提交旧值：界面显示「已保存」，服务端其实没变。
    var reasoning = SETTINGS_SAVE.readReasoning ? SETTINGS_SAVE.readReasoning($) : null;
    if (!reasoning) {
      setAIStatus(SETTINGS_SAVE.MISSING_UI_MSG || "界面未加载完成，请刷新页面后重试", "err");
      return false;
    }
    var base = ($("#ai-base").value || "").trim();
    var model = ($("#ai-model").value || "").trim();
    var key = ($("#ai-key").value || "").trim();
    var onPreset = $("#ai-presets .on");
    var preset = onPreset ? onPreset.dataset.preset : "custom";
    if (!base || !model) {
      setAIStatus("Base URL 与模型名都要填", "err");
      return false;
    }
    // 并行识别 / 并行批改超过 DeepSeek 官方并发上限时都不允许保存。
    var blocked = concBlocked(base, preset);
    if (blocked) { reportConcBlocked(blocked); return false; }
    var payload = { baseUrl: base, model: model, apiKey: key, preset: preset };
    // 思考强度跟随这次保存一起提交，复用同一个接口。
    // 上面的缺失检查已保证两个选择器存在，这里不再用「取到就带，取不到就不带」。
    payload.reasoning = { ocr: reasoning.ocr, grade: reasoning.grade };
    var body = await api("/api/ai-config", { method: "POST", body: JSON.stringify(payload) });
    if (!body) {
      setAIStatus("网络异常，保存失败", "err");
      toast("网络异常，保存失败", "保存失败", { type: "error" });
      return false;
    }
    if (body.__status !== 200) {
      var errMsg = body.message || "保存失败";
      setAIStatus(errMsg, "err");
      toast(errMsg, "保存失败", { type: "error" });
      return false;
    }
    S.ai = body;
    // 以服务端返回值为准回填两个选择器，并同步 S.ai.reasoning 这份缓存：
    // 即使提交时读到的字段有异常，保存后显示的也是服务端真实状态。
    var applied = SETTINGS_SAVE.applyReasoning ? SETTINGS_SAVE.applyReasoning($, body.reasoning) : null;
    if (applied) S.ai.reasoning = applied;
    // 配置变了，上次的连接测试结论不再可信；保存成功视为可用，可再点“测试连接”复核。
    setAITest("");
    renderTopbar();
    var k = $("#ai-key");
    if (k) { k.value = ""; k.placeholder = S.ai.hasKey ? "已保存 " + (S.ai.maskedKey || "••••") + "，留空不修改" : "粘贴密钥"; }
    // 本次改动已经落盘（密钥框也已清空），重置未保存基线；
    // 之后关闭弹窗不会再触发「有未保存的改动」。
    if (settingsTracker) settingsTracker.refresh();
    setAIStatus("已保存 · " + S.ai.model, "ok");
    if (opts.close) {
      toast("已保存", "", { type: "ok" });
      closeModal(true);
    } else {
      toast("已应用", "", { type: "ok" });
      fetchModels();
    }
    return true;
  }

  async function testAI() {
    var base = ($("#ai-base").value || "").trim();
    var model = ($("#ai-model").value || "").trim();
    var key = ($("#ai-key").value || "").trim();
    var onPreset = $("#ai-presets .on");
    var preset = onPreset ? onPreset.dataset.preset : "custom";
    if (!base || !model) { setAIStatus("先填 Base URL 与模型名", "err"); return; }
    setAIStatus("正在连接…", "");
    var body = await api("/api/ai-test", { method: "POST", body: JSON.stringify({ baseUrl: base, model: model, apiKey: key, preset: preset }) });
    if (!body) return;
    if (body.__status === 200 && body.ok) {
      setAITest("ok", { model: body.model, latencyMs: body.latencyMs });
      setAIStatus("连接成功 · " + body.model + " · " + body.latencyMs + "ms", "ok");
      fetchModels();
    } else {
      setAITest("fail", { message: body.message || "未知错误" });
      setAIStatus("连接失败：" + (body.message || "未知错误"), "err");
    }
  }

  function setAIStatus(text, cls) {
    // AI 区块与「批改行为」区块各有一个状态位：两处都更新，错误不会只在看不见的区块里。
    var els = $$(".ai-status");
    if (!els.length) return;
    els.forEach(function (el) {
      el.textContent = text;
      el.className = "ai-status" + (cls ? " " + cls : "");
    });
  }

  /* ---------- 设置弹窗：AI 连接状态摘要（供 batch.js 首次渲染与这里刷新共用） ---------- */
  function aiTestInfoText(state, info) {
    info = info || {};
    if (state === "ok") {
      var m = String(info.model || (S.ai && S.ai.model) || "").trim();
      var ms = Number(info.latencyMs) || 0;
      return (m + (ms ? " · " + ms + "ms" : "")).slice(0, 120);
    }
    return String(info.message || "").replace(/\s+/g, " ").trim().slice(0, 120);
  }
  function testTimeText(ts) {
    var d = new Date(Number(ts) || 0);
    if (!ts || isNaN(d.getTime())) return "";
    var now = new Date();
    var hm = pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return "今天 " + hm;
    return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + hm;
  }
  function aiSettingsState() {
    var c = S.ai || {};
    var source = c.source === "user" ? "本账号配置" : c.source === "env" ? "服务端环境变量" : "未配置";
    var state, label;
    if (!c.configured) { state = "none"; label = "未配置"; }
    else if (S.aiTest === "ok") { state = "ok"; label = "测试通过"; }
    else if (S.aiTest === "fail") { state = "fail"; label = "测试失败"; }
    else { state = "untested"; label = "已配置 · 未测试"; }
    var meta = c.configured
      ? ((c.model || "未填模型名") + " · " + (c.baseUrl || "未填 Base URL") + " · " + source)
      : "";
    var lastTest;
    if (S.aiTestAt && S.aiTest) {
      lastTest = (S.aiTest === "ok" ? "最近测试通过" : "最近测试失败") + " · " +
        testTimeText(S.aiTestAt) + (S.aiTestInfo ? " · " + S.aiTestInfo : "");
    } else if (c.configured) {
      lastTest = "还没有测试过。";
    } else {
      lastTest = "还没有配置。";
    }
    return { state: state, label: label, meta: meta, lastTest: lastTest, source: source };
  }
  /** 设置弹窗开着时只改状态区文本，不重绘弹窗，也不影响已输入的表单值。 */
  function paintAISettings() {
    var box = $("#set-ai-state");
    if (!box) return;
    var v = aiSettingsState();
    box.dataset.state = v.state;
    var label = $("#set-ai-state-label");
    if (label) label.textContent = v.label;
    var meta = $("#set-ai-state-meta");
    if (meta) meta.textContent = v.meta;
    var last = $("#ai-last-test");
    if (last) { last.textContent = v.lastTest; last.dataset.state = v.state; }
    var dot = $("#set-nav-ai-dot");
    if (dot) dot.dataset.state = v.state;
  }

  /* ---------- score ---------- */
  /**
   * 记录人工调分（原 AI 分 / 人工分 / 时间）。改回 AI 分时删掉该维记录；
   * 全部改回后删除整条 adjust —— 旧数据没有 adjust 字段时视为未调整。
   */
  function recordScoreAdjust(sub, k, aiValue, manualValue) {
    var ai = Number(aiValue), manual = Number(manualValue);
    if (!sub || !isFinite(ai) || !isFinite(manual)) return false;
    if (!sub.adjust || typeof sub.adjust !== "object") sub.adjust = { at: "", dims: {} };
    if (!sub.adjust.dims || typeof sub.adjust.dims !== "object") sub.adjust.dims = {};
    var cur = sub.adjust.dims[k];
    if (cur && isFinite(Number(cur.ai))) ai = Number(cur.ai); // 保留最初的 AI 分
    if (manual === ai) delete sub.adjust.dims[k];
    else sub.adjust.dims[k] = { ai: ai, manual: manual };
    if (Object.keys(sub.adjust.dims).length) {
      sub.adjust.at = new Date().toISOString();
      return true;
    }
    delete sub.adjust;
    return false;
  }
  /** 不整页重绘（避免输入框失焦）地把「已人工调整」标记与作业级偏差同步到详情页。 */
  function refreshAdjustUI(sub) {
    var view = $("#view");
    if (!view || !sub) return;
    var info = E.adjustInfo(sub);
    var tag = $("[data-adjust-tag]", view);
    if (tag) tag.hidden = !info;
    var chip = $("[data-adjust-flag]", view);
    if (chip) {
      chip.hidden = !info;
      if (info) chip.title = "已人工调整：" + info.text + (info.atText ? " · " + info.atText : "");
      else chip.removeAttribute("title");
    }
    var note = $("[data-adjust-note]", view);
    if (note) {
      if (info) {
        note.hidden = false;
        note.textContent = "已人工调整：" + info.text + (info.atText ? " · " + info.atText : "") + " · 以教师人工分为准。";
      } else {
        note.hidden = true;
        note.textContent = "";
      }
    }
    DESK.rubric.forEach(function (r) {
      var row = view.querySelector('.score-row[data-k="' + r.key + '"]');
      if (!row) return;
      var mark = $("[data-adjust-mark]", row);
      var d = info ? info.dims.filter(function (x) { return x.key === r.key; })[0] : null;
      if (mark) {
        mark.hidden = !d;
        mark.title = d ? "人工调整：AI " + d.ai + " → 人工 " + d.manual : "";
      }
      row.classList.toggle("is-adjusted", !!d);
    });
    var panel = $("[data-adjust-bias]", view);
    if (!panel) return;
    var found = findSubGlobal(sub.id);
    if (!found) return;
    var bias = E.adjustStats(found.a.submissions);
    panel.hidden = !bias;
    var body = $("[data-adjust-bias-body]", panel);
    var count = $("[data-adjust-bias-count]", panel);
    if (body) body.innerHTML = bias ? E.adjustBiasHTML(found.a.submissions) : "";
    if (count) count.textContent = bias ? bias.n + " 份有调整" : "";
  }
  function changeScore(k, d) {
    var found = findSubGlobal(S.route.sid);
    if (!found || !found.sub.scores) return;
    var max = DESK.rubric.filter(function (r) { return r.key === k; })[0].max;
    var prev = Number(found.sub.scores[k]) || 0;
    var v = Math.max(0, Math.min(max, prev + d));
    found.sub.scores[k] = v;
    recordScoreAdjust(found.sub, k, prev, v);
    var input = $('.stepper input[data-k="' + k + '"]');
    if (input) input.value = v;
    refreshTotal(found.sub);
    refreshAdjustUI(found.sub);
    if (found.sub.custom) saveCustom(); else saveStates();
  }
  function refreshTotal(sub) {
    var t = total(sub), band = E.bandOf(t);
    var T = $("[data-total]"), B = $("[data-band]"), N = $("[data-bandnote]");
    if (T) T.textContent = t;
    if (B) { B.textContent = band.name; B.className = "band band--" + band.id; }
    if (N) N.textContent = band.range ? band.name + " " + band.range + " · " + band.note : "未达档";
  }

  /* ---------- PDF ---------- */
  async function paintPDF(html, pdf, first) {
    var stage = document.createElement("div");
    stage.className = "pdf-stage";
    stage.innerHTML = html;
    document.body.appendChild(stage);
    try {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      await sleep(50);
      var target = stage.querySelector(".pdf-root");
      var rect = target.getBoundingClientRect();
      var marks = [];
      Array.prototype.forEach.call(target.querySelectorAll(".rsec, .rhead"), function (el) {
        marks.push({ y: (el.getBoundingClientRect().top - rect.top), force: false });
      });
      var scale = Math.min(2, 12000 / Math.max(1, target.scrollHeight));
      scale = Math.max(1, scale);
      var canvas = await html2canvas(target, { scale: scale, backgroundColor: "#ffffff", logging: false, useCORS: true });
      var pagePx = Math.round(canvas.width * 842 / 595);
      var y = 0;
      while (y < canvas.height - 2) {
        var limit = Math.min(y + pagePx, canvas.height);
        var cand = marks.filter(function (m) { return m.y > y + pagePx * 0.45 && m.y <= limit; }).sort(function (x, z) { return z.y - x.y; })[0];
        var cut = cand ? cand.y : limit;
        if (cut - y < 40) cut = limit;
        var h = Math.min(cut - y, canvas.height - y);
        var pc = document.createElement("canvas");
        pc.width = canvas.width;
        pc.height = Math.round(h);
        var ctx = pc.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, pc.width, pc.height);
        ctx.drawImage(canvas, 0, -y);
        var data = pc.toDataURL("image/jpeg", 0.93);
        if (!first) pdf.addPage();
        pdf.addImage(data, "JPEG", 0, 0, 595.28, h * 595.28 / canvas.width);
        first = false;
        y += h;
      }
      return first;
    } finally {
      stage.remove();
    }
  }

  var PDF_CSS_CACHE = "";
  /**
   * 生成送进 /api/pdf 的独立 HTML。
   * opts.tight = true 时给 .pdf-root 追加 .pdf-tight（更紧的行距档位），
   * 用于第一次导出发现超过 2 页时自动收紧再试一次。
   */
  async function buildPdfHTML(kind, subs, opts) {
    opts = opts || {};
    if (!PDF_CSS_CACHE) {
      var collected = "";
      try {
        Array.prototype.forEach.call(document.styleSheets, function (sheet) {
          try {
            Array.prototype.forEach.call(sheet.cssRules, function (rule) { collected += rule.cssText + "\n"; });
          } catch (e) { }
        });
      } catch (e) { }
      if (collected.length > 1000) PDF_CSS_CACHE = collected;
    }
    if (!PDF_CSS_CACHE) {
      try {
        var resp = await fetch("/assets/app.css", { credentials: "same-origin" });
        if (resp.ok) PDF_CSS_CACHE = await resp.text();
        else logEvent("pdf.css", { status: resp.status });
      } catch (e) { logEvent("pdf.css", { error: e.message }); }
    }
    if (!PDF_CSS_CACHE) throw new Error("读取 PDF 样式失败");
    var fragment = E.pdfHTML(kind, subs);
    var rootCls = "pdf-root" + (kind === "class" ? " pdf-class" : "") + (opts.tight ? " pdf-tight" : "");
    fragment = fragment.replace('<div class="pdf-root">', '<div class="' + rootCls + '">');
    var printCss = [
      "html,body{margin:0!important;background:#fff!important;width:auto!important}",
      "body{width:794px;margin:0 auto!important}",
      ".pdf-stage{position:static!important;left:auto!important;top:auto!important;width:auto!important;z-index:auto!important;background:#fff!important}",
      ".pdf-root{width:794px!important;margin:0 auto!important;box-shadow:none!important}",
      ".pdf-root .report{padding:0 0 3mm!important; max-width:none!important}",
      ".pdf-cover{padding:0 0 8mm!important}",
      ".pdf-class .pdf-cover{break-after:page;page-break-after:always}",
      ".pdf-class .report{break-before:page;page-break-before:always}",
      ".pdf-root .rhead{break-after:avoid}",
      ".pdf-root .pdf-score,.pdf-root .pdf-id{break-after:avoid; break-inside:avoid}",
      ".pdf-root .pdf-dims-tbl tr,.pdf-root .rnotes > li{break-inside:avoid}",
      ".pdf-root .rsub-h{break-after:avoid}",
      ".pdf-root .rsec{break-inside:auto}",
      ".pdf-root .rsec>h4{break-after:avoid}",
      ".pdf-root .answers,.pdf-root .rcard{break-inside:avoid}",
      ".pdf-root .rsec p{orphans:3;widows:3}",
      "@page{size:A4;margin:13mm 12mm 13mm}",
      "@media print{html,body{width:auto!important}.pdf-root{width:auto!important}.pdf-stage{width:auto!important}.pdf-root .report{padding:0 0 3mm!important}.pdf-cover{padding:0 0 8mm!important}}"
    ].join("\n");
    return '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><title>' +
      "Grading Desk" + '</title><style>' + PDF_CSS_CACHE + "\n" + printCss +
      '</style></head><body><div class="pdf-stage">' + fragment + "</div></body></html>";
  }

  async function exportPDF(kind, one) {
    var a = currentAssignment();
    var subs = kind === "class" ? a.submissions : [one];
    var done = subs.filter(function (s) { return s.status === "done"; });
    if (!done.length) { toast("还没有已批改的作文", "", { type: "warn" }); return; }
    toast("正在生成可复制文字的 PDF…", "", { type: "info" });
    /* 目标版面：单份报告控制在 2 面以内。
       1) 先按常规行距渲染一次；
       2) 服务端在响应头 X-Pdf-Pages 回传实际页数；
       3) 超过 2 面且只差一点时，自动切到更紧的行距（.pdf-tight）重渲一次；
       4) 最后按页数给出明确提示（≤1 面 / 2 面 / >2 面）。
       全班报告每份单独起页，页数天然多，不做压缩与提示。 */
    var isClass = kind === "class";
    var pdfName = fileSafe(a.title + (isClass ? "-全班报告" : "-" + done[0].name));
    try {
      var list = isClass ? done : [done[0]];
      var htmlKind = isClass ? "class" : "student";
      var html = await buildPdfHTML(htmlKind, list);
      var out = await postPdf(html, pdfName);
      var pages = out.pages;

      /* 单份报告超过 2 面：换更紧的行距再渲一次，并采用确实更少的那份。
         只做一轮（再多轮收益很小，反而拖慢导出）；仍然超出时由提示如实告知。 */
      if (!isClass && pages > 2) {
        var beforePages = pages;
        var htmlTight = await buildPdfHTML(htmlKind, list, { tight: true });
        var outTight = await postPdf(htmlTight, pdfName);
        if (outTight.pages && outTight.pages < beforePages) {
          out = outTight;
          pages = outTight.pages;
          logEvent("pdf.tight", { from: beforePages, to: outTight.pages });
        }
      }

      saveBlob(out.blob, pdfName + ".pdf");
      reportPdfPages(isClass, done, pages);
    } catch (e) {
      toast("PDF 生成失败：" + (e.message || "未知错误"), "导出失败", { type: "error" });
    }
  }

  /* POST /api/pdf，返回 { blob, pages }。pages 取自响应头，读不到时为 0（未知）。 */
  async function postPdf(html, name) {
    var resp = await fetch("/api/pdf", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html: html, name: name })
    });
    if (!resp.ok) {
      var msg = "PDF 生成失败";
      try { var err = await resp.json(); msg = err.message || msg; } catch (e) { }
      throw new Error(msg);
    }
    var pages = Number(resp.headers.get("X-Pdf-Pages"));
    var blob = await resp.blob();
    if (!blob.size) throw new Error("PDF 为空");
    return { blob: blob, pages: Number.isFinite(pages) ? pages : 0 };
  }

  function saveBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
  }

  /* 按页数给提示：2 面为理想、>2 面提示仍偏多；
     单份只有 1 面是正常结果（内容少的作文就是这样），不给警告色，按成功静默处理。
     全班报告每份单独起页，只报告总数。 */
  function reportPdfPages(isClass, done, pages) {
    if (isClass) {
      toast(pages
        ? "PDF 已生成：" + done.length + " 份 · 共 " + pages + " 面（文字可复制）"
        : "PDF 已生成（文字可复制）", "", { type: "ok" });
      return;
    }
    if (!pages) { toast("PDF 已生成（文字可复制）", "", { type: "ok" }); return; }
    if (pages <= 1) {
      toast("PDF 已生成（文字可复制）", "", { type: "ok" });
    } else if (pages === 2) {
      toast("PDF 已生成：2 面（版面合适，文字可复制）", "页数合适", { type: "ok" });
    } else {
      toast("PDF 已生成，但仍有 " + pages + " 面（已按最紧行距排版）。可减少批注条数或精简总评",
        "页数偏多", { type: "warn" });
    }
  }

  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }
  function exportOneMD() {
    var found = findSubGlobal(S.route.sid);
    if (!found || found.sub.status !== "done") { toast("先批改再导出", "", { type: "warn" }); return; }
    E.setAssignment(found.a);
    download(fileSafe(found.sub.name + "-" + found.sub.no + "-作文批改报告") + ".md", E.mdStudent(found.sub));
    toast("已导出 Markdown", "", { type: "ok" });
  }
  function exportAllMD() {
    var a = currentAssignment(); E.setAssignment(a);
    download(fileSafe(a.title + "-教学教研与反馈报告") + ".md", E.mdAll(a.submissions));
    toast("已导出 Markdown", "", { type: "ok" });
  }
  function exportHTML() {
    var a = currentAssignment(); E.setAssignment(a);
    download(fileSafe(a.title + "-全班作文批改报告合集") + ".html", E.standaloneHTML(a.submissions), "text/html;charset=utf-8");
    toast("已导出 HTML", "", { type: "ok" });
  }

  /* ---------- menus ---------- */
  function toggleMenu(el, html) {
    var wrap = el.closest(".menu-wrap");
    if (!wrap) return;
    var old = $(".menu", wrap);
    if (old) { old.remove(); return; }
    var m = document.createElement("div");
    m.className = "menu";
    m.innerHTML = html;
    wrap.appendChild(m);
    setTimeout(function () { document.addEventListener("click", hideMenuOnce); }, 0);
  }
  function hideMenuOnce(e) { if (!e.target.closest(".menu-wrap")) hideMenu(); }
  function hideMenu() { $$(".menu").forEach(function (m) { m.remove(); }); document.removeEventListener("click", hideMenuOnce); }
  function exportMenu(el) {
    toggleMenu(el,
      '<button data-act="load-md">导出教学报告 .md</button>' +
      '<button data-act="load-html">导出全班报告 .html</button>' +
      '<button data-act="export-pdf-class">导出班级 PDF</button>');
  }
  function userMenu(el) {
    var html = S.user
      ? '<div class="user-card"><b>' + esc(S.user.name || S.user.username) + "</b><span>" + esc(S.user.username) + ' · 已登录</span></div><button data-act="open-help">使用帮助</button><button data-act="logout">退出登录</button>'
      : '<div class="user-card"><b>本地预览</b><span>未连接服务端</span></div><button data-act="open-help">使用帮助</button>';
    toggleMenu(el, html);
  }

  function removeAnnotation(sub, n) {
    var list = E.annotationsOf(sub);
    var a = list.filter(function (x) { return x.n === n; })[0];
    if (!a) return;
    var segs = sub.essay.paras[a.para];
    var idx = segs.indexOf(a.seg);
    if (idx < 0) return;
    var out = [];
    for (var i = 0; i < segs.length; i++) {
      if (i === idx) { out.push(a.seg.t); continue; }
      var x = segs[i];
      if (typeof x === "string" && typeof out[out.length - 1] === "string") out[out.length - 1] += x;
      else out.push(x);
    }
    sub.essay.paras[a.para] = out;
  }

  function showLightbox(src, title) {
    var lb = document.getElementById("lightbox");
    if (!lb) {
      lb = document.createElement("div");
      lb.id = "lightbox";
      lb.className = "lightbox";
      lb.innerHTML = '<button class="lightbox-close" aria-label="关闭">×</button><div class="lightbox-inner"><img alt="原图"></div>';
      document.body.appendChild(lb);
      lb.addEventListener("click", function (e) {
        if (e.target === lb || e.target.closest(".lightbox-close")) hideLightbox();
      });
    }
    var img = lb.querySelector("img");
    img.src = src;
    img.alt = title || "原图";
    lb.classList.add("on");
  }
  function hideLightbox() {
    var lb = document.getElementById("lightbox");
    if (lb) lb.classList.remove("on");
  }

  /* ---------- actions ---------- */
  async function act(name, el) {
    switch (name) {
      case "open": if (el.dataset.id) location.hash = "#/s/" + el.dataset.id; break;
      case "student": if (el.dataset.key) location.hash = "#/student/" + encodeURIComponent(el.dataset.key); break;
      case "back": location.hash = S.assignmentId ? "#/a/" + S.assignmentId : "#/"; break;
      case "tab": S.tab = el.dataset.tab; render(); break;
      case "desk-tab": S.deskTab = el.dataset.tab; render(); break;
      case "usage-range": S.usageRange = el.dataset.range || "day"; writeLS("desk.usageRange", S.usageRange); render(); break;
      case "chart-range": S.chartRange = Number(el.dataset.range) || 0; writeLS("desk.chartRange", String(S.chartRange)); render(); break;
      case "sub-sort":
        S.subSort = S.subSort === "score-desc" ? "score-asc" : S.subSort === "score-asc" ? "" : "score-desc";
        writeLS("desk.subSort", S.subSort);
        render();
        break;
      case "dd-toggle": {
        if (ddActive && ddActive.btn === el) closeAllDD();
        else ddOpen(el);
        break;
      }
      case "dd-pick": {
        var ddId = el.dataset.dd, ddVal = el.dataset.value || "";
        closeAllDD();
        var bm = ddId.match(/^b-class-(\d+)$/);
        if (bm) {
          var bCls = ddVal;
          if (bCls === "__new__") {
            var bn = window.prompt("新班级名称（如：九年级（5）班）");
            if (!bn || !bn.trim()) return;
            addExtraClass(bn.trim());
            bCls = bn.trim();
          }
          var bHidden = $("#b-cls-" + bm[1]);
          if (bHidden) bHidden.value = bCls;
          setClassValue("b-cls-" + bm[1], ddId, bCls, String(el.textContent || "").trim());
          return;
        }
        if (ddId === "student-class-dd") {
          var targetCls = ddVal;
          if (targetCls === "__new__") {
            var nn = window.prompt("新班级名称（如：九年级（5）班）");
            if (!nn || !nn.trim()) return;
            addExtraClass(nn.trim());
            targetCls = nn.trim();
          }
          if (!targetCls) return;
          var st = studentIndex()[S.route.key];
          if (!st) return;
          var rosterEntry = S.roster.filter(function (r) {
            return r.name === st.name && (!r.no || !st.no || String(r.no) === String(st.no));
          })[0];
          addRoster({ id: rosterEntry && rosterEntry.id, name: st.name, no: st.no, class: targetCls }).then(function () {
            refreshClasses(); saveCustom(); saveStates();
            location.hash = "#/student/" + encodeURIComponent(st.name + "|" + targetCls);
            toast("班级已更新", "", { type: "ok" });
          });
          return;
        }
        var classMap = { "na-class": "na-cls", "ea-class": "ea-cls", "as-class": "as-class-hidden", "sub-class": "sub-cls" };
        if (classMap[ddId]) {
          if (ddVal === "__new__") {
            var newName = window.prompt("新班级名称（如：九年级（5）班）");
            if (!newName || !newName.trim()) return;
            addExtraClass(newName.trim());
            ddVal = newName.trim();
          }
          setClassValue(classMap[ddId], ddId, ddVal, String(el.textContent || "").trim());
          if (ddId === "na-class") S.newAssignmentClass = ddVal;
          return;
        }
        if (ddId === "ai-model-dd") { var mi = $("#ai-model"); if (mi) mi.value = ddVal; return; }
        if (ddId === "desk-class") { S.deskClassFilter = ddVal; render(); }
        else if (ddId === "class-filter") { S.classFilter = ddVal; render(); }
        else if (ddId === "student-sort") { S.studentSort = ddVal; writeLS("desk.studentSort", ddVal); render(); }
        else if (ddId === "report-assign") { S.assignmentId = ddVal; writeLS("desk.assign", ddVal); render(); }
        break;
      }
      case "view-scan":
      case "view-image":
        showLightbox(el.dataset.src, name === "view-scan" ? "原始扫描件" : "原图");
        break;
      case "upload": uploadModal(); syncAIGateLabels(); break;
      case "new-assignment": newAssignmentModal(); break;
      case "delete-assignment": {
        var da = currentAssignment();
        if (!da) break;
        var daHtml = '<div class="mhead"><div><h3>删除整个题目？</h3><p>' + esc(da.title) + ' · ' + esc(da.cls) + '。会同时移除这份题目的所有提交。</p></div><button class="iconbtn" data-close>' + ICON.close + '</button></div>' +
          '<div class="mfoot"><span class="hint">不会影响其他题目</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button><button class="btn btn--danger" data-act="delete-assignment-confirm">删除题目</button></div>';
        openModal(daHtml, "modal--confirm");
        break;
      }
      case "delete-assignment-confirm": {
        var da2 = currentAssignment();
        if (!da2) break;
        S.deletedAssignments[da2.id] = 1;
        persist("deletedAssignments", S.deletedAssignments);
        S.assignments = S.assignments.filter(function (x) { return x.id !== da2.id; });
        if (S.lastJob && S.lastJob.assignmentId === da2.id) { S.lastJob = null; saveLastJob(); }
        delete S.prompts[da2.id];
        delete S.metaOverrides[da2.id];
        savePrompts();
        persist("meta", S.metaOverrides);
        if (da2.custom) saveAssignments();
        saveCustom();
        saveStates();
        closeModal();
        S.assignmentId = S.assignments[0] ? S.assignments[0].id : null;
        location.hash = "#/";
        toast("题目已删除", "", { type: "ok" });
        break;
      }
      case "new-topic-start": startNewAssignment(); break;
      case "new-topic-remove": {
        if (NEW_TOPIC.preview) URL.revokeObjectURL(NEW_TOPIC.preview);
        NEW_TOPIC.file = null; NEW_TOPIC.preview = "";
        var nti = $("#new-topic-img"); if (nti) nti.value = "";
        renderNewTopic();
        break;
      }
      case "manual-new": manualNewAssignment(); break;
      case "edit-assignment": editAssignmentModal(); break;
      case "edit-sub-meta": {
        var esm = findSubGlobal(el.dataset.id);
        if (esm) editSubMeta(esm.sub);
        break;
      }
      case "save-sub-meta": {
        var ssm = findSubGlobal(el.dataset.id);
        if (!ssm) break;
        var nm = ($("#sub-name").value || "").trim();
        var nno = ($("#sub-no").value || "").trim();
        var ncls = normalizeClass($("#sub-cls").value) || normalizeClass(ssm.a.cls);
        var addToRoster = $("#sub-add").checked;
        ssm.sub.no = nno;
        ssm.sub.cls = ncls;
        if (nm) {
          ssm.sub.name = nm;
          ssm.sub.anon = false;
        } else {
          ssm.sub.anon = true;
          ssm.sub.name = nextAnonName(ssm.a);
        }
        ssm.sub.needsReview = false;
        var knownMeta = rosterMatch(ssm.sub.name, nno, ncls);
        if (!ssm.sub.anon && (addToRoster || knownMeta)) {
          var re = S.roster.filter(function (r) {
            return r.name === ssm.sub.name && (!r.no || !nno || String(r.no) === nno);
          })[0];
          await addRoster({ id: re && re.id, name: ssm.sub.name, no: nno, class: ncls });
        }
        normalizeAnonNames();
        if (ssm.sub.custom) saveCustom(); else saveStates();
        closeModal(); render();
        toast("已保存", "", { type: "ok" });
        break;
      }
      case "topic-parse-edit": parseTopicEdit(); break;
      case "draft-edit-prompt": draftEditPrompt(); break;
      case "save-assignment": {
        var ea = currentAssignment();
        var t = ($("#ea-title").value || "").trim();
        var r = formatRequirement(($("#ea-req").value || "").trim());
        var cl = normalizeClass($("#ea-cls").value);
        var ps = ($("#ea-pts").value || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 4);
        var pp = ($("#ea-prompt").value || "").trim();
        if (!t) { toast("先填作文题目", "", { type: "warn" }); return; }
        ea.title = t;
        /* 空字符串 = 混合班级（不指定），允许把已有班级清空。 */
        ea.cls = cl;
        ea.requirement = r || ea.requirement;
        ea.points = normalizePoints(ps.length ? ps : ea.points.map(function (p) { return p.t; }));
        if (pp) S.prompts[ea.id] = pp; else delete S.prompts[ea.id];
        savePrompts();
        if (ea.custom) saveAssignments();
        saveMetaOverride(ea);
        ea.submissions.forEach(function (x) {
          if (x.essay) x.essay.title = t;
          if (!x.anon && !rosterMatch(x.name, x.no)) x.cls = ea.cls;
        });
        saveStates();
        E.setAssignment(ea);
        closeModal();
        render();
        toast("题目已保存", "", { type: "ok" });
        break;
      }
      case "add-student": addStudentModal(); break;
      case "create-student": {
        var nm = ($("#as-name").value || "").trim();
        if (!nm) { toast("先填姓名", "", { type: "warn" }); return; }
        await addRoster({ name: nm, no: ($("#as-no").value || "").trim(), class: ($("#as-class-hidden").value || "").trim() || "未分班" });
        closeModal(); render();
        toast("已加入学生名单", "", { type: "ok" });
        break;
      }
      case "create-assignment": {
        var title = ($("#na-title").value || "").trim();
        var req = formatRequirement(($("#na-req").value || "").trim());
        var ptxt = ($("#na-pts").value || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 4);
        var prompt = ($("#na-prompt").value || "").trim() || DESK.standardPrompt;
        var clsInput = normalizeClass($("#na-cls").value);
        if (!title) { toast("先填作文题目", "", { type: "warn" }); return; }
        var meta = {
          id: "a-" + Date.now().toString(36), custom: true,
          title: title, cls: clsInput,
          term: "", type: "", due: "",
          requirement: req || "按题目要求完成写作。",
          points: normalizePoints(ptxt.length ? ptxt : ["完成任务要求", "展开具体内容", "收束全文"])
        };
        saveAssignments();
        meta.submissions = [];
        S.assignments.push(meta);
        S.prompts[meta.id] = prompt;
        savePrompts();
        S.deskTab = "list";
        NEW_TOPIC.file = null; NEW_TOPIC.preview = "";
        S.assignmentId = meta.id;
        writeLS("desk.assign", meta.id);
        saveAssignments();
        closeModal();
        location.hash = "#/a/" + meta.id;
        render();
        toast("作业已创建", "", { type: "ok" });
        break;
      }
      case "topic-parse": parseTopicImage(); break;
      case "draft-new-prompt": draftPrompt(); break;
      case "draft-prompt": {
        if (!aiGate()) break;
        promptModal();
        setTimeout(function () { draftCurrentPrompt(); }, 120);
        break;
      }
      case "grade-all": gradeAll(); break;
      case "grade-one": gradeOne(el.dataset.id); break;
      case "regrade": gradeOne(el.dataset.id); break;
      case "delete-sub": {
        var del = findSubGlobal(el.dataset.id);
        if (!del) break;
        var delHtml = '<div class="mhead"><div><h3>删除整份作文？</h3><p>' + esc(del.sub.name) + ' · ' + esc(del.sub.no) + '。删除后不可恢复。</p></div><button class="iconbtn" data-close>' + ICON.close + '</button></div>' +
          '<div class="mfoot"><span class="hint">会从这份作业的提交列表里移除</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button>' +
          '<button class="btn btn--danger" data-act="delete-sub-confirm" data-id="' + esc(del.sub.id) + '">删除</button></div>';
        openModal(delHtml, "modal--confirm");
        break;
      }
      case "delete-sub-confirm": {
        var delc = findSubGlobal(el.dataset.id);
        if (!delc) break;
        markDeleted(delc.sub.id);
        delc.a.submissions = delc.a.submissions.filter(function (x) { return x.id !== delc.sub.id; });
        saveCustom(); saveStates();
        closeModal();
        location.hash = "#/a/" + delc.a.id;
        toast("已删除", "", { type: "ok" });
        break;
      }
      case "step": changeScore(el.dataset.k, Number(el.dataset.d)); break;
      case "cancel-grade": {
        var cg = findSubGlobal(el.dataset.id);
        if (!cg) break;
        var cgBusy = cg.sub.status === "grading" || cg.sub.status === "queued";
        openModal(
          '<div class="mhead"><div><h3>' + (cgBusy ? "取消这次批改？" : "这份不在批改中") + "</h3><p>" +
          (cgBusy
            ? "只停止本页的等待：已发出的请求结果会被丢弃。新提交回到「待批改」；重新批改的份恢复上一次的批改结果。服务端可能已经把这次批改跑完，再次批改会重新调用模型、再次消耗额度。"
            : "它已经完成或还没开始，不需要取消。") +
          "</p></div><button class=\"iconbtn\" data-close>" + ICON.close + "</button></div>" +
          '<div class="mfoot"><span class="hint">' + (cgBusy ? "并行批改时，本页后续排队也会停止；已经在批改的份会继续完成" : "") + '</span><span class="spacer"></span>' +
          '<button class="btn btn--ghost" data-close>' + (cgBusy ? "继续等待" : "知道了") + "</button>" +
          (cgBusy ? '<button class="btn btn--danger" data-act="cancel-grade-confirm" data-id="' + esc(cg.sub.id) + '">取消批改</button>' : "") +
          "</div>",
          "modal--confirm"
        );
        break;
      }
      case "cancel-grade-confirm": cancelGrade(el.dataset.id); closeModal(); break;
      case "to-report": S.tab = "report"; render(); toast("报告已按当前评分生成", "", { type: "ok" }); break;
      case "edit-note": {
        var ef = findSubGlobal(S.route.sid);
        if (!ef) break;
        var ea = E.annotationsOf(ef.sub).filter(function (x) { return x.n === Number(el.dataset.n); })[0];
        if (!ea) break;
        openModal('<div class="mhead"><div><h3>编辑批注</h3><p>' + esc(ea.text.slice(0, 70)) + '</p></div><button class="iconbtn" data-close>' + ICON.close + '</button></div>' +
          '<div class="mbody"><div class="ai-grid">' +
          '<div class="ai-row"><label>类型</label><input class="input" id="en-type" value="' + esc(ea.ty) + '"></div>' +
          '<div class="field"><span>批注</span><textarea class="input" id="en-note" style="min-height:90px">' + esc(ea.note) + '</textarea></div>' +
          '<div class="field"><span>改法 / 建议</span><textarea class="input" id="en-fix" style="min-height:64px">' + esc(ea.fix) + '</textarea></div>' +
          '</div></div><div class="mfoot"><span class="hint">只改这份习作的批注，不影响模型</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button><button class="btn btn--primary" data-act="save-note" data-n="' + ea.n + '">保存</button></div>', "modal--wide");
        break;
      }
      case "save-note": {
        var sf = findSubGlobal(S.route.sid);
        if (!sf) break;
        var sa = E.annotationsOf(sf.sub).filter(function (x) { return x.n === Number(el.dataset.n); })[0];
        if (!sa) break;
        sa.seg.ty = ($("#en-type").value || "").trim() || sa.seg.ty;
        sa.seg.note = ($("#en-note").value || "").trim();
        sa.seg.fix = ($("#en-fix").value || "").trim();
        if (sf.sub.custom) saveCustom(); else saveStates();
        closeModal(); render();
        toast("批注已更新", "", { type: "ok" });
        break;
      }
      case "delete-note": {
        var df = findSubGlobal(S.route.sid);
        if (!df) break;
        var da = E.annotationsOf(df.sub).filter(function (x) { return x.n === Number(el.dataset.n); })[0];
        if (!da) break;
        openModal('<div class="mhead"><div><h3>删除这条批注？</h3><p>' + esc(da.text.slice(0, 70)) + '</p></div><button class="iconbtn" data-close>' + ICON.close + '</button></div>' +
          '<div class="mfoot"><span class="hint">只删除标记，原文保留</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button><button class="btn btn--danger" data-act="delete-note-confirm" data-n="' + da.n + '">删除批注</button></div>', "modal--wide");
        break;
      }
      case "delete-note-confirm": {
        var xf = findSubGlobal(S.route.sid);
        if (!xf) break;
        removeAnnotation(xf.sub, Number(el.dataset.n));
        if (xf.sub.custom) saveCustom(); else saveStates();
        closeModal(); render();
        toast("批注已删除", "", { type: "ok" });
        break;
      }
      case "save-comment": {
        var found = findSubGlobal(S.route.sid);
        var ta = $("[data-comment]");
        if (found && ta) { found.sub.comment = ta.value; if (found.sub.custom) saveCustom(); else saveStates(); }
        toast("已保存", "", { type: "ok" });
        break;
      }
      case "edit-prompt": promptModal(); break;
      case "go-ai-settings": openAISettings(); break;
      case "settings": {
        // 上传弹窗里的「去配置」直接落到 AI 模型区块；顶部齿轮仍打开设置首页。
        if (el && el.closest && el.closest(".note-box")) openAISettings();
        else settingsModal();
        break;
      }
      case "theme":
        S.theme = effectiveTheme() === "dark" ? "light" : "dark";
        writeLS("desk.theme", S.theme);
        applyTheme();
        break;
      case "export-menu": exportMenu(el); break;
      case "user-menu": userMenu(el); break;
      case "open-help": hideMenu(); location.hash = "#/help"; break;
      case "logout": fetch("/api/logout", { method: "POST" }).finally(function () { location.replace("/login"); }); break;
      case "load-md": exportAllMD(); hideMenu(); break;
      case "load-html": exportHTML(); hideMenu(); break;
      case "export-pdf-class": exportPDF("class"); hideMenu(); break;
      case "export-pdf-one": {
        var f = findSubGlobal(S.route.sid);
        if (f) exportPDF("student", f.sub);
        break;
      }
      case "export-one-md": exportOneMD(); break;
      case "export-class-md": exportAllMD(); break;
      case "export-class-html": exportHTML(); break;
      case "regen": toast("摘要已重新计算", "", { type: "ok" }); render(); break;
      case "save-prompt": {
        var v = $("#prompt-text").value;
        if (v.trim().length < 20) { toast("提示词太短", "", { type: "warn" }); return; }
        S.prompts[S.assignmentId] = v;
        savePrompts();
        closeModal();
        render();
        toast("提示词已保存", "", { type: "ok" });
        break;
      }
      case "reset-prompt": $("#prompt-text").value = DESK.standardPrompt; break;
      case "open-usage": closeModal(true); location.hash = "#/usage"; break;
      case "export-logs": {
        var logBody = JSON.stringify({ exportedAt: new Date().toISOString(), user: S.user ? S.user.username : "local", logs: S.logs }, null, 2);
        download("grading-desk-logs-" + new Date().toISOString().slice(0, 10) + ".json", logBody);
        toast("客户端日志已导出", "", { type: "ok" });
        break;
      }
      case "clear-logs": S.logs = []; persist("logs", [], { sync: false }); toast("客户端日志已清空", "", { type: "ok" }); break;
      case "reset-usage":
        S.usage = { calls: 0, input: 0, output: 0, cost: 0, byModel: {}, events: [] };
        saveUsage();
        closeModal(); render();
        toast("用量统计已重置", "", { type: "ok" });
        break;
      case "reset-demo":
        S.metaOverrides = {};
        S.deleted = {};
        S.deletedAssignments = {};
        S.lastJob = null;
        saveLastJob();
        // 批量清缓存：只写本地，跟在这条路径末尾统一 queueSync(50)。
        persist("meta", {}, { sync: false });
        persist("deleted", null, { sync: false });
        persist("deletedAssignments", null, { sync: false });
        persist("custom", null, { sync: false });
        persist("assignments", null, { sync: false });
        persist("prompts", null, { sync: false });
        persist("states", null, { sync: false });
        S.assignments = clone(DESK.assignments);
        S.prompts = {};
        S.assignmentId = S.assignments[0].id;
        queueSync(50);
        closeModal();
        render();
        toast("已重置为演示数据", "", { type: "ok" });
        break;
      case "clear-custom":
        S.assignments.forEach(function (a) { a.submissions = a.submissions.filter(function (s) { return !s.custom; }); });
        persist("custom", null, { sync: false });
        queueSync(50);
        closeModal(); render();
        toast("已清除上传的习作", "", { type: "ok" });
        break;
      case "ai-test": testAI(); break;
      case "ai-models": fetchModels(); break;
      /* 底部「应用」与「保存」共用同一个 saveAI；只有保存成功后关闭弹窗。 */
      case "settings-apply": saveAI(); break;
      case "settings-save": saveAI({ close: true }); break;
      case "settings-cancel": closeModal(); break;
      case "ai-clear": {
        var body = await api("/api/ai-config", { method: "DELETE" });
        if (!body) return;
        if (body.__status === 200) { S.ai = body; setAITest(""); closeModal(true); renderTopbar(); syncAIGateLabels(); toast("已清除本账号配置", "", { type: "ok" }); }
        break;
      }
      case "ocr-start": ocrStart(); break;
      case "confirm-batch": confirmBatch(); break;
      case "do-upload": doUpload(); break;
      case "confirm-ocr": confirmOCR(); break;
      case "add-to-roster": {
        var idx = studentIndex();
        var st = idx[el.dataset.key];
        if (!st) return;
        await addRoster({ name: st.name, no: st.no, class: st.cls });
        render(); toast("已加入名单", "", { type: "ok" });
        break;
      }
      case "remove-from-roster": openRemoveRosterModal(el.dataset.id); break;
      case "remove-from-roster-confirm": await removeFromRoster(el.dataset.id); break;
      default: break;
    }
  }

  /* ---------- events ---------- */
  document.addEventListener("click", function (e) {
    if (e.target.closest("[data-close]")) { closeModal(); return; }
    var actEl = e.target.closest("[data-act]");
    if (actEl) {
      if (actEl.tagName === "A") e.preventDefault();
      act(actEl.dataset.act, actEl);
      return;
    }
    var mk = e.target.closest(".mk[data-an]");
    if (mk) { showPop(mk); return; }
    var note = e.target.closest(".note[data-an]");
    if (note) {
      var n = note.dataset.an;
      $$(".note").forEach(function (x) { x.classList.toggle("active", x === note); });
      var mark = $('.mk[data-an="' + n + '"]');
      if (mark) {
        mark.scrollIntoView({ behavior: "smooth", block: "center" });
        mark.style.boxShadow = "0 0 0 3px var(--accent-soft)";
        setTimeout(function () { mark.style.boxShadow = ""; }, 1200);
      }
      return;
    }
    var preset = e.target.closest(".ai-preset");
    if (preset) {
      $$(".ai-preset").forEach(function (b) { b.classList.toggle("on", b === preset); });
      if (preset.dataset.base) $("#ai-base").value = preset.dataset.base;
      if (preset.dataset.model) $("#ai-model").value = preset.dataset.model;
      return;
    }
    var seg = e.target.closest("#up-mode button");
    if (seg) {
      $$("#up-mode button").forEach(function (b) { b.classList.toggle("on", b === seg); });
      $$("[data-pane]").forEach(function (p) { p.hidden = p.dataset.pane !== seg.dataset.mode; });
      syncUploadFooter();
      syncAIGateLabels();
      return;
    }
    var rfi = e.target.closest("[data-rm-file]");
    if (rfi) { S.upFiles.splice(Number(rfi.dataset.rmFile), 1); renderFileList(); return; }
    var rmi = e.target.closest("[data-rm-img]");
    if (rmi) { S.upImages.splice(Number(rmi.dataset.rmImg), 1); renderThumbs(); return; }
  });

  document.addEventListener("change", function (e) {
    if (e.target.id === "filein") { readFiles(e.target.files); e.target.value = ""; }
    if (e.target.id === "imgin") { readImages(e.target.files); e.target.value = ""; }
    if (e.target.id === "topic-img") parseTopicImage();
    if (e.target.id === "topic-img-edit") parseTopicEdit();
    if (e.target.id === "new-topic-img") newTopicSelected();
    if (e.target.name === "theme") { S.theme = e.target.value; writeLS("desk.theme", S.theme); applyTheme(); }
    if (e.target.id === "show-elo") {
      S.showElo = e.target.checked;
      writeLS("desk.showElo", S.showElo ? "1" : "0");
      render();
      toast(S.showElo ? "已显示等级分" : "已隐藏等级分（后台仍计算）", "", { type: "info" });
    }
    if (e.target.id === "report-assign") { S.assignmentId = e.target.value; writeLS("desk.assign", S.assignmentId); render(); }
    if (e.target.id === "class-filter") { S.classFilter = e.target.value; render(); }
    if (e.target.id === "ocr-conc") {
      // 与并行批改一致：只保留 1 的下限，上限交给服务商与设置页的分级提示。
      S.ocrConc = Math.max(1, Math.floor(Number(e.target.value) || 10));
      writeLS("desk.ocrConc", String(S.ocrConc));
      e.target.value = S.ocrConc;
    }
    if (e.target.id === "grade-conc") {
      // 并行批改不再按 20 夹紧：超过内部安全上限的值要原样留在输入框里，才能看到分级提示。
      S.gradeConc = Math.max(1, Math.floor(Number(e.target.value) || 1));
      writeLS("desk.gradeConc", String(S.gradeConc));
      e.target.value = S.gradeConc;
    }
    if (e.target.id === "desk-class") { S.deskClassFilter = e.target.value; applyFilter(); }

  });

  document.addEventListener("input", function (e) {
    if (e.target.id === "filter") applyFilter();
    if (e.target.id === "rv-name" || e.target.id === "rv-no") updateRosterNote();
    if (e.target.id === "p-text") {
      var go = $("#up-go"), hint = $("#up-hint");
      if (go) go.disabled = !e.target.value.trim();
      if (hint) hint.textContent = e.target.value.trim() ? "1 份待加入" : "还没有文件";
    }
    if (e.target.matches(".stepper input")) {
      var k = e.target.dataset.k;
      var found = findSubGlobal(S.route.sid);
      if (!found || !found.sub.scores) return;
      var max = DESK.rubric.filter(function (r) { return r.key === k; })[0].max;
      var prev = Number(found.sub.scores[k]) || 0;
      var v = Math.max(0, Math.min(max, parseInt(e.target.value || "0", 10) || 0));
      found.sub.scores[k] = v;
      recordScoreAdjust(found.sub, k, prev, v);
      refreshTotal(found.sub);
      refreshAdjustUI(found.sub);
      if (found.sub.custom) saveCustom(); else saveStates();
    }
  });

  document.addEventListener("input", function (e) {
    if (e.target.id === "ocr-conc") {
      S.ocrConc = Math.max(1, Math.floor(Number(e.target.value) || 10));
      writeLS("desk.ocrConc", String(S.ocrConc));
    }
    if (e.target.id === "grade-conc") {
      S.gradeConc = Math.max(1, Math.floor(Number(e.target.value) || 1));
      writeLS("desk.gradeConc", String(S.gradeConc));
    }
  });
  /* 关闭提示确认过一次后，只要用户又改了设置字段，就重新要求确认，避免误丢新改动。 */
  function resetDiscardConfirm(e) {
    if (!settingsTracker || !settingsModalOpen()) return;
    var id = e.target && e.target.id;
    if (!id) return;
    if ((SETTINGS_SAVE.TRACKED_IDS || []).indexOf(id) >= 0) settingsTracker.discardConfirmed = false;
  }
  document.addEventListener("input", resetDiscardConfirm);
  document.addEventListener("change", resetDiscardConfirm);
  document.addEventListener("click", function (e) {
    if (e.target.closest(".dd") || e.target.closest("#dd-layer")) return;
    closeAllDD();
  });
  /* 聚焦下拉按钮时的键盘操作；capture 阶段接管，避免和批量核对等行级键盘导航冲突。 */
  document.addEventListener("keydown", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest(".dd-btn") : null;
    if (!btn || btn.disabled) return;
    var key = e.key;
    if ((key === "Escape" || key === "Esc") && ddActive && ddActive.btn === btn) {
      e.preventDefault(); e.stopPropagation();
      closeAllDD(true);
      return;
    }
    if (key === "Enter" || key === " " || key === "Spacebar") {
      e.preventDefault(); e.stopPropagation();
      if (ddActive && ddActive.btn === btn) { closeAllDD(); return; }
      ddOpen(btn);
      var opened = ddActive && ddActive.menu;
      if (opened) ddFocusOption(opened.querySelector("button.on") || ddOptions(opened)[0]);
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp" || key === "Down" || key === "Up") {
      e.preventDefault(); e.stopPropagation();
      var menu = ddActive && ddActive.btn === btn ? ddActive.menu : null;
      if (!menu || menu.hidden) { ddOpen(btn); menu = ddActive && ddActive.menu; }
      var opts = ddOptions(menu);
      if (!opts.length) return;
      var sel = menu.querySelector("button.on");
      ddFocusOption(key === "ArrowUp" || key === "Up" ? (sel || opts[opts.length - 1]) : (sel || opts[0]));
    }
  }, true);
  window.addEventListener("scroll", function (e) {
    if (!ddActive) return;
    /* 菜单自身的长列表滚动不算页面滚动，不要因此收起 */
    if (e.target && e.target.closest && e.target.closest("#dd-layer")) return;
    closeAllDD();
  }, true);
  window.addEventListener("resize", function () { if (ddActive) closeAllDD(); });
  document.addEventListener("mousemove", function (e) {
    var hit = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
    var tip = document.getElementById("chart-tip");
    if (!hit) { if (tip) tip.classList.remove("on"); return; }
    if (!tip) {
      tip = document.createElement("div");
      tip.id = "chart-tip";
      tip.className = "chart-tip";
      document.body.appendChild(tip);
    }
    tip.textContent = hit.getAttribute("data-tip");
    tip.classList.add("on");
    var x = Math.min(e.clientX + 14, window.innerWidth - 240);
    var y = Math.max(10, e.clientY - 32);
    tip.style.left = x + "px";
    tip.style.top = y + "px";
  });
  document.addEventListener("dragover", function (e) { if (e.target.closest(".topic-drop")) e.preventDefault(); });
  document.addEventListener("drop", function (e) {
    var zone = e.target.closest(".topic-drop");
    if (!zone) return;
    e.preventDefault();
    var input = zone.querySelector('input[type="file"]');
    if (!input || !e.dataTransfer.files.length) return;
    try {
      input.files = e.dataTransfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (err) { }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      var lb = document.getElementById("lightbox");
      if (lb && lb.classList.contains("on")) { hideLightbox(); return; }
      if (ddActive) { closeAllDD(true); return; }
      if ($("#overlay").dataset.open) closeModal();
      hidePop(); hideMenu(); closeAllDD();
    }
    if (e.key === "Enter" && e.target.closest(".mk")) showPop(e.target.closest(".mk"));
  });

  $("#overlay").addEventListener("click", function (e) {
    if (e.target.classList.contains("scrim")) closeModal();
  });

  /* 设置与页面里的字段帮助入口：先收起弹窗，再让链接改地址跳到帮助页。 */
  document.addEventListener("click", function (e) {
    var link = e.target && e.target.closest ? e.target.closest("a.set-label-help") : null;
    if (!link) return;
    var root = $("#overlay");
    if (root && root.dataset.open) closeModal();
  });

  document.addEventListener("dragover", function (e) {
    var d = e.target.closest("#drop-image, #drop, #new-topic-pick");
    if (d) { e.preventDefault(); d.classList.add("over"); }
  });
  document.addEventListener("dragleave", function (e) {
    var d = e.target.closest("#drop-image, #drop, #new-topic-pick");
    if (d) d.classList.remove("over");
  });
  document.addEventListener("drop", function (e) {
    var d = e.target.closest("#drop-image, #drop, #new-topic-pick");
    if (!d) return;
    e.preventDefault(); d.classList.remove("over");
    if (d.id === "drop-image") readImages(e.dataTransfer.files);
    else if (d.id === "new-topic-pick") {
      var ni = $("#new-topic-img");
      if (ni && e.dataTransfer.files.length) {
        try { ni.files = e.dataTransfer.files; ni.dispatchEvent(new Event("change", { bubbles: true })); } catch (err) { }
      }
    } else readFiles(e.dataTransfer.files);
  });
  document.addEventListener("click", function (e) {
    if (e.target.closest("#drop-image")) { var i = $("#imgin"); if (i) i.click(); }
    if (e.target.closest("#drop")) { var f = $("#filein"); if (f) f.click(); }
    if (e.target.closest("#topic-pick")) { var t = $("#topic-img"); if (t) t.click(); }
    if (e.target.closest("#etopic-pick")) { var te = $("#topic-img-edit"); if (te) te.click(); }
    if (e.target.closest("#new-topic-pick")) { var tn = $("#new-topic-img"); if (tn) tn.click(); }
  });

  /* ---------- popover ---------- */
  var pop = null;
  function ensurePop() {
    if (!pop) {
      pop = document.createElement("div");
      pop.className = "pop";
      document.body.appendChild(pop);
      document.addEventListener("click", function (e) {
        if (pop.classList.contains("on") && !pop.contains(e.target) && !e.target.closest(".mk")) hidePop();
      });
      window.addEventListener("scroll", hidePop, true);
    }
    return pop;
  }
  function hidePop() { if (pop) pop.classList.remove("on"); }
  function showPop(mark) {
    var found = findSubGlobal(S.route.sid);
    if (!found) return;
    var n = Number(mark.dataset.an);
    var a = E.annotationsOf(found.sub).filter(function (x) { return x.n === n; })[0];
    if (!a) return;
    var el = ensurePop();
    el.innerHTML = '<div class="pop-type"><span>' + esc(a.ty) + '</span><span>#' + a.n + "</span></div><p>" + esc(a.note) + "</p>" +
      (a.fix ? '<p class="note-fix">' + esc(a.fix) + "</p>" : "");
    var r = mark.getBoundingClientRect();
    el.classList.add("on");
    var h = el.offsetHeight;
    var top = r.bottom + 8;
    if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 8);
    var left = Math.min(window.innerWidth - el.offsetWidth - 12, Math.max(12, r.left + r.width / 2 - el.offsetWidth / 2));
    el.style.left = left + "px";
    el.style.top = top + "px";
  }

  /* ---------- boot ---------- */
  async function boot() {
    var me = await api("/api/me");
    if (me && me.user) { S.user = me.user; S.local = false; S.demo = me.demo !== false; }
    else { S.user = null; S.local = true; S.demo = true; }
    if (S.demo) S.assignments = clone(DESK.assignments);
    S.theme = readLS("desk.theme") || "auto";
    applyTheme();
    loadAssignments();
    loadMetaOverrides();
    loadCustom();
    loadPrompts();
    S.logs = loadLogs();
    loadTips();
    loadStates();
    loadDeleted();
    loadExtraClasses();
    S.usage = loadUsage();
    // remoteLoaded：是否成功拉取到服务器状态。429 / 网络错误时必须保持 false，
    // 这种情况下绝不能把本地缓存整体上传（那会覆盖服务器上更新的数据）。
    var remoteLoaded = false;
    if (S.user && !S.local) {
      try {
        var loadRes = await loadDeskFromServer();
        remoteLoaded = !!(loadRes && loadRes.ok);
      } catch (e) { logEvent("sync.load", { error: e.message }); }
    }
    normalizeAnonNames();
    S.lastJob = loadLastJob();
    if (S.lastJob && S.lastJob.done < S.lastJob.total) S.lastJob.interrupted = true;
    var roster = await api("/api/roster");
    if (roster && Array.isArray(roster.students)) { S.roster = roster.students; }
    await loadAI();
    var qs = new URLSearchParams(location.search);
    if (qs.get("theme") === "dark" || qs.get("theme") === "light") S.theme = qs.get("theme");
    if (qs.get("tab") === "report") S.tab = "report";
    if (qs.get("assign") && findAssignment(qs.get("assign"))) S.assignmentId = qs.get("assign");
    else if (readLS("desk.assign") && findAssignment(readLS("desk.assign"))) S.assignmentId = readLS("desk.assign");
    if (!S.assignmentId && S.assignments[0]) S.assignmentId = S.assignments[0].id;
    applyTheme();
    if (!resolveRoute()) return;
    if (S.route.name !== "help") lastPageHash = location.hash || "#/";
    render();
    if (S.user && !S.local) {
      if (!remoteLoaded) {
        // 读失败：把本地缓存当基线（只允许后续用户新改动增量上传），
        // 由 startDeskSync 的轮询/退避负责补拉，成功后再对齐服务器。
        beginOfflineBaseline();
      } else if (SYNC.migrating) {
        // 服务器确认为空：唯一允许的一次性迁移上传。
        queueSync(600);
      }
      startDeskSync();
      // 刷新 / 重新打开页面后，服务端仍在批改的提交自动续接（不重新调用模型）。
      resumeJobs();
      startResumeScan();
    }

    $("#btn-theme").addEventListener("click", function () { act("theme"); });
    $("#btn-settings").addEventListener("click", function () { settingsModal(); });
    $("#model-chip").addEventListener("click", function () { settingsModal("ai"); });
    $("#user-btn").addEventListener("click", function () { userMenu(this); });
    // 批改等待的秒表与「去设置」按钮文案：1 秒刷新一次，不触发整页重绘。
    setInterval(function () { paintGradeWaits(); syncAIGateLabels(); }, 1000);
  }

  /* ---------- 拆分模块初始化 ---------- */
  function initModules() {
    var M = window.DESK_MOD;
    if (!M || !M.batchPlan || !M.stats || !M.charts || !M.sync || !M.common || !M.overview || !M.students ||
        !M.student || !M.assignment || !M.detail || !M.usage || !M.batch || !M.help || !window.DESK_HELP ||
        !window.DESK_SETTINGS_SAVE) {
      throw new Error("前端模块未加载完整：请检查 index.html 的脚本顺序与缓存版本号");
    }
    var ctx = {
      S: S, DESK: DESK, E: E, ICON: ICON, NEW_TOPIC: NEW_TOPIC,
      batchPlan: M.batchPlan,
      clone: clone, $: $, $$: $$, esc: esc, readLS: readLS, writeLS: writeLS, rmLs: rmLs,
      sleep: sleep, total: total, nowTime: nowTime, today: today, key: key, pad2: pad2, fileSafe: fileSafe,
      toast: toast, api: api, isOffPeak: isOffPeak, estimateCost: estimateCost,
      loadUsage: loadUsage, saveUsage: saveUsage, loadLastJob: loadLastJob, saveLastJob: saveLastJob,
      loadLogs: loadLogs, logEvent: logEvent, recordUsage: recordUsage,
      formatRequirement: formatRequirement, normalizePoints: normalizePoints,
      findAssignment: findAssignment, assignmentMeta: assignmentMeta, currentAssignment: currentAssignment,
      findSubGlobal: findSubGlobal, plainParas: plainParas, wordsOf: wordsOf, nextNo: nextNo, skey: skey,
      refreshClasses: refreshClasses, promptFor: promptFor, rosterMatch: rosterMatch, classesList: classesList,
      loadExtraClasses: loadExtraClasses, addExtraClass: addExtraClass, classDDItems: classDDItems, normalizeClass: normalizeClass,
      setClassValue: setClassValue, classOf: classOf,
      effectiveTheme: effectiveTheme, applyTheme: applyTheme,
      saveCustom: saveCustom, loadCustom: loadCustom, saveAssignments: saveAssignments,
      loadAssignments: loadAssignments, loadMetaOverrides: loadMetaOverrides, loadDeleted: loadDeleted,
      normalizeAnonNames: normalizeAnonNames, markDeleted: markDeleted, saveMetaOverride: saveMetaOverride,
      savePrompts: savePrompts, loadPrompts: loadPrompts, saveStates: saveStates, loadStates: loadStates,
      parseHash: parseHash, resolveRoute: resolveRoute, navigate: navigate,
      renderTopbar: renderTopbar, render: render, applyFilter: applyFilter,
      applyResult: applyResult, newJobId: newJobId, finishRecovery: finishRecovery, pollJob: pollJob,
      resumeJobs: resumeJobs, gradeSubmission: gradeSubmission, gradeAll: gradeAll, gradeOne: gradeOne,
      compressImage: compressImage, scanDataURL: scanDataURL,
      readFiles: readFiles, readImages: readImages, ocrStart: ocrStart, confirmOCR: confirmOCR,
      confirmBatch: confirmBatch, nextAnonName: nextAnonName, createSubmission: createSubmission,
      doUpload: doUpload, addRoster: addRoster, newTopicSelected: newTopicSelected,
      startNewAssignment: startNewAssignment, manualNewAssignment: manualNewAssignment,
      parseTopicFile: parseTopicFile, parseTopicImage: parseTopicImage, parseTopicEdit: parseTopicEdit,
      draftEditPrompt: draftEditPrompt, draftPrompt: draftPrompt, draftCurrentPrompt: draftCurrentPrompt,
      openModal: openModal, closeModal: closeModal, changeScore: changeScore, refreshTotal: refreshTotal,
      exportPDF: exportPDF, download: download, exportOneMD: exportOneMD, exportAllMD: exportAllMD,
      exportHTML: exportHTML, removeAnnotation: removeAnnotation, showLightbox: showLightbox,
      hideLightbox: hideLightbox, loadAI: loadAI, fetchModels: fetchModels, saveAI: saveAI, testAI: testAI,
      setAIStatus: setAIStatus, aiSettingsState: aiSettingsState, applyRenamedAccount: applyRenamedAccount,
      TIPS: TIPS, TIP_TEXT: TIPS.TEXT, TIP_TIMEOUT: TIPS.TIP_TIMEOUT,
      tipShouldShow: tipShouldShow, markTipSeen: markTipSeen, openBehaviorSettings: openBehaviorSettings
    };
    Object.assign(ctx, M.stats.init(ctx));
    Object.assign(ctx, M.charts.init(ctx));
    Object.assign(ctx, M.sync.init(ctx));
    Object.assign(ctx, M.common.init(ctx));
    Object.assign(ctx, M.overview.init(ctx));
    Object.assign(ctx, M.students.init(ctx));
    Object.assign(ctx, M.student.init(ctx));
    Object.assign(ctx, M.assignment.init(ctx));
    Object.assign(ctx, M.detail.init(ctx));
    Object.assign(ctx, M.usage.init(ctx));
    Object.assign(ctx, M.batch.init(ctx));
    Object.assign(ctx, M.help.init(ctx));

    studentIndex = ctx.studentIndex;
    assignmentDifficulty = ctx.assignmentDifficulty;
    normalizeGradeReasoning = ctx.normalizeGradeReasoning;
    SYNC = ctx.SYNC;
    queueSync = ctx.queueSync;
    persist = ctx.persist;
    loadDeskFromServer = ctx.loadDeskFromServer;
    beginOfflineBaseline = ctx.beginOfflineBaseline;
    startDeskSync = ctx.startDeskSync;
    ddHTML = ctx.ddHTML;
    refreshRow = ctx.refreshRow;
    overviewHTML = ctx.overviewHTML;
    deskHTML = ctx.deskHTML;
    detailHTML = ctx.detailHTML;
    studentsHTML = ctx.studentsHTML;
    studentHTML = ctx.studentHTML;
    usageHTML = ctx.usageHTML;
    helpHTML = ctx.helpHTML;
    uploadModal = ctx.uploadModal;
    renderFileList = ctx.renderFileList;
    renderThumbs = ctx.renderThumbs;
    syncUploadFooter = ctx.syncUploadFooter;
    openBatchReview = ctx.openBatchReview;
    updateRosterNote = ctx.updateRosterNote;
    editSubMeta = ctx.editSubMeta;
    newAssignmentModal = ctx.newAssignmentModal;
    renderNewTopic = ctx.renderNewTopic;
    confirmNewAssignment = ctx.confirmNewAssignment;
    editAssignmentModal = ctx.editAssignmentModal;
    promptModal = ctx.promptModal;
    settingsModal = ctx.settingsModal;
    addStudentModal = ctx.addStudentModal;
  }
  initModules();

  boot();
})();
