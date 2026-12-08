/* ============================================================
   批阅台 · 服务端同步（拉取 / 增量上传 / BroadcastChannel / 轮询）
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S;
    var api = ctx.api, logEvent = ctx.logEvent, toast = ctx.toast;
    var key = ctx.key, writeLS = ctx.writeLS, rmLs = ctx.rmLs;
    var assignmentMeta = ctx.assignmentMeta, normalizePoints = ctx.normalizePoints;
    var findSubGlobal = ctx.findSubGlobal, findAssignment = ctx.findAssignment;
    var saveStates = ctx.saveStates, normalizeAnonNames = ctx.normalizeAnonNames, render = ctx.render;

  var SYNC = {
    rev: 0,
    snapA: {},
    snapS: {},
    snapF: {},
    timer: null,
    syncing: false,
    dirty: false,
    version: 0,
    pulling: false,
    pendingRemote: false,
    channel: null,
    failed: 0,
    started: false,
    migrated: false,
    loaded: false,        // 是否已成功拉取过服务器状态（失败/429 时必须保持 false）
    baseReady: false,     // 上传基线是否已建立（未建立前禁止任何上传）
    baseWait: 0,
    checking: false,      // checkRemote 单飞
    bcTimer: null,        // BroadcastChannel 去抖
    lastCheck: 0,
    eventAt: 0,           // 事件型检查的最小间隔
    readFail: 0,          // 连续读失败次数（指数退避用）
    retryAt: 0,           // 读退避截止时间
    migrating: false      // 服务器确认空时才允许的一次性迁移上传
  };

  /* ---------- 统一持久化入口 ---------- */
  /**
   * 每种本地缓存（localStorage）只在这里登记一次：
   *   cache — localStorage 键后缀（完整键 = key(cache)，仍按账号隔离）
   *   sync  — 是否参与服务器同步；true 时 persist() 写完缓存自动 queueSync()
   *   field — 该缓存对应的 /api/desk/sync 同步字段（见 fieldMap() 与 flushSync() 的请求体）
   * save* 函数只负责把内存状态整理成 payload，写缓存与排队同步统一交给 persist()，
   * 新增保存函数时不会再漏掉 queueSync()。
   */
  var STORE_KINDS = {
    states: { cache: "states.v1", sync: true, field: "upsertSubmissions" },
    custom: { cache: "subs.v2", sync: true, field: "upsertSubmissions" },
    assignments: { cache: "assignments.v2", sync: true, field: "upsertAssignments" },
    prompts: { cache: "prompts.v1", sync: true, field: "prompts" },
    meta: { cache: "meta.v1", sync: true, field: "metaOverrides" },
    deleted: { cache: "deleted.v1", sync: true, field: "deleted" },
    deletedAssignments: { cache: "deleted-assignments.v1", sync: true, field: "deletedAssignments" },
    classes: { cache: "classes.v1", sync: true, field: "extraClasses" },
    usage: { cache: "usage.v1", sync: true, field: "usage" },
    job: { cache: "job.v1", sync: false, field: "" },
    logs: { cache: "logs.v1", sync: false, field: "" },
    // 首次使用提示的开关：只在这台设备上记住，不参与服务器同步。
    tips: { cache: "tips.v1", sync: false, field: "" }
  };
  /**
   * 统一写入本地缓存，并按类型决定是否排队同步。
   *   persist(kind, payload)              写 JSON.stringify(payload)，同步类型额外 queueSync()
   *   persist(kind, null)                 删除该缓存键（等价于原来的 rmLs(key(...))）
   *   persist(kind, payload, {sync:false}) 只写缓存；调用方自己批量 queueSync()
   * opts.delay 透传给 queueSync（默认 350ms 防抖）。
   * 返回 { ok, kind, key, field, synced }；ok=false 表示 localStorage 写失败（配额不足）。
   */
  function persist(kind, payload, opts) {
    opts = opts || {};
    var def = STORE_KINDS[kind];
    if (!def) throw new Error("未知持久化类型：" + kind);
    var cacheKey = key(def.cache);
    var ok = true;
    if (payload === null || payload === undefined) rmLs(cacheKey);
    else ok = writeLS(cacheKey, JSON.stringify(payload));
    var synced = !!(def.sync && opts.sync !== false);
    if (synced) queueSync(opts.delay);
    return { ok: ok, kind: kind, key: cacheKey, field: def.field, synced: synced };
  }

  /* ---------- 服务端数据同步 ---------- */
  /**
   * 每个同步字段各自一个 JSON 签名（而不是整对象拼一个大字符串），
   * 这样才能按「键」求差：客户端只发送自己改过的键，服务器按键合并，
   * 陈旧窗口不会再用整对象替换把别的窗口的改动抹掉（数据回退根因）。
   */
  function fieldMap() {
    return {
      prompts: JSON.stringify(S.prompts || {}),
      metaOverrides: JSON.stringify(S.metaOverrides || {}),
      deleted: JSON.stringify(S.deleted || {}),
      deletedAssignments: JSON.stringify(S.deletedAssignments || {}),
      extraClasses: JSON.stringify(S.extraClasses || []),
      usage: JSON.stringify(S.usage || null)
    };
  }
  function emptyFieldMap() {
    return { prompts: "{}", metaOverrides: "{}", deleted: "{}", deletedAssignments: "{}", extraClasses: "[]", usage: "null" };
  }
  function parseJsonObject(s) {
    try {
      var o = JSON.parse(s || "{}");
      return o && typeof o === "object" && !Array.isArray(o) ? o : {};
    } catch (e) { return {}; }
  }
  /** 相对上一次基线（SYNC.snap*）求增量：字段一律按差异发送，绝不整对象上传。 */
  function deskDiff(cur) {
    var snapA = SYNC.snapA || {}, snapS = SYNC.snapS || {}, snapF = SYNC.snapF || emptyFieldMap();
    var byA = {}, byS = {};
    cur.assigns.forEach(function (m) { byA[m.id] = m; });
    cur.subs.forEach(function (r) { byS[r.sub.id] = r; });
    var upA = [], rmA = [], upS = [], rmS = [];
    Object.keys(cur.mapA).forEach(function (id) { if (cur.mapA[id] !== snapA[id]) upA.push(byA[id]); });
    Object.keys(snapA).forEach(function (id) { if (!cur.mapA[id]) rmA.push(id); });
    Object.keys(cur.mapS).forEach(function (id) { if (cur.mapS[id] !== snapS[id]) upS.push(byS[id]); });
    Object.keys(snapS).forEach(function (id) { if (!cur.mapS[id]) rmS.push(id); });

    var patch = {};
    ["prompts", "metaOverrides", "deleted", "deletedAssignments"].forEach(function (f) {
      if (cur.mapF[f] === snapF[f]) return;
      var before = parseJsonObject(snapF[f]);
      var after = parseJsonObject(cur.mapF[f]);
      var ops = {}, n = 0;
      Object.keys(after).forEach(function (k) {
        if (before[k] !== after[k]) { ops[k] = after[k]; n++; }
      });
      Object.keys(before).forEach(function (k) {
        if (!(k in after)) { ops[k] = null; n++; } // null 让服务器删掉该键
      });
      if (n) patch[f + "Patch"] = ops;
    });
    if (cur.mapF.extraClasses !== snapF.extraClasses) patch.extraClasses = S.extraClasses || [];
    if (cur.mapF.usage !== snapF.usage) {
      patch.usage = S.usage || null;
      // 只有用户主动重置用量（计数器变小）才整体替换；否则交给服务器合并，
      // 避免两个窗口并发批改时后写的旧数字把用量改小。
      patch.usageMode = usageRegressed(parseJsonObject(snapF.usage), S.usage) ? "replace" : "merge";
    }
    var changed = !!(upA.length || rmA.length || upS.length || rmS.length || Object.keys(patch).length);
    return { upA: upA, rmA: rmA, upS: upS, rmS: rmS, patch: patch, changed: changed };
  }
  function usageRegressed(before, after) {
    if (!after || typeof after !== "object") return true;
    var b = before || {};
    var lower = ["calls", "input", "output", "cost"].some(function (k) {
      return (Number(after[k]) || 0) + 1e-9 < (Number(b[k]) || 0);
    });
    if (lower) return true;
    var be = Array.isArray(b.events) ? b.events.length : 0;
    var ae = Array.isArray(after.events) ? after.events.length : 0;
    return ae < be;
  }
  /** 服务器状态是否为空（rev 0 且没有任何内容）——只有这种情况才允许一次性迁移上传。 */
  function deskStateEmpty(state, rev) {
    if (Number(rev) > 0) return false;
    if (!state || typeof state !== "object") return true;
    if (Array.isArray(state.assignments) && state.assignments.length) return false;
    var keys = ["prompts", "metaOverrides", "deleted", "deletedAssignments"];
    for (var i = 0; i < keys.length; i++) {
      var o = state[keys[i]];
      if (o && typeof o === "object" && Object.keys(o).length) return false;
    }
    if (Array.isArray(state.extraClasses) && state.extraClasses.length) return false;
    if (state.usage && typeof state.usage === "object" && Object.keys(state.usage).length) return false;
    return true;
  }
  function collectDesk() {
    var assigns = [], subs = [], mapA = {}, mapS = {};
    S.assignments.forEach(function (a) {
      var meta = assignmentMeta(a);
      assigns.push(meta);
      mapA[a.id] = JSON.stringify(meta);
      (a.submissions || []).forEach(function (s) {
        subs.push({ assignmentId: a.id, sub: s });
        mapS[s.id] = JSON.stringify(s);
      });
    });
    return { assigns: assigns, subs: subs, mapA: mapA, mapS: mapS, mapF: fieldMap() };
  }
  function applyDeskState(payload, rev, interrupt) {
    if (!payload || !Array.isArray(payload.assignments)) return;
    S.assignments = payload.assignments.filter(function (a) { return a && a.id; }).map(function (a) {
      if (!Array.isArray(a.submissions)) a.submissions = [];
      a.points = normalizePoints(a.points);
      delete a.difficulty;
      a.submissions.forEach(function (s) {
        if (interrupt && (s.status === "grading" || s.status === "queued")) {
          s.status = "error";
          s.error = "批改中断（页面刷新/关闭），请重试";
        }
      });
      return a;
    });
    S.prompts = payload.prompts || {};
    S.metaOverrides = payload.metaOverrides || {};
    S.deleted = payload.deleted || {};
    S.deletedAssignments = payload.deletedAssignments || {};
    S.extraClasses = Array.isArray(payload.extraClasses) ? payload.extraClasses : [];
    if (payload.usage && typeof payload.usage === "object") S.usage = payload.usage;
    SYNC.rev = Number(rev) || 0;
    var cur = collectDesk();
    SYNC.snapA = cur.mapA;
    SYNC.snapS = cur.mapS;
    SYNC.snapF = cur.mapF;
    SYNC.dirty = false;
    SYNC.version = 0;
    SYNC.pendingRemote = false;
    SYNC.loaded = true;
    SYNC.baseReady = true;
    SYNC.migrating = false;
  }
  /**
   * 服务器已把扫描件 data URL 迁到 data/assets/，响应里带回每个提交的新 scan 引用。
   * 把本地（内存 + localStorage）里的大 data URL 换成 /api/desk/asset/... 引用。
   */
  function applyScanRefs(scans) {
    if (!scans || typeof scans !== "object") return;
    var touched = 0;
    Object.keys(scans).forEach(function (sid) {
      var refs = scans[sid];
      if (!Array.isArray(refs) || !refs.length) return;
      var found = findSubGlobal(sid);
      if (!found) return;
      found.sub.scan = refs.slice();
      touched++;
    });
    if (!touched) return;
    saveStates();
    var cur = collectDesk();
    SYNC.snapA = cur.mapA;
    SYNC.snapS = cur.mapS;
    SYNC.snapF = cur.mapF;
  }
  /**
   * 读失败（429 / 网络错误 / 5xx）统一退避：优先用服务端 Retry-After，
   * 否则 5s 起指数退避（上限 5 分钟）。每次失败只提示一次（沿用 toast，不阻塞）。
   */
  function noteReadFailure(status, retryAfter) {
    SYNC.readFail = (SYNC.readFail || 0) + 1;
    var hint = Number(retryAfter) > 0 ? Math.max(1, Number(retryAfter)) * 1000 : 0;
    var delay = hint || Math.min(300000, 5000 * Math.pow(2, Math.min(6, SYNC.readFail - 1)));
    delay = Math.max(1000, Math.min(300000, delay));
    SYNC.retryAt = Date.now() + delay;
    logEvent("sync.read.fail", { status: status || 0, readFail: SYNC.readFail, retryInMs: delay });
    if (SYNC.readFail === 1) {
      if (status === 429) toast("跨窗口同步暂缓：服务器限流，稍后自动重试", "", { type: "warn" });
      else if (!status || status >= 500) toast("跨窗口同步暂缓：连接失败，稍后自动重试", "", { type: "warn" });
    }
  }
  function noteReadSuccess() {
    if (SYNC.readFail) logEvent("sync.read.ok", { after: SYNC.readFail });
    SYNC.readFail = 0;
    SYNC.retryAt = 0;
  }
  /**
   * 启动时没能成功拉取服务器状态：把本地缓存当作基线（loaded 保持 false）。
   * 之后只允许用户新产生的改动按增量上传，绝不整体上传覆盖服务器。
   */
  function beginOfflineBaseline() {
    var cur = collectDesk();
    SYNC.snapA = cur.mapA;
    SYNC.snapS = cur.mapS;
    SYNC.snapF = cur.mapF;
    SYNC.loaded = false;
    SYNC.baseReady = true;
    SYNC.dirty = false;
    SYNC.pendingRemote = true;
  }
  /** 服务器确认为空：基线清空，允许把本地缓存整体迁移上去（仅此一种情况）。 */
  function resetLocalBaseline() {
    SYNC.snapA = {};
    SYNC.snapS = {};
    SYNC.snapF = emptyFieldMap();
    SYNC.loaded = true;
    SYNC.baseReady = true;
    SYNC.migrating = true;
  }
  /**
   * 拉取服务器全量状态。
   * 返回 { ok, empty, rev }：ok=false 时 loaded 必须保持 false（不得据此上传本地缓存）。
   */
  async function loadDeskFromServer() {
    var r = await api("/api/desk/state");
    if (!r || r.__status !== 200) {
      noteReadFailure(r ? r.__status : 0, r ? r.__retryAfter : 0);
      return { ok: false, status: r ? r.__status : 0, empty: false };
    }
    noteReadSuccess();
    var rev = Number(r.rev) || 0;
    var state = r.state || {};
    if (deskStateEmpty(state, rev)) {
      // 服务器确认为空：保留本地缓存，允许一次性迁移上传（唯一的"整体上传"入口）。
      resetLocalBaseline();
      return { ok: true, status: 200, empty: true, rev: rev };
    }
    // 启动路径不再把「批改中 / 排队中」改写成失败：服务端批改不随刷新中断，
    // 由 app.js 的续接逻辑按 jobId 轮询 /api/job/:id 取回结果。
    // （只有真正拿不到任务时，续接才把它标成「批改中断」，见 pollJob。）
    applyDeskState(state, rev, false);
    return { ok: true, status: 200, empty: false, rev: rev };
  }
  function queueSync(delay) {
    if (!S.user || S.local) return;
    SYNC.dirty = true;
    SYNC.version++;
    clearTimeout(SYNC.timer);
    SYNC.timer = setTimeout(function () { flushSync(); }, delay == null ? 350 : delay);
  }
  async function flushSync() {
    if (!S.user || S.local || !SYNC.dirty) return;
    if (SYNC.syncing) {
      clearTimeout(SYNC.timer);
      SYNC.timer = setTimeout(flushSync, 250);
      return;
    }
    if (!SYNC.baseReady) {
      // 启动基线还没建立（首卡拉取还没出结果）：先不写，
      // 否则整份本地缓存会被当成增量上传、覆盖服务器上的新数据。
      if ((SYNC.baseWait = (SYNC.baseWait || 0) + 1) > 40) {
        logEvent("sync.blocked", { reason: "no-baseline" });
        return;
      }
      clearTimeout(SYNC.timer);
      SYNC.timer = setTimeout(flushSync, 600);
      return;
    }
    SYNC.syncing = true;
    var startedVersion = SYNC.version;
    try {
      var cur = collectDesk();
      var diff = deskDiff(cur);
      if (!diff.changed) {
        SYNC.dirty = false;
        SYNC.migrating = false;
        SYNC.baseWait = 0;
        return;
      }
      var body = {
        upsertAssignments: diff.upA,
        removeAssignments: diff.rmA,
        upsertSubmissions: diff.upS,
        removeSubmissions: diff.rmS
      };
      // 字段只带差异：xxxPatch 里出现的键 = 当前值，null = 删除该键。
      ["promptsPatch", "metaOverridesPatch", "deletedPatch", "deletedAssignmentsPatch", "extraClasses", "usage", "usageMode"]
        .forEach(function (k) { if (diff.patch[k] !== undefined) body[k] = diff.patch[k]; });
      var migrating = SYNC.migrating;
      // 未成功拉取过服务器状态时（429/网络错误）只允许这种"用户新改动"的增量，
      // 服务器端按键合并 + 墓碑保护，不让陈旧窗口整对象覆盖。
      var resp = await fetch("/api/desk/sync", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!resp.ok) {
        var msg = "发现服务器同步失败";
        try { var err = await resp.json(); msg = err.message || msg; } catch (e) { }
        throw new Error(msg);
      }
      var out = await resp.json();
      SYNC.rev = Number(out.rev) || SYNC.rev + 1;
      SYNC.snapA = cur.mapA;
      SYNC.snapS = cur.mapS;
      SYNC.snapF = cur.mapF;
      SYNC.failed = 0;
      SYNC.baseWait = 0;
      SYNC.pendingRemote = false;
      SYNC.migrating = false;
      applyScanRefs(out.scans);
      if (migrating && (diff.upA.length || diff.upS.length)) toast("已将本机数据迁移到服务器", "", { type: "ok" });
      if (SYNC.channel) { try { SYNC.channel.postMessage({ rev: SYNC.rev }); } catch (e) { } }
      if (SYNC.version !== startedVersion) {
        SYNC.dirty = true;
        clearTimeout(SYNC.timer);
        SYNC.timer = setTimeout(flushSync, 120);
      } else {
        SYNC.dirty = false;
        // 还没成功拉取过全量：写完后追加一次拉取，让本窗口对齐服务器（含别的窗口的改动）。
        if (!SYNC.loaded) setTimeout(function () { if (!SYNC.dirty && !SYNC.syncing && !SYNC.pulling) pullDeskState(); }, 600);
      }
    } catch (e) {
      SYNC.failed++;
      logEvent("sync.save", { error: e.message, failed: SYNC.failed });
      if (SYNC.failed === 1 || SYNC.failed % 5 === 0) {
        toast("服务器同步失败：" + (e.message || "网络错误") + "，数据仍保存在本机", "同步失败", { type: "error" });
      }
      clearTimeout(SYNC.timer);
      SYNC.timer = setTimeout(flushSync, Math.min(30000, 1500 * Math.max(1, SYNC.failed)));
    } finally {
      SYNC.syncing = false;
    }
  }
  function hasActiveWork() {
    if (S.grading) return true;
    if (S.upImages && S.upImages.some(function (x) { return x.status === "recognizing"; })) return true;
    for (var i = 0; i < S.assignments.length; i++) {
      var subs = S.assignments[i].submissions || [];
      for (var j = 0; j < subs.length; j++) {
        if (subs[j].status === "grading" || subs[j].status === "queued") return true;
      }
    }
    return false;
  }
  function isEditingInput() {
    var el = document.activeElement;
    return !!(el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable));
  }
  async function pullDeskState() {
    if (!S.user || S.local || SYNC.pulling) return false;
    // P0：隐藏页只置脏标记，不发全量拉取；切回可见时由 visibilitychange 再拉。
    if (document.hidden) { SYNC.pendingRemote = true; return false; }
    if (hasActiveWork()) { SYNC.pendingRemote = true; return false; }
    if (isEditingInput()) { SYNC.pendingRemote = true; return false; }
    if (SYNC.retryAt > Date.now()) return false;
    SYNC.pulling = true;
    try {
      if (SYNC.dirty) await flushSync();
      if (SYNC.dirty || SYNC.syncing) return false;
      // 从未成功拉取过服务器状态时必须拉一次，即使 rev 恰好相等（本地 rev 不可信）。
      var needFull = !SYNC.loaded;
      var r = await api("/api/desk/state");
      if (!r || r.__status !== 200) {
        noteReadFailure(r ? r.__status : 0, r ? r.__retryAfter : 0);
        return false;
      }
      noteReadSuccess();
      var rev = Number(r.rev) || 0;
      if (!needFull && rev === SYNC.rev) { SYNC.pendingRemote = false; return false; }
      var state = r.state || {};
      if (needFull && deskStateEmpty(state, rev)) {
        // 服务器确认为空：本地缓存作为迁移源，允许一次性整体上传。
        resetLocalBaseline();
        SYNC.dirty = true;
        clearTimeout(SYNC.timer);
        SYNC.timer = setTimeout(flushSync, 100);
        return true;
      }
      applyDeskState(state, rev, false);
      normalizeAnonNames();
      if (S.route.name === "detail" && !findSubGlobal(S.route.sid)) {
        location.hash = S.assignmentId ? "#/a/" + S.assignmentId : "#/";
        return true;
      }
      if (S.route.name === "desk" && S.route.aid && !findAssignment(S.route.aid)) {
        location.hash = "#/";
        return true;
      }
      if (!findAssignment(S.assignmentId)) S.assignmentId = S.assignments[0] ? S.assignments[0].id : null;
      render();
      return true;
    } catch (e) {
      logEvent("sync.pull", { error: e.message });
      return false;
    } finally {
      SYNC.pulling = false;
    }
  }
  async function checkRemote(force) {
    if (!S.user || S.local || !SYNC.started) return;
    // 隐藏页只置脏标记，不发请求。
    if (document.hidden && !force) { SYNC.pendingRemote = true; return; }
    // 单飞：已经有 rev / 全量请求在飞时不再发起，只记脏标记。
    if (SYNC.checking || SYNC.syncing || SYNC.pulling) { SYNC.pendingRemote = true; return; }
    var t = Date.now();
    if (SYNC.retryAt > t) return; // 429 / 网络错误退避中
    if (force) {
      // 事件型触发（focus / online / 可见）合并到 1 秒内最多一次。
      if (t - (SYNC.eventAt || 0) < 1000) return;
      SYNC.eventAt = t;
    }
    SYNC.checking = true;
    SYNC.lastCheck = t;
    try {
      // 启动时读失败过：优先补拉全量，而不是只比 rev。
      if (!SYNC.loaded) { await pullDeskState(); return; }
      var r = await api("/api/desk/rev");
      if (!r || r.__status !== 200) {
        noteReadFailure(r ? r.__status : 0, r ? r.__retryAfter : 0);
        return;
      }
      noteReadSuccess();
      if (Number(r.rev) !== SYNC.rev) {
        if (hasActiveWork()) { SYNC.pendingRemote = true; return; }
        await pullDeskState();
      } else {
        SYNC.pendingRemote = false;
      }
    } catch (e) {
      logEvent("sync.check", { error: e.message });
    } finally {
      SYNC.checking = false;
    }
  }
  function startDeskSync() {
    if (SYNC.started || !S.user || S.local) return;
    SYNC.started = true;
    try {
      SYNC.channel = new BroadcastChannel("desk-sync:" + S.user.username);
      SYNC.channel.addEventListener("message", function (ev) {
        // BC 去抖 400ms：连续输入触发的多条写入广播只合并成一次检查。
        clearTimeout(SYNC.bcTimer);
        SYNC.bcTimer = setTimeout(function () {
          if (document.hidden) { SYNC.pendingRemote = true; return; }
          var msg = ev && ev.data;
          var nRev = msg && Number(msg.rev);
          if (nRev && nRev === SYNC.rev) return; // 广播已经告诉我们 rev 一致，不用再查
          if (nRev && SYNC.loaded) { pullDeskState(); return; } // 省掉一次 /api/desk/rev
          checkRemote(true);
        }, 400);
      });
    } catch (e) { SYNC.channel = null; }
    setInterval(function () { checkRemote(); }, 5000);
    window.addEventListener("focus", function () { checkRemote(true); });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        if (SYNC.dirty) { clearTimeout(SYNC.timer); flushSync(); }
      } else {
        SYNC.pendingRemote = false;
        checkRemote(true);
      }
    });
    window.addEventListener("pagehide", function () {
      if (SYNC.dirty) { clearTimeout(SYNC.timer); flushSync(); }
    });
    window.addEventListener("online", function () { SYNC.retryAt = 0; checkRemote(true); });
  }

    return { SYNC: SYNC, STORE_KINDS: STORE_KINDS, persist: persist, fieldMap: fieldMap, emptyFieldMap: emptyFieldMap, parseJsonObject: parseJsonObject, deskDiff: deskDiff, usageRegressed: usageRegressed, deskStateEmpty: deskStateEmpty, collectDesk: collectDesk, applyDeskState: applyDeskState, applyScanRefs: applyScanRefs, loadDeskFromServer: loadDeskFromServer, queueSync: queueSync, flushSync: flushSync, pullDeskState: pullDeskState, checkRemote: checkRemote, startDeskSync: startDeskSync, beginOfflineBaseline: beginOfflineBaseline, hasActiveWork: hasActiveWork, isEditingInput: isEditingInput, noteReadFailure: noteReadFailure, noteReadSuccess: noteReadSuccess, resetLocalBaseline: resetLocalBaseline };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.sync = { init: init };
})();
