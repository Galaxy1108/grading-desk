/* ============================================================
   批阅台 · 应用
   工作台总览 / 多作业 / AI 批改 / 图片识别 / 学生榜 / 报告
   ============================================================ */
(function () {
  "use strict";

  var DESK = window.DESK;
  var E = window.Engine;

  var S = {
    assignments: [],
    assignmentId: null,
    route: { name: "overview" },
    tab: "essay",
    user: null,
    local: false,
    ai: { configured: false, model: "", baseUrl: "", preset: "opencode-go", hasKey: false, source: "none", presets: [] },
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
    gradeConc: Number(readLS("desk.gradeConc")) || 2,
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
    usage: { calls: 0, input: 0, output: 0, cost: 0, byModel: {} },
    upFiles: [],
    upImages: [],
    ocr: null,
    ocrRosterId: null
  };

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

  var ICON = {
    sun: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="8" cy="8" r="3"/><path d="M8 1.2v1.5M8 13.3v1.5M1.2 8h1.5M13.3 8h1.5M3.2 3.2l1 1M11.8 11.8l1 1M12.8 3.2l-1 1M4.2 11.8l-1 1"/></svg>',
    moon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z"/></svg>',
    down: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 3v10M4 9l4 4 4-4"/></svg>',
    plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 3v10M3 8h10"/></svg>',
    close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
  };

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

  function toast(msg, head) {
    var el = $("#toast");
    el.innerHTML = (head ? "<b>" + esc(head) + "</b> " : "") + esc(msg);
    el.classList.add("on");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove("on"); }, 2800);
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
  function saveUsage() { writeLS(key("usage.v1"), JSON.stringify(S.usage)); queueSync(); }
  function loadLastJob() {
    try { return JSON.parse(readLS(key("job.v1")) || "null"); } catch (e) { return null; }
  }
  function saveLastJob() {
    if (S.lastJob) writeLS(key("job.v1"), JSON.stringify(S.lastJob));
    else rmLs(key("job.v1"));
  }
  function loadLogs() {
    try { return JSON.parse(readLS(key("logs.v1")) || "[]") || []; } catch (e) { return []; }
  }
  function logEvent(event, data) {
    var row = Object.assign({ t: new Date().toISOString(), event: event }, data || {});
    if (!Array.isArray(S.logs)) S.logs = [];
    S.logs.push(row);
    if (S.logs.length > 300) S.logs.splice(0, S.logs.length - 300);
    writeLS(key("logs.v1"), JSON.stringify(S.logs));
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
      a.submissions.forEach(function (s) {
        if (s.anon) { if (!s.cls) s.cls = a.cls; return; }
        var c = classOf(s, a);
        if (c) s.cls = c;
      });
    });
  }
  function promptFor(a) { return (a && S.prompts[a.id]) || DESK.standardPrompt; }

  function rosterMatch(name, no, cls) {
    var n = String(name || "").trim().toLowerCase();
    if (!n) return null;
    var list = S.roster.filter(function (s) { return String(s.name).trim().toLowerCase() === n; });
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

  function classesList() {
    var out = [];
    (S.extraClasses || []).forEach(function (c) { if (c && out.indexOf(c) < 0) out.push(c); });
    S.roster.forEach(function (s) { if (s.class && out.indexOf(s.class) < 0) out.push(s.class); });
    S.assignments.forEach(function (a) { if (a.cls && out.indexOf(a.cls) < 0) out.push(a.cls); });
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) { if (s.cls && out.indexOf(s.cls) < 0) out.push(s.cls); });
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
    writeLS(key("classes.v1"), JSON.stringify(S.extraClasses));
    queueSync();
  }
  function classDDItems(selected) {
    var list = classesList().slice();
    if (selected && list.indexOf(selected) < 0) list.push(selected);
    var items = [{ v: "", label: "选择班级" }].concat(list.map(function (c) { return { v: c, label: c }; }));
    items.push({ v: "__new__", label: "＋ 新建班级" });
    return items;
  }
  function setClassValue(inputId, ddId, value) {
    var hidden = $("#" + inputId);
    if (hidden) hidden.value = value || "";
    var dd = $('.dd[data-dd="' + ddId + '"]');
    if (dd) {
      var label = dd.querySelector(".dd-btn span");
      if (label) label.textContent = value || "选择班级";
    }
  }

  function classOf(sub, a) {
    var r = rosterMatch(sub.name, sub.no);
    return (r && r.class) || sub.cls || (a && a.cls) || "未分班";
  }

  /* ---------- 等级分（Elo） ---------- */
  function studentIndex(scope) {
    var map = {};
    refreshClasses();
    function ensure(o) {
      var k = skey(o);
      if (!map[k]) {
        map[k] = {
          key: k, name: o.name || "", no: o.no || "",
          cls: o.cls || "未分班",
          /* games = 已参与等级分比较的作业次数，不是两两对局数 */
          rating: 1000, games: 0, subs: [], avg: null, ratingHistory: []
        };
      } else if (o.cls && map[k].cls === "未分班") {
        map[k].cls = o.cls;
      }
      return map[k];
    }
    S.roster.forEach(function (r) {
      ensure({ name: r.name, no: r.no, cls: r.class });
    });
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.anon) return;
        ensure({ name: s.name, no: s.no, cls: classOf(s, a) });
      });
    });

    S.assignments.forEach(function (a) {
      var list = a.submissions.filter(function (s) { return s.status === "done" && !s.anon; })
        .map(function (s) { return { key: skey(s), score: total(s) }; });
      if (scope) list = list.filter(function (x) { return map[x.key] && map[x.key].cls === scope; });

      /* 一道题只更新一次：先算对全场的期望胜率与实际胜率，再统一落分。
         这样结果与批改顺序无关，也不会因为一道题里几十个两两对局把 K 烧完。 */
      var seen = {}, parts = [];
      list.forEach(function (x) {
        if (seen[x.key]) return;
        seen[x.key] = 1;
        var e = map[x.key];
        if (e) parts.push({ key: x.key, e: e, score: x.score });
      });
      var deltas = {};
      if (parts.length > 1) {
        parts.forEach(function (p) {
          var expected = 0, actual = 0;
          parts.forEach(function (q) {
            if (q === p) return;
            expected += 1 / (1 + Math.pow(10, (q.e.rating - p.e.rating) / 400));
            actual += p.score > q.score ? 1 : p.score < q.score ? 0 : 0.5;
          });
          var k = p.e.games < 5 ? 32 : p.e.games < 15 ? 24 : 16;
          deltas[p.key] = k * (actual - expected) / (parts.length - 1);
        });
      }
      parts.forEach(function (p) {
        if (deltas[p.key] !== undefined) {
          p.e.rating += deltas[p.key];
          p.e.games++;
        }
        p.e.ratingHistory.push({ aid: a.id, title: a.title, rating: Math.round(p.e.rating), score: p.score });
      });
    });

    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.status !== "done" || s.anon) return;
        var e = map[skey(s)];
        if (e) e.subs.push({ a: a, s: s, score: total(s) });
      });
    });
    Object.keys(map).forEach(function (k) {
      var e = map[k];
      e.subs.sort(function (x, y) { return String(x.s.submitted || "").localeCompare(String(y.s.submitted || "")); });
      var list = e.subs.map(function (x) { return x.score; });
      e.avg = list.length ? list.reduce(function (a, b) { return a + b; }, 0) / list.length : null;
      e.best = list.length ? Math.max.apply(null, list) : null;
      e.rating = Math.round(e.rating);
      e.count = list.length;
    });
    return map;
  }

  /* 题目难度是静态统计量：用“该次得分 − 该生此前均分”的中位数，
     再按样本量收缩。它不参与学生 Elo，也不做在线更新。 */
  function meanOf(list) {
    return list.length ? list.reduce(function (a, b) { return a + b; }, 0) / list.length : 0;
  }
  function medianOf(list) {
    if (!list.length) return 0;
    var a = list.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function assignmentDifficulty(a) {
    var cls = String(a.cls || "");
    var ai = S.assignments.indexOf(a);
    if (ai < 0) return null;
    var cohort = {};
    S.assignments.forEach(function (x, xi) {
      if (xi >= ai) return; // 只用这道题之前的数据，避免拿未来成绩当基线
      x.submissions.forEach(function (s) {
        if (s.status !== "done" || s.anon || !s.scores) return;
        var c = classOf(s, x);
        if (cls && c !== cls) return;
        var k = skey({ name: s.name, cls: c });
        if (!cohort[k]) cohort[k] = [];
        cohort[k].push({ aid: x.id, score: total(s) });
      });
    });

    var seen = {}, entries = [];
    a.submissions.forEach(function (s) {
      if (s.status !== "done" || s.anon || !s.scores) return;
      var c = classOf(s, a);
      if (cls && c !== cls) return;
      var k = skey({ name: s.name, cls: c });
      if (seen[k]) return;
      seen[k] = 1;
      entries.push({ key: k, score: total(s) });
    });
    if (entries.length < 8) return null;

    var prior = [];
    Object.keys(cohort).forEach(function (k) {
      cohort[k].forEach(function (x) { prior.push(x.score); });
    });
    if (prior.length < 5) return null;
    var mu = meanOf(prior);
    var residuals = [], withPrior = 0;
    entries.forEach(function (p) {
      var list = (cohort[p.key] || []).map(function (x) { return x.score; });
      if (list.length) withPrior++;
      var m = list.length ? meanOf(list) : mu;
      m = (m * list.length + mu * 3) / (list.length + 3);
      residuals.push(p.score - m);
    });
    if (withPrior < 5) return null;

    var gap = -medianOf(residuals); // 实际分 − 预期分为负 = 题目偏难；取反后正值越大越难
    var d = gap * entries.length / (entries.length + 8);
    return {
      n: entries.length,
      prior: withPrior,
      d: d,
      elo: Math.round(1000 + 25 * d),
      level: d >= 0.5 ? "偏难" : d <= -0.5 ? "偏易" : "适中",
      conf: entries.length >= 16 ? "较高" : "中等"
    };
  }
  function difficultyTag(a) {
    var d = assignmentDifficulty(a);
    if (!d) return "";
    return '<span class="tag" title="难度指数 ' + d.elo + '（基准 1000）· 样本 ' + d.n +
      ' 人 · 置信' + d.conf + '">难度 ' + d.level + " · " + d.n + " 人</span>";
  }

  function rankedByAvg(cls) {
    var map = studentIndex();
    var list = Object.keys(map).map(function (k) { return map[k]; });
    if (cls) list = list.filter(function (s) { return s.cls === cls; });
    list.sort(function (a, b) {
      var av = a.avg === null ? -1 : a.avg, bv = b.avg === null ? -1 : b.avg;
      return bv - av || (b.count || 0) - (a.count || 0) || a.name.localeCompare(b.name, "zh");
    });
    return list;
  }

  function rankedList(cls) {
    var map = studentIndex(cls || undefined);
    var list = Object.keys(map).map(function (k) { return map[k]; });
    if (cls) list = list.filter(function (s) { return s.cls === cls; });
    list.sort(function (a, b) {
      var ga = a.games > 0 ? 1 : 0, gb = b.games > 0 ? 1 : 0;
      if (ga !== gb) return gb - ga;
      return b.rating - a.rating || (b.avg || 0) - (a.avg || 0) || a.name.localeCompare(b.name, "zh");
    });
    return list;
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
        out.push({ assignmentId: a.id, sub: rec });
      });
    });
    if (!writeLS(key("subs.v2"), JSON.stringify(out))) {
      toast(S.user && !S.local ? "本地缓存空间不足，正在同步到服务器" : "本地存储不足：扫描件或作文未能保存");
    }
    queueSync();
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
    writeLS(key("assignments.v2"), JSON.stringify(list));
    queueSync();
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
    writeLS(key("deleted.v1"), JSON.stringify(S.deleted));
    queueSync();
  }
  function saveMetaOverride(a) {
    S.metaOverrides[a.id] = {
      title: a.title, cls: a.cls, term: a.term, type: a.type, due: a.due,
      requirement: a.requirement, points: a.points
    };
    writeLS(key("meta.v1"), JSON.stringify(S.metaOverrides));
    queueSync();
  }
  function savePrompts() { writeLS(key("prompts.v1"), JSON.stringify(S.prompts)); queueSync(); }
  function loadPrompts() {
    var raw = readLS(key("prompts.v1"));
    if (!raw) return;
    try { S.prompts = JSON.parse(raw) || {}; } catch (e) { S.prompts = {}; }
  }

  var STATE_FIELDS = ["status", "scores", "summary", "lever", "evidence", "task", "essay",
    "issues", "strengths", "upgrades", "chunks", "rewrite", "fixes", "merge",
    "gradedBy", "gradedAt", "comment", "cls", "no", "error", "anon", "needsReview", "scan", "handwriting", "usage", "jobId"];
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
    writeLS(key("states.v1"), JSON.stringify(map));
    queueSync();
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
      if (status === 429) toast("跨窗口同步暂缓：服务器限流，稍后自动重试");
      else if (!status || status >= 500) toast("跨窗口同步暂缓：连接失败，稍后自动重试");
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
    applyDeskState(state, rev, true);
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
      if (migrating && (diff.upA.length || diff.upS.length)) toast("已将本机数据迁移到服务器");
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
        toast("服务器同步失败：" + (e.message || "网络错误") + "，数据仍保存在本机");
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
  function navigate() {
    if (!resolveRoute()) return;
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
  window.addEventListener("beforeunload", function () {
    try {
      var had = false;
      S.assignments.forEach(function (a) {
        a.submissions.forEach(function (s) {
          if (s.status === "grading" || s.status === "queued") {
            s.status = "error";
            s.error = "批改中断（页面刷新/关闭），请重试";
            had = true;
          }
        });
      });
      if (had && S.job) {
        S.lastJob = { assignmentId: S.job.assignmentId || S.assignmentId, total: S.job.total, done: S.job.done, interrupted: true };
        saveLastJob();
        logEvent("grade.interrupted", { assignment: S.job.assignmentId, done: S.job.done, total: S.job.total });
      }
      saveCustom();
      saveStates();
    } catch (e) { }
  });

  /* ---------- topbar ---------- */
  function renderTopbar() {
    var active = S.route.name === "students" || S.route.name === "student" ? "students"
      : S.route.name === "usage" ? "usage" : S.route.name === "report" ? "report" : "desk";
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

  /* ---------- overview ---------- */
  function overviewHTML() {
    var all = [];
    S.assignments.forEach(function (a) { a.submissions.forEach(function (s) { all.push({ a: a, s: s }); }); });
    var done = all.filter(function (x) { return x.s.status === "done"; });
    var st = E.stats(done.map(function (x) { return x.s; }));
    var ranked = rankedList();
    var pending = all.length - done.length;

    var cards = S.assignments.map(function (a) {
      var d = a.submissions.filter(function (s) { return s.status === "done"; });
      var avg = d.length ? E.stats(d).avg.toFixed(1) : "—";
      var pct = a.submissions.length ? Math.round(d.length / a.submissions.length * 100) : 0;
      var diff = assignmentDifficulty(a);
      return '<a class="acard" href="#/a/' + esc(a.id) + '">' +
        '<div class="ac-top"><span class="tag">' + esc(a.type || "英语写作") + '</span>' + ((a.term || a.cls) ? '<span class="ac-term">' + esc(a.term || a.cls) + "</span>" : "") + "</div>" +
        "<h3>" + esc(a.title) + "</h3>" +
        '<div class="ac-meta">' + a.submissions.length + " 份 · 平均 " + avg + " · 待批 " + (a.submissions.length - d.length) + (diff ? " · 难度" + diff.level : "") + "</div>" +
        '<div class="ac-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="ac-foot"><span>' + d.length + "/" + a.submissions.length + " 已批</span><span>打开 →</span></div></a>";
    }).join("");

    var recent = done.slice().sort(function (x, y) {
      return String(y.s.submitted || "").localeCompare(String(x.s.submitted || ""));
    }).slice(0, 8).map(function (x) {
      var b = E.bandOf(total(x.s));
      return "<tr data-act=\"open\" data-id=\"" + esc(x.s.id) + '">' +
        '<td class="name">' + nameLink(x.s) + "</td>" +
        '<td class="muted">' + esc(x.a.title) + "</td>" +
        '<td class="num score">' + total(x.s) + "</td>" +
        '<td><span class="band band--' + b.id + '">' + b.name + "</span></td>" +
        '<td class="time">' + esc((x.s.submitted || "").slice(0, 10)) + "</td></tr>";
    }).join("");

    var topList = (S.showElo ? rankedList() : rankedByAvg()).filter(function (s) { return s.count > 0; }).slice(0, 5);
    var top = topList.map(function (s, i) {
      return '<a class="rankrow" href="#/student/' + encodeURIComponent(s.key) + '">' +
        '<span class="rn">' + (i + 1) + "</span>" +
        '<span class="rname">' + esc(s.name) + '<span class="rcls">' + esc(s.cls) + "</span></span>" +
        '<span class="rval">' + (S.showElo ? s.rating : (s.avg === null ? "—" : s.avg.toFixed(1))) + "</span></a>";
    }).join("");

    return '' +
      '<div class="desk-head"><div><div class="eyebrow">教学总览 · ' + esc(today()) + '</div><h1 class="assignment">工作台</h1>' +
      '<div class="chips"><span class="tag">' + S.assignments.length + ' 次作业</span><span class="tag">' + done.length + " 份已批</span>" +
      '<span class="tag">' + ranked.length + " 名学生</span>" + (pending ? '<span class="tag tag--blue">' + pending + " 份待批</span>" : "") + "</div></div>" +
      '<div class="desk-actions"><a class="btn btn--line" href="#/students">学生榜</a>' +
      '<button class="btn btn--primary" data-act="new-assignment">' + ICON.plus + "新建题目</button></div></div>" +

      '<section class="stats">' +
      '<div class="stat"><span class="stat-k">作业</span><span class="stat-v">' + S.assignments.length + '<span class="unit">次</span></span></div>' +
      '<div class="stat"><span class="stat-k">已批改</span><span class="stat-v">' + done.length + '<em>/ ' + all.length + "</em></span></div>" +
      '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.done ? st.avg.toFixed(1) : "—") + '<span class="unit">/ 20</span></span></div>' +
      '<div class="stat"><span class="stat-k">学生</span><span class="stat-v">' + ranked.length + '<span class="unit">人</span></span></div>' +
      "</section>" +

      '<div class="overview-grid">' +
      '<div class="ov-main">' +
      '<div class="assign-grid">' + cards + '<button class="acard acard--add" data-act="new-assignment"><span>＋</span>新建题目</button></div>' +
      '<section class="panel"><div class="panel-h"><span class="panel-t">最近批改</span><span class="count">' + done.length + " 份</span></div>" +
      (recent ? '<div class="table-wrap"><table class="tbl ov-table"><thead><tr><th>学生</th><th>作业</th><th class="num">得分</th><th>档位</th><th>时间</th></tr></thead><tbody>' + recent + "</tbody></table></div>" : '<div class="empty">还没有批改记录。</div>') +
      "</section></div>" +
      '<aside class="rail">' +
      '<section class="panel"><div class="panel-h"><span class="panel-t">学生榜</span><a class="linkbtn" href="#/students">全部</a></div>' +
      '<div class="ranklist">' + (top || '<div class="empty tiny">还没有学生数据。</div>') + "</div>" +

      '<section class="panel"><div class="panel-h"><span class="panel-t">批改口径</span></div>' +
      '<div class="rail-body"><p class="rail-note">五维：内容 6 · 逻辑 4 · 语法 5 · 词汇 3 · 标点 2。提示词可以在「编辑题目」里修改。</p>' +
      '<div class="rowflex" style="margin-top:10px"><button class="btn btn--ghost btn--sm" data-act="settings">模型设置</button></div></div></section>' +
      "</aside></div>";
  }

  var DD_CHEV = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';
  function ddHTML(id, value, items) {
    var cur = items.filter(function (i) { return String(i.v) === String(value); })[0] || items[0] || { label: "" };
    return '<div class="dd" data-dd="' + id + '">' +
      '<button type="button" class="dd-btn" data-act="dd-toggle" data-dd="' + id + '"><span>' + esc(cur.label) + "</span>" + DD_CHEV + "</button>" +
      '<div class="dd-menu" hidden>' + items.map(function (i) {
        return '<button type="button" data-act="dd-pick" data-dd="' + id + '" data-value="' + esc(i.v) + '"' + (String(i.v) === String(value) ? ' class="on"' : "") + ">" + esc(i.label) + "</button>";
      }).join("") + "</div></div>";
  }
  function closeAllDD() {
    $$(".dd-menu").forEach(function (m) { m.hidden = true; });
    $$(".dd").forEach(function (d) { d.classList.remove("open"); });
  }

  function aMeta(a) {
    var parts = [];
    if (a.term) parts.push(a.term);
    if (a.cls) parts.push(a.cls);
    if (a.type) parts.push(a.type);
    return parts.join(" · ") || "英语写作";
  }
  function deskClassFilterHTML(subs) {
    var classes = [];
    subs.forEach(function (s) { var c = s.cls || ""; if (c && classes.indexOf(c) < 0) classes.push(c); });
    var items = [{ v: "", label: "全部班级" }].concat(classes.map(function (c) { return { v: c, label: c }; }));
    return ddHTML("desk-class", S.deskClassFilter, items);
  }

  /* ---------- desk ---------- */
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
      jobbar = '<div class="jobbar jobbar--recover"><span>正在恢复批改结果 · 已恢复 ' + S.recoverDone + "/" + S.recoverTotal + '</span><span class="track"><span class="fill" style="width:' + (S.recoverTotal ? Math.round(S.recoverDone / S.recoverTotal * 100) : 0) + '%"></span></span></div>';
    } else if (S.lastJob && S.lastJob.assignmentId === a.id && S.lastJob.interrupted) {
      var lp = S.lastJob.total ? Math.round(S.lastJob.done / S.lastJob.total * 100) : 0;
      jobbar = '<div class="jobbar jobbar--err"><span>上次批改中断 · ' + S.lastJob.done + "/" + S.lastJob.total + '</span><span class="track"><span class="fill" style="width:' + lp + '%"></span></span><button class="linkbtn" data-act="grade-all">重试失败项</button></div>';
    }

    var pts = a.points.map(function (p) { return "<li><span>" + esc(p.t) + "</span></li>"; }).join("");

    return '' +
      '<div class="crumb"><a href="#/">工作台</a><span class="sep">/</span><span class="now">' + esc(a.title) + "</span></div>" +
      '<div class="desk-head"><div class="desk-title">' +
      '<div class="eyebrow">' + esc(aMeta(a)) + "</div>" +
      '<h1 class="assignment">' + esc(a.title) + "</h1>" +
      '<div class="chips"><span class="tag">20 分制 · 五维</span>' + difficultyTag(a) + '<span class="tag">' + subs.length + " 份</span>" + (a.due ? '<span class="tag">截止 ' + esc(a.due) + "</span>" : "") +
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
      '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.done ? st.avg.toFixed(1) : "—") + '<span class="unit">/ 20</span></span></div>' +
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

  function statusPill(s) {
    if (s.status === "done") return '<span class="pill pill--done"><i></i>已批改</span>';
    if (s.status === "queued") return '<span class="pill pill--queued"><i></i>排队中</span>';
    if (s.status === "grading") return '<span class="pill pill--grading"><i></i>' + (S.recovering ? "恢复中" : "批改中") + "</span>";
    if (s.status === "error") return '<span class="pill pill--error"><i></i>失败</span>';
    return '<span class="pill pill--wait"><i></i>待批改</span>';
  }

  function nameLink(sub) {
    if (sub.anon) return esc(sub.name || "未命名");
    return '<a class="linkname" href="#/student/' + encodeURIComponent(skey(sub)) + '" data-act="student" data-key="' + esc(skey(sub)) + '">' + esc(sub.name || "未命名") + "</a>";
  }

  /* ---------- detail ---------- */
  function detailHTML(a, sub) {
    var done = sub.status === "done";
    var tot = done ? total(sub) : 0;
    var band = E.bandOf(tot);
    var notes = done ? E.annotationsOf(sub) : [];
    var words = wordsOf(sub);

    var queue = a.submissions.map(function (s, i) {
      var on = s.id === sub.id;
      var label = s.status === "done" ? "已批改" : s.status === "grading" ? "批改中" : s.status === "queued" ? "排队中" : s.status === "error" ? "失败" : "待批改";
      var cls = s.status === "done" ? "done" : s.status === "grading" ? "wip" : s.status === "error" ? "err" : "wait";
      return '<div class="q' + (on ? " on" : "") + '" role="link" tabindex="0" data-act="open" data-id="' + esc(s.id) + '"><span class="q-no">' + pad2(i + 1) + '</span><span class="q-nm">' + nameLink(s) + '</span><span class="s ' + cls + '">' + label + "</span></div>";
    }).join("");

    var history = [];
    S.assignments.forEach(function (as) {
      as.submissions.forEach(function (s) {
        if (s.name === sub.name && String(s.no) === String(sub.no) && s.status === "done") {
          history.push({ id: s.id, title: as.title, score: total(s), cur: s.id === sub.id });
        }
      });
    });

    var scanStrip = "";
    if (sub.scan && sub.scan.length) {
      scanStrip = '<div class="scan-strip">' + sub.scan.map(function (u, i) {
        return '<button type="button" class="scan-thumb" data-act="view-scan" data-src="' + esc(u) + '" title="查看扫描件 ' + (i + 1) + '"><img src="' + esc(u) + '" alt="扫描件 ' + (i + 1) + '"></button>';
      }).join("") + "</div>";
    }
    var essayPaper = '<div class="paper">' + scanStrip + '<div class="essay-title">' + esc(sub.essay.title || a.title) + "</div>" + E.renderEssay(sub) + "</div>";

    var notice = "";
    if (sub.status === "error") {
      notice = '<div class="pending-note pending-note--err"><div><b>批改失败</b> ' + esc(sub.error || "模型接口返回异常。") + '</div><button class="btn btn--ghost btn--sm" data-act="grade-one" data-id="' + esc(sub.id) + '">重试</button></div>';
    } else if (sub.status === "grading") {
      notice = '<div class="pending-note"><div><b>' + (S.recovering ? "正在恢复批改结果" : "正在批改") + '</b> 完成后会自动刷新，请稍候。</div><span class="mono tiny" style="letter-spacing:.18em">' + (S.recovering ? "RECOVERING" : "WAITING") + "</span></div>";
    } else if (sub.status === "queued") {
      notice = '<div class="pending-note"><div><b>排队中</b> 并行批改位已满，轮到它会自动开始。</div><span class="mono tiny" style="letter-spacing:.18em">QUEUED</span></div>';
    } else if (!done) {
      notice = '<div class="pending-note"><div><b>等待批改</b> 正文和扫描件已保存，点右侧开始。</div><button class="btn btn--primary btn--sm" data-act="grade-one" data-id="' + esc(sub.id) + '">开始批改</button></div>';
    }

    var center;
    if (!done) {
      center = notice + essayPaper;
    } else if (S.tab === "report") {
      center = '<div class="report-wrap">' + E.reportHTML(sub) + "</div>";
    } else {
      center = essayPaper + '<div class="notes"><div class="panel-t" style="margin-bottom:2px">批注 · ' + notes.length + ' 条</div>' + E.noteList(sub) + "</div>";
    }
    var rows = DESK.rubric.map(function (r) {
      var v = sub.scores ? sub.scores[r.key] : 0;
      return '<div class="score-row" data-k="' + r.key + '"><label>' + esc(r.label) + '</label>' +
        '<div class="stepper"><button data-act="step" data-k="' + r.key + '" data-d="-1" aria-label="减">−</button>' +
        '<input value="' + v + '" data-k="' + r.key + '" inputmode="numeric" aria-label="' + esc(r.short) + '">' +
        '<button data-act="step" data-k="' + r.key + '" data-d="1" aria-label="加">+</button></div>' +
        '<span class="max">/' + r.max + "</span></div>";
    }).join("");

    var waitRows = DESK.rubric.map(function (r) {
      return '<div class="score-row score-row--wait"><label>' + esc(r.label) + '</label><span class="wait-val">—</span><span class="max">/' + r.max + "</span></div>";
    }).join("");
    var rubric = done
      ? '<div class="score-list">' + rows + "</div>" +
        '<div class="total-row"><b data-total>' + tot + '</b><span class="of">/ 20</span><span class="band band--' + band.id + '" data-band>' + band.name + "</span></div>" +
        '<p class="band-note" data-bandnote>' + esc(band.range ? band.name + " " + band.range + " · " + band.note : "未达档") + "</p>" +
        '<div class="comment-field" style="margin-top:10px"><label>总评</label><textarea data-comment placeholder="写一点只有读过全文才说得出来的话……">' + esc(sub.comment || "") + "</textarea></div>" +
        '<div class="rubric-actions"><button class="btn btn--line" data-act="save-comment">保存评分</button><button class="btn btn--primary" data-act="to-report">生成报告</button></div>'
      : '<div class="score-list rubric-wait">' + waitRows + '</div><p class="rubric-hint">' + (sub.status === "grading" ? (S.recovering ? "正在恢复批改结果…" : "批改中…") : sub.status === "queued" ? "排队中，轮到后自动开始" : "批改后显示五维得分，可再微调") + "</p>";

    var hist = history.length > 1
      ? '<div class="history"><span>该生历次：</span>' + history.map(function (h) {
          return '<a class="' + (h.cur ? "now" : "") + '" href="#/s/' + h.id + '" title="' + esc(h.title) + '">' + h.score + "</a>";
        }).join("") + "</div>"
      : "";

    return '' +
      '<div class="crumb"><a href="#/">工作台</a><span class="sep">/</span><a href="#/a/' + esc(a.id) + '">' + esc(a.title) + '</a><span class="sep">/</span><span class="now">' + esc(sub.name) + "</span></div>" +
      '<header class="dhead"><div><h2>' + nameLink(sub) + '<span class="no">' + esc(sub.no) + "</span></h2>" +
      '<div class="chips">' + statusPill(sub) + '<span class="tag">' + words + ' 词</span><span class="tag">' + esc(sub.time) + ' 提交</span>' +
      '<span class="tag">' + esc(sub.cls || a.cls) + "</span>" +
      (sub.gradedBy ? '<span class="tag tag--blue">' + esc(sub.gradedBy) + "</span>" : "") + "</div>" + hist + "</div>" +
      '<div class="dhead-actions"><button class="btn btn--ghost" data-act="edit-sub-meta" data-id="' + esc(sub.id) + '">姓名/班级</button>' +
      '<button class="btn btn--ghost" data-act="back">返回</button>' +
      '<button class="btn btn--line" data-act="export-one-md">导出 MD</button>' +
      '<button class="btn btn--line" data-act="export-pdf-one">导出 PDF</button>' +
      (done && S.ai.configured ? '<button class="btn btn--primary" data-act="regrade" data-id="' + esc(sub.id) + '">重新批改</button>' : "") +
      '<button class="btn btn--danger" data-act="delete-sub" data-id="' + esc(sub.id) + '">删除</button>' +
      "</div></header>" +

      '<div class="dgrid">' +
      '<aside class="panel queue"><div class="panel-h"><span class="panel-t">本作业</span><span class="count">' + a.submissions.length + ' 份</span></div>' +
      '<div class="q-list">' + queue + "</div>" +
      '<div class="queue-foot"><span>按提交时间</span><span>已批 ' + a.submissions.filter(function (s) { return s.status === "done"; }).length + "</span></div></aside>" +

      '<section class="panel essay-panel"><div class="tabs">' +
      '<button class="tab' + (!done || S.tab === "essay" ? " on" : "") + '" data-act="tab" data-tab="essay">原文与批注<span class="n">' + notes.length + '</span></button>' +
      (done ? '<button class="tab' + (S.tab === "report" ? " on" : "") + '" data-act="tab" data-tab="report">批改报告</button>' : '<span class="tab tab--muted">批改后可查看报告</span>') +
      '<span style="margin-left:auto;display:flex;align-items:center;padding-right:10px" class="tiny muted">' + (done ? (sub.issues ? sub.issues.length : 0) + " 个问题 · " + notes.length + " 条批注" : (sub.status === "grading" ? "批改中" : "待批改")) + "</span></div>" +
      center + "</section>" +

      '<aside class="panel rubric"><div class="panel-h"><span class="panel-t">评分</span><span class="count">满分 20</span></div>' + rubric + "</aside>" +
      "</div>";
  }

  /* ---------- student ---------- */
  function studentHTML(key) {
    var idx = studentIndex();
    var st = idx[key] || null;
    if (!st) {
      var byName = Object.keys(idx).map(function (k) { return idx[k]; }).filter(function (x) { return x.name === key; });
      if (byName.length === 1) st = byName[0];
    }
    if (!st) {
      return '<div class="empty"><b>没有这个学生的数据</b>回到学生榜看看。<br><br><a class="btn btn--line" href="#/students">学生榜</a></div>';
    }
    key = st.key;
    var ranked = S.showElo ? rankedList() : rankedByAvg();
    var rank = st.count ? ranked.filter(function (x) { return x.count > 0; }).findIndex(function (x) { return x.key === key; }) + 1 : null;
    var classIdx = st.cls ? studentIndex(st.cls) : {};
    var cst = classIdx[key] || null;
    var classList = (S.showElo ? rankedList(st.cls) : rankedByAvg(st.cls)).filter(function (x) { return x.count > 0; });
    var classRank = classList.findIndex(function (x) { return x.key === key; }) + 1;
    var inRoster = !!S.roster.find(function (r) { return String(r.name) === String(st.name) && (!r.no || !st.no || String(r.no) === String(st.no)); });

    var useClass = S.showElo && !!(cst && cst.games > 0);
    var history = st.subs.slice();
    var ratingHistory = S.showElo ? (useClass ? cst.ratingHistory : st.ratingHistory) : [];
    var classRating = useClass ? cst.rating : null;
    var startIdx = chartWindowStart(history);
    var shown = history.slice(startIdx);
    var rangeCtrl = chartRangeControl(history.length);
    var scoreSvg = scoreChartSVG(shown, startIdx, !S.showElo && window.innerWidth >= 900);
    var ratingPts = S.showElo ? ratingPointsFor(shown, ratingHistory) : [];
    var ratingSvg = S.showElo ? ratingChartSVG(ratingPts, shown, startIdx) : "";
    var lastScore = shown.length ? shown[shown.length - 1].score : null;
    var avgShown = shown.length ? shown.reduce(function (sum, h) { return sum + h.score; }, 0) / shown.length : null;
    var scoreRead = "<b>" + (lastScore === null ? "—" : lastScore) + "</b>" +
      (avgShown === null ? "" : "<em>均分 " + avgShown.toFixed(1) + "</em>");
    var ratingRead = "<em>暂无可比较记录</em>";
    if (ratingPts.length) {
      var lastRating = ratingPts[ratingPts.length - 1].rating;
      var deltaRating = lastRating - ratingPts[0].rating;
      ratingRead = "<b>" + lastRating + "</b>" + (ratingPts.length > 1
        ? '<em class="' + (deltaRating > 0 ? "is-up" : deltaRating < 0 ? "is-down" : "") + '" title="窗口内变化 ' +
          (deltaRating > 0 ? "+" : "") + deltaRating + '">' +
          (deltaRating > 0 ? "+" : "") + deltaRating + "</em>"
        : "<em>仅 1 次可比</em>");
    }

    var rows = history.map(function (h) {
      var b = E.bandOf(h.score);
      return "<tr data-act=\"open\" data-id=\"" + esc(h.s.id) + '">' +
        '<td class="name">' + esc(h.a.title) + "</td>" +
        '<td class="muted">' + esc(h.a.term || "—") + "</td>" +
        '<td class="num score">' + h.score + "</td>" +
        '<td><span class="band band--' + b.id + '">' + b.name + "</span></td>" +
        '<td class="time">' + esc((h.s.submitted || "").slice(0, 10)) + "</td>" +
        '<td class="go">→</td></tr>';
    }).join("");

    var multiClass = classesList().filter(function (c) { return c && c !== "未分班"; }).length > 1;
    var statsHtml = S.showElo
      ? (multiClass
        ? '<section class="stats">' +
          '<div class="stat" title="全年级所有班级混合比较，只用于跨班排序"><span class="stat-k">等级分 · 全年级混合</span><span class="stat-v">' + st.rating + '<em>Elo</em></span></div>' +
          '<div class="stat" title="只在本班内比较；学生页走势使用这个"><span class="stat-k">等级分 · 本班</span><span class="stat-v">' + (classRating === null ? "—" : classRating) + '<span class="unit">' + esc(st.cls) + "</span></span></div>" +
          '<div class="stat"><span class="stat-k">全年级排名</span><span class="stat-v">' + (rank || "—") + '<span class="unit">' + (cst && cst.games ? "班内第 " + classRank : "班内未比较") + "</span></span></div>" +
          '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.avg === null ? "—" : st.avg.toFixed(1)) + '<span class="unit">/ 20</span></span></div>' +
          "</section>"
        : '<section class="stats">' +
          '<div class="stat"><span class="stat-k">等级分</span><span class="stat-v">' + (classRating === null ? st.rating : classRating) + '<em>Elo</em></span></div>' +
          '<div class="stat"><span class="stat-k">班内排名</span><span class="stat-v">' + (cst && cst.games ? classRank : "—") + '<span class="unit">' + (cst && cst.games ? "共 " + classList.length + " 人" : "班内未比较") + "</span></span></div>" +
          '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.avg === null ? "—" : st.avg.toFixed(1)) + '<span class="unit">/ 20</span></span></div>' +
          '<div class="stat"><span class="stat-k">提交</span><span class="stat-v">' + (st.count || 0) + '<span class="unit">份</span></span></div>' +
          "</section>")
      : '<section class="stats">' +
        '<div class="stat"><span class="stat-k">总榜排名</span><span class="stat-v">' + (rank || "—") + '<span class="unit">按平均分</span></span></div>' +
        '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.avg === null ? "—" : st.avg.toFixed(1)) + '<span class="unit">/ 20</span></span></div>' +
        '<div class="stat"><span class="stat-k">提交</span><span class="stat-v">' + (st.count || 0) + '<span class="unit">份</span></span></div>' +
        '<div class="stat"><span class="stat-k">最好成绩</span><span class="stat-v">' + (st.best === null ? "—" : st.best) + "</span></div>" +
        "</section>";

    var spanNote = startIdx > 0
      ? "显示最近 " + shown.length + " 次（第 " + (startIdx + 1) + "–" + history.length + " 次）"
      : "显示全部 " + history.length + " 次";
    var trendNote = spanNote + "。分数纵轴固定 0–20" +
      (S.showElo ? "；等级分以 1000 为基准、纵轴随当前窗口自动缩放，每道题按班内表现更新一次，未命名提交不计" : "") + "。";
    var chartPanel = '<section class="panel"><div class="panel-h"><span class="panel-t">成绩走势</span>' +
      '<span class="count">' + history.length + ' 次</span><div class="right">' + rangeCtrl + "</div></div>" +
      (history.length
        ? '<div class="trend-grid' + (S.showElo ? "" : " trend-grid--single") + '">' +
            '<div class="trend-cell"><div class="trend-head"><span class="trend-k">分数</span><span class="trend-read">' + scoreRead + "</span></div>" + scoreSvg + "</div>" +
            (S.showElo
              ? '<div class="trend-cell"><div class="trend-head"><span class="trend-k">等级分' + (useClass ? " · 班内" : "") + '</span><span class="trend-read">' + ratingRead + "</span></div>" + ratingSvg + "</div>"
              : "") +
          "</div>"
        : '<div class="chart-empty">还没有已批改的作业。</div>') +
      '<div class="trend-note">' + trendNote + "</div></section>";

    var analytics = history.length
      ? '<div class="stu-analytics">' + bandPanel(history) + dimsPanel(history, st) + weakPanel(history) + "</div>"
      : "";

    return '' +
      '<div class="crumb"><a href="#/">工作台</a><span class="sep">/</span><a href="#/students">学生榜</a><span class="sep">/</span><span class="now">' + esc(st.name) + "</span></div>" +
      '<header class="dhead"><div><h2>' + esc(st.name) + '<span class="no">' + esc(st.no || "—") + "</span></h2>" +
      '<div class="chips"><span class="tag">' + esc(st.cls) + '</span>' + (S.showElo ? '<span class="tag">等级分 ' + st.rating + "</span>" : "") + '<span class="tag">' + (st.count || 0) + " 次作业</span>" +
      (inRoster ? '<span class="tag tag--blue">名单内</span>' : '<span class="tag">不在名单</span>') + "</div></div>" +
      '<div class="dhead-actions">' + ddHTML("student-class-dd", st.cls, classDDItems(st.cls)) +
      (inRoster ? "" : '<button class="btn btn--line" data-act="add-to-roster" data-key="' + esc(st.key) + '">加入名单</button>') +
      '<a class="btn btn--line" href="#/students">返回学生榜</a></div></header>' +

      statsHtml +
      chartPanel +
      analytics +

      '<section class="panel" style="margin-top:16px"><div class="panel-h"><span class="panel-t">历次作业</span><span class="count">' + history.length + " 份</span></div>" +
      (rows ? '<div class="table-wrap"><table class="tbl"><thead><tr><th>作业</th><th>学期</th><th class="num">得分</th><th>档位</th><th>时间</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>" : '<div class="empty">还没有已批改的作业。</div>') +
      "</section>";
  }

  /* ---------- student trends & analytics ---------- */
  function chartWindowStart(history) {
    var r = Number(S.chartRange) || 0;
    return r && history.length > r ? history.length - r : 0;
  }

  function chartRangeControl(n) {
    if (n <= 10) return "";
    var saved = Number(S.chartRange) || 0;
    var opts = [10];
    if (n > 20) opts.push(20);
    opts.push(0);
    var active = saved && n > saved ? saved : 0;
    return '<div class="chart-range" role="group" aria-label="走势范围">' + opts.map(function (r) {
      return '<button type="button" class="seg-mini' + (r === active ? " on" : "") + '" data-act="chart-range" data-range="' +
        r + '" aria-pressed="' + (r === active) + '">' + (r ? "近 " + r : "全部") + "</button>";
    }).join("") + "</div>";
  }

  function chartDate(v) {
    var d = String(v || "");
    return d.length >= 10 ? d.slice(5, 10) : "";
  }

  function chartTicks(n, max) {
    var out = [], i;
    if (n <= 0) return out;
    if (n <= max) {
      for (i = 0; i < n; i++) out.push(i);
      return out;
    }
    var step = Math.ceil((n - 1) / (max - 1));
    for (i = 0; i < n; i += step) out.push(i);
    if (out[out.length - 1] !== n - 1) {
      if ((n - 1) - out[out.length - 1] < step * 0.6) out[out.length - 1] = n - 1;
      else out.push(n - 1);
    }
    return out;
  }

  function chartX(i, n, L, R, W) {
    var pw = W - L - R;
    return n <= 1 ? L + pw / 2 : L + pw * i / (n - 1);
  }

  function avgScores(list) {
    if (!list.length) return null;
    return list.reduce(function (sum, h) { return sum + h.score; }, 0) / list.length;
  }

  function scoreChartSVG(history, startIdx, wide) {
    var W = wide ? 1000 : 560, H = wide ? 280 : 230;
    var L = wide ? 40 : 32, R = wide ? 60 : 44, T = wide ? 18 : 14, B = wide ? 38 : 32;
    var n = history.length;
    if (!n) return '<div class="chart-empty">还没有已批改的作业。</div>';
    function x(i) { return chartX(i, n, L, R, W); }
    function y(v) { return T + (H - T - B) * (1 - Math.max(0, Math.min(20, v)) / 20); }
    var avg = avgScores(history);
    var grid = [0, 5, 10, 15, 20].map(function (v) {
      return '<line x1="' + L + '" y1="' + y(v).toFixed(1) + '" x2="' + (W - R) + '" y2="' + y(v).toFixed(1) + '" class="grid"/>' +
        '<text x="' + (L - 7) + '" y="' + (y(v) + 3.4).toFixed(1) + '" class="axis" text-anchor="end">' + v + "</text>";
    }).join("");
    var path = history.map(function (h, i) {
      return (i ? "L" : "M") + x(i).toFixed(1) + " " + y(h.score).toFixed(1);
    }).join(" ");
    var dots = history.map(function (h, i) {
      var date = chartDate(h.s && h.s.submitted);
      var tip = "第 " + (startIdx + i + 1) + " 次 · " + h.a.title + (date ? " · " + date : "") + " · " + h.score + " 分";
      return '<circle class="chart-hit" cx="' + x(i).toFixed(1) + '" cy="' + y(h.score).toFixed(1) + '" r="12" data-tip="' + esc(tip) + '"><title>' + esc(tip) + "</title></circle>" +
        '<circle class="dot" cx="' + x(i).toFixed(1) + '" cy="' + y(h.score).toFixed(1) + '" r="' + (i === n - 1 ? 3.8 : 3.2) + '"/>' +
        (n <= 9 || i === n - 1
          ? '<text x="' + x(i).toFixed(1) + '" y="' + (y(h.score) + 15).toFixed(1) + '" class="val" text-anchor="middle">' + h.score + "</text>"
          : "");
    }).join("");
    var labels = chartTicks(n, 7).map(function (i) {
      var d = chartDate(history[i].s && history[i].s.submitted);
      return '<text x="' + x(i).toFixed(1) + '" y="' + (H - 9) + '" class="axis" text-anchor="middle">' +
        esc(d || "#" + (startIdx + i + 1)) + "</text>";
    }).join("");
    return '<svg viewBox="0 0 ' + W + " " + H + '" class="chart" role="img" aria-label="分数走势">' +
      grid + '<line class="avg-line" x1="' + L + '" y1="' + y(avg).toFixed(1) + '" x2="' + (W - R) + '" y2="' + y(avg).toFixed(1) + '"/>' +
      '<path d="' + path + '" class="line"/>' + dots + labels + "</svg>";
  }

  function ratingPointsFor(shown, ratingHistory) {
    var byAid = {};
    (ratingHistory || []).forEach(function (r) {
      if (typeof r.rating === "number") byAid[r.aid] = r.rating;
    });
    var out = [], carry = null;
    shown.forEach(function (h, i) {
      if (typeof byAid[h.a.id] === "number") carry = byAid[h.a.id];
      if (carry !== null) out.push({ i: i, h: h, rating: carry });
    });
    return out;
  }

  function ratingScale(vals) {
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi === lo) {
      lo -= 15; hi += 15;
    } else {
      var pad = Math.max(6, Math.round((hi - lo) * 0.18));
      lo -= pad; hi += pad;
    }
    if (hi - lo < 30) {
      var mid = (lo + hi) / 2;
      lo = mid - 15; hi = mid + 15;
    }
    var raw = (hi - lo) / 4;
    var steps = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
    var step = steps[steps.length - 1];
    for (var i = 0; i < steps.length; i++) {
      if (steps[i] >= raw * 0.7) { step = steps[i]; break; }
    }
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    if ((hi - lo) / step > 8) {
      step *= 2;
      lo = Math.floor(lo / step) * step;
      hi = Math.ceil(hi / step) * step;
    }
    return { lo: lo, hi: hi, step: step };
  }

  function ratingChartSVG(points, shown, startIdx) {
    if (!points.length) {
      return '<div class="chart-empty">还没有可比较的等级分记录。<br>同班有两人以上批改后，这里才会出现曲线。</div>';
    }
    var W = 560, H = 230, L = 32, R = 44, T = 14, B = 32;
    var n = shown.length;
    var vals = points.map(function (p) { return p.rating; });
    var sc = ratingScale(vals);
    function x(i) { return chartX(i, n, L, R, W); }
    function y(v) { return T + (H - T - B) * (1 - (v - sc.lo) / (sc.hi - sc.lo)); }
    var grid = "";
    for (var v = sc.hi; v >= sc.lo - 0.001; v -= sc.step) {
      grid += '<line x1="' + L + '" y1="' + y(v).toFixed(1) + '" x2="' + (W - R) + '" y2="' + y(v).toFixed(1) + '" class="grid"/>' +
        '<text x="' + (L - 7) + '" y="' + (y(v) + 3.4).toFixed(1) + '" class="axis" text-anchor="end">' + Math.round(v) + "</text>";
    }
    var path = points.map(function (p, k) {
      return (k ? "L" : "M") + x(p.i).toFixed(1) + " " + y(p.rating).toFixed(1);
    }).join(" ");
    var dots = points.map(function (p, k) {
      var date = chartDate(p.h.s && p.h.s.submitted);
      var tip = "第 " + (startIdx + p.i + 1) + " 次 · " + p.h.a.title + (date ? " · " + date : "") + " · 等级分 " + p.rating + " · 分数 " + p.h.score;
      return '<circle class="chart-hit" cx="' + x(p.i).toFixed(1) + '" cy="' + y(p.rating).toFixed(1) + '" r="12" data-tip="' + esc(tip) + '"><title>' + esc(tip) + "</title></circle>" +
        '<circle class="dot-r" cx="' + x(p.i).toFixed(1) + '" cy="' + y(p.rating).toFixed(1) + '" r="' + (k === points.length - 1 ? 3.6 : 2.9) + '"/>';
    }).join("");
    var labels = chartTicks(n, 7).map(function (i) {
      var d = chartDate(shown[i].s && shown[i].s.submitted);
      return '<text x="' + x(i).toFixed(1) + '" y="' + (H - 9) + '" class="axis" text-anchor="middle">' + esc(d || "#" + (startIdx + i + 1)) + "</text>";
    }).join("");
    var last = points[points.length - 1];
    var lastLabel = '<text x="' + (x(last.i) + 6).toFixed(1) + '" y="' + (y(last.rating) + 3.4).toFixed(1) + '" class="val-r" text-anchor="start">' + last.rating + "</text>";
    return '<svg viewBox="0 0 ' + W + " " + H + '" class="chart" role="img" aria-label="等级分走势">' +
      grid + '<path d="' + path + '" class="line-r"/>' + dots + lastLabel + labels + "</svg>";
  }

  function bandPanel(history) {
    var n = history.length;
    var counts = {};
    history.forEach(function (h) {
      var id = E.bandOf(h.score).id;
      counts[id] = (counts[id] || 0) + 1;
    });
    var bands = DESK.bands || [];
    var top = null;
    bands.forEach(function (b) { if (!top || (counts[b.id] || 0) > (counts[top.id] || 0)) top = b; });
    var rows = bands.map(function (b) {
      var c = counts[b.id] || 0;
      var pct = n ? c * 100 / n : 0;
      return '<div class="bar-row"><span>' + esc(b.name) + ' <em class="bar-rng">' + esc(b.range) + '</em></span>' +
        '<span class="bar-track"><i class="bar-fill band-fill-' + b.id + '" style="width:' + pct.toFixed(1) + '%"></i></span>' +
        '<span class="n">' + c + "</span></div>";
    }).join("");
    var recent = avgScores(history.slice(-5));
    var older = history.length > 5 ? avgScores(history.slice(-10, -5)) : null;
    var delta = recent !== null && older !== null ? recent - older : null;
    var foot = "主要落在 " + esc(top.name) + "（" + Math.round((counts[top.id] || 0) * 100 / n) + "%）" +
      (recent === null ? "" : " · 近 " + Math.min(5, n) + " 次均分 <b>" + recent.toFixed(1) + "</b>" +
        (delta === null ? "" : ' <span class="' + (delta > 0.05 ? "up" : delta < -0.05 ? "down" : "") + '">(' +
          (delta > 0 ? "+" : "") + delta.toFixed(1) + ")</span>"));
    return '<section class="panel"><div class="panel-h"><span class="panel-t">分数段</span><span class="count">' + n + ' 次</span></div>' +
      '<div class="stu-body"><div class="bars stu-bars">' + rows + "</div></div>" +
      '<div class="panel-foot">' + foot + "</div></section>";
  }

  function classDimAvgs(cls, key) {
    var sums = {}, count = 0;
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.status !== "done" || s.anon || !s.scores) return;
        var c = classOf(s, a);
        if (skey({ name: s.name, cls: c }) === key) return;
        if (c !== cls) return;
        count++;
        DESK.rubric.forEach(function (r) {
          sums[r.key] = (sums[r.key] || 0) + (Number(s.scores[r.key]) || 0);
        });
      });
    });
    if (!count) return null;
    var out = { __n: count };
    DESK.rubric.forEach(function (r) { out[r.key] = (sums[r.key] || 0) / count; });
    return out;
  }

  function dimsPanel(history, st) {
    var list = history.map(function (h) { return h.s.scores; }).filter(function (s) { return !!s; });
    var n = list.length;
    var peers = classDimAvgs(st.cls, st.key);
    var dims = DESK.rubric.map(function (r) {
      var avg = 0;
      list.forEach(function (s) { avg += Number(s[r.key]) || 0; });
      return { key: r.key, label: r.short || r.label, max: r.max, avg: n ? avg / n : 0 };
    });
    var lowest = dims.slice().sort(function (a, b) { return a.avg / a.max - b.avg / b.max; })[0];
    var rows = dims.map(function (d) {
      var pct = d.max ? Math.max(0, Math.min(100, d.avg / d.max * 100)) : 0;
      var mark = peers && typeof peers[d.key] === "number"
        ? '<i class="avg-mark" style="left:' + Math.max(0, Math.min(100, peers[d.key] / d.max * 100)).toFixed(1) + '%" title="班均 ' + peers[d.key].toFixed(1) + '"></i>'
        : "";
      return '<div class="bar-row"><span>' + esc(d.label) + '</span>' +
        '<span class="bar-track">' + mark + '<i class="bar-fill" style="width:' + pct.toFixed(1) + '%"></i></span>' +
        '<span class="n">' + d.avg.toFixed(1) + '<em>/' + d.max + "</em></span></div>";
    }).join("");
    var foot = lowest.avg / lowest.max >= 0.995
      ? "五项均达到满分"
      : "相对短板 <b>" + esc(lowest.label) + " " + lowest.avg.toFixed(1) + "/" + lowest.max + "</b>";
    if (peers) foot += " · 竖线为同班其他学生均分（" + peers.__n + " 份）";
    return '<section class="panel"><div class="panel-h"><span class="panel-t">五维均分</span><span class="count">' +
      (peers ? "同班 " + peers.__n + " 份" : n + " 次") + '</span></div>' +
      '<div class="stu-body"><div class="bars stu-bars">' + rows + "</div></div>" +
      '<div class="panel-foot">' + foot + "</div></section>";
  }

  function issueStats(list) {
    var cats = {}, subs = {}, ex = {}, total = 0;
    list.forEach(function (h) {
      var issues = (h.s.issues || []).slice();
      if (!issues.length && h.s.essay) {
        issues = (E.annotationsOf(h.s) || []).filter(function (a) { return a.k === "del"; }).map(function (a) {
          return { ty: a.ty, orig: a.text, fix: a.fix, why: a.note };
        });
      }
      issues.forEach(function (it) {
        var parts = String(it.ty || "表达").split(/\s*·\s*/);
        var cat = parts[0] || "表达";
        var sub = parts[1] || "";
        cats[cat] = (cats[cat] || 0) + 1;
        total++;
        if (sub) {
          if (!subs[cat]) subs[cat] = {};
          subs[cat][sub] = (subs[cat][sub] || 0) + 1;
        }
        if (!ex[cat] && it.orig && it.fix) ex[cat] = it;
      });
    });
    var rows = Object.keys(cats).map(function (cat) {
      var topSub = "";
      if (subs[cat]) {
        Object.keys(subs[cat]).forEach(function (s) {
          if (!topSub || subs[cat][s] > subs[cat][topSub]) topSub = s;
        });
      }
      return { cat: cat, n: cats[cat], sub: topSub, ex: ex[cat] || null };
    }).sort(function (a, b) { return b.n - a.n || a.cat.localeCompare(b.cat, "zh"); });
    return { total: total, rows: rows, n: list.length };
  }

  function weakPanel(history) {
    var recent = issueStats(history.slice(-5));
    var older = history.length > 5 ? issueStats(history.slice(-10, -5)) : null;
    var olderMap = {};
    if (older) older.rows.forEach(function (r) { olderMap[r.cat] = r.n; });
    var top = recent.rows.slice(0, 4);
    var max = top.length ? top[0].n : 0;
    var rows = top.map(function (r) {
      var pct = max ? r.n * 100 / max : 0;
      var arrow = "";
      if (older && older.total) {
        var a = r.n / Math.max(1, recent.n), b = (olderMap[r.cat] || 0) / Math.max(1, older.n);
        var d = a - b;
        arrow = '<span class="weak-arrow ' + (d > 0.2 ? "is-up" : d < -0.2 ? "is-down" : "") + '" title="较前 5 次的出现密度">' +
          (d > 0.2 ? "↑" : d < -0.2 ? "↓" : "→") + "</span>";
      }
      return '<div class="weak-row"><span class="weak-cat">' + esc(r.cat) + '</span>' +
        '<span class="bar-track"><i class="bar-fill" style="width:' + pct.toFixed(1) + '%"></i></span>' +
        '<span class="weak-n">' + r.n + " 次</span>" + (arrow || '<span class="weak-arrow"></span>') + "</div>";
    }).join("");
    var topRow = recent.rows[0] || null;
    var pick = topRow
      ? '<div class="weak-pick"><div class="weak-pick-h"><span>优先复习</span><b>' + esc(topRow.cat + (topRow.sub ? " · " + topRow.sub : "")) + "</b></div>" +
        (topRow.ex ? '<p class="weak-eg"><span>' + esc(topRow.ex.orig) + '</span><i>→</i><b>' + esc(topRow.ex.fix) + "</b></p>" : "") + "</div>"
      : '<p class="weak-empty">近 5 次没有记录到具体错误类型。可以先看「五维均分」的相对短板。</p>';
    return '<section class="panel"><div class="panel-h"><span class="panel-t">近期弱点</span><span class="count">近 ' +
      recent.n + " 次" + (recent.total ? " · " + recent.total + " 条" : "") + '</span></div>' +
      '<div class="stu-body">' + (rows ? '<div class="weak-list">' + rows + "</div>" : "") + pick + "</div>" +
      (older && older.total ? '<div class="panel-foot">箭头为较前 5 次的出现密度</div>' : "") + "</section>";
  }

  /* ---------- usage ---------- */
  function usageDateKey(d) {
    var y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }
  function usageWeekStart(d) {
    var x = new Date(d);
    var shift = (x.getDay() + 6) % 7;
    x.setDate(x.getDate() - shift);
    x.setHours(0, 0, 0, 0);
    return x;
  }
  function usageFmt(n) {
    n = Number(n || 0);
    if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
    return String(Math.round(n));
  }
  function usageHTML() {
    var u = S.usage || {};
    var events = (u.events || []).slice();
    var now = new Date();
    var todayKey = usageDateKey(now);
    var range = S.usageRange || "day";
    var slots = [];
    var n = range === "day" ? 14 : 8;
    for (var i = n - 1; i >= 0; i--) {
      var d = range === "day" ? new Date(now) : usageWeekStart(now);
      d.setHours(0, 0, 0, 0);
      if (range === "day") d.setDate(d.getDate() - i); else d.setDate(d.getDate() - i * 7);
      slots.push({ key: usageDateKey(d), label: range === "day" ? (d.getMonth() + 1) + "/" + d.getDate() : "周 " + (d.getMonth() + 1) + "/" + d.getDate(), input: 0, output: 0, cost: 0, calls: 0 });
    }
    var byKey = {};
    slots.forEach(function (sl) { byKey[sl.key] = sl; });
    var today = { calls: 0, input: 0, output: 0, cost: 0 };
    events.forEach(function (e) {
      var d = new Date(e.at);
      if (isNaN(d.getTime())) return;
      if (usageDateKey(d) === todayKey) {
        today.calls++; today.input += e.input || 0; today.output += e.output || 0; today.cost += e.cost || 0;
      }
      var k = usageDateKey(range === "day" ? d : usageWeekStart(d));
      var sl = byKey[k];
      if (!sl) return;
      sl.calls++; sl.input += e.input || 0; sl.output += e.output || 0; sl.cost += e.cost || 0;
    });
    var maxTok = Math.max.apply(null, slots.map(function (x) { return x.input + x.output; }).concat([1]));
    var bars = slots.map(function (x) {
      var tok = x.input + x.output;
      var h = Math.max(tok ? 3 : 0, Math.round(tok / maxTok * 100));
      return '<div class="ubar" title="' + x.label + ' · ' + tok + ' tokens · $' + Number(x.cost).toFixed(6) + '"><b>' + (tok ? usageFmt(tok) : "") + '</b><span class="ub-track"><i style="height:' + h + '%"></i></span><em>' + x.label + "</em></div>";
    }).join("");
    var ops = {}, models = {};
    events.forEach(function (e) {
      var op = e.op || "其他";
      ops[op] = ops[op] || { calls: 0, input: 0, output: 0, cost: 0 };
      ops[op].calls++; ops[op].input += e.input || 0; ops[op].output += e.output || 0; ops[op].cost += e.cost || 0;
      var m = e.model || "unknown";
      models[m] = models[m] || { calls: 0, input: 0, output: 0, cost: 0 };
      models[m].calls++; models[m].input += e.input || 0; models[m].output += e.output || 0; models[m].cost += e.cost || 0;
    });
    var opRows = Object.keys(ops).sort(function (a, b) { return ops[b].calls - ops[a].calls; }).map(function (k) {
      var x = ops[k];
      return '<tr><td>' + esc(k) + '</td><td class="num">' + x.calls + '</td><td class="num">' + x.input + '</td><td class="num">' + x.output + '</td><td class="num">$' + Number(x.cost).toFixed(4) + "</td></tr>";
    }).join("");
    var modelRows = Object.keys(models).sort(function (a, b) { return models[b].calls - models[a].calls; }).map(function (k) {
      var x = models[k];
      return '<tr><td>' + esc(k) + '</td><td class="num">' + x.calls + '</td><td class="num">' + x.input + '</td><td class="num">' + x.output + '</td><td class="num">$' + Number(x.cost).toFixed(4) + "</td></tr>";
    }).join("");
    return '' +
      '<div class="desk-head"><div><div class="eyebrow">' + (S.user ? esc(S.user.username) : "本机") + ' · 用量</div><h1 class="assignment">用量与花费</h1>' +
      '<div class="chips"><span class="tag">' + (events.length || u.calls || 0) + ' 次调用</span><span class="tag">' + usageFmt(u.input || 0) + ' 输入</span><span class="tag">' + usageFmt(u.output || 0) + ' 输出</span></div></div>' +
      '<div class="desk-actions"><button class="btn btn--ghost" data-act="reset-usage">重置统计</button></div></div>' +
      '<section class="stats">' +
      '<div class="stat"><span class="stat-k">今日调用</span><span class="stat-v">' + today.calls + '<span class="unit">次</span></span></div>' +
      '<div class="stat"><span class="stat-k">今日 Tokens</span><span class="stat-v">' + usageFmt(today.input + today.output) + "</span></div>" +
      '<div class="stat"><span class="stat-k">今日估算</span><span class="stat-v">$' + Number(today.cost).toFixed(4) + "</span></div>" +
      '<div class="stat"><span class="stat-k">累计估算</span><span class="stat-v">$' + Number(u.cost || 0).toFixed(4) + "</span></div>" +
      "</section>" +
      '<section class="panel" style="margin-top:16px"><div class="panel-h"><span class="panel-t">' + (range === "day" ? "近 14 天" : "近 8 周") + ' Token 用量</span>' +
      '<span class="right"><button class="seg-mini' + (range === "day" ? " on" : "") + '" data-act="usage-range" data-range="day">每日</button><button class="seg-mini' + (range === "week" ? " on" : "") + '" data-act="usage-range" data-range="week">每周</button></span></div>' +
      '<div class="usage-bars">' + bars + "</div>" +
      '<p class="tiny muted" style="padding:0 14px 12px">按 DeepSeek 公开价估算：输入 $0.28/M、输出 $0.42/M；北京时间 00:30–08:30 谷时 5 折。OpenCode Go 订阅实际不按 token 计费，数字只作参考。</p></section>' +
      '<div class="usage-tables">' +
      '<section class="panel"><div class="panel-h"><span class="panel-t">按操作</span><span class="count">' + events.length + " 次</span></div>" +
      (opRows ? '<div class="table-wrap"><table class="tbl"><thead><tr><th>操作</th><th class="num">调用</th><th class="num">输入</th><th class="num">输出</th><th class="num">估算</th></tr></thead><tbody>' + opRows + "</tbody></table></div>" : '<div class="empty">还没有调用记录。</div>') + "</section>" +
      '<section class="panel"><div class="panel-h"><span class="panel-t">按模型</span></div>' +
      (modelRows ? '<div class="table-wrap"><table class="tbl"><thead><tr><th>模型</th><th class="num">调用</th><th class="num">输入</th><th class="num">输出</th><th class="num">估算</th></tr></thead><tbody>' + modelRows + "</tbody></table></div>" : '<div class="empty">还没有调用记录。</div>') + "</section>" +
      "</div>";
  }

  /* ---------- students ---------- */
  function sortByMode(list, mode) {
    var arr = list.slice();
    function nameCmp(a, b) { return a.name.localeCompare(b.name, "zh"); }
    if (mode === "avg") {
      arr.sort(function (a, b) {
        var av = a.avg === null ? -1 : a.avg, bv = b.avg === null ? -1 : b.avg;
        return bv - av || (b.count || 0) - (a.count || 0) || nameCmp(a, b);
      });
    } else if (mode === "best") {
      arr.sort(function (a, b) {
        var av = a.best === null || a.best === undefined ? -1 : a.best;
        var bv = b.best === null || b.best === undefined ? -1 : b.best;
        return bv - av || (b.avg || 0) - (a.avg || 0) || nameCmp(a, b);
      });
    } else if (mode === "count") {
      arr.sort(function (a, b) { return (b.count || 0) - (a.count || 0) || (b.avg || 0) - (a.avg || 0) || nameCmp(a, b); });
    } else {
      arr.sort(function (a, b) {
        var ga = a.games > 0 ? 1 : 0, gb = b.games > 0 ? 1 : 0;
        if (ga !== gb) return gb - ga;
        return b.rating - a.rating || (b.avg || 0) - (a.avg || 0) || nameCmp(a, b);
      });
    }
    return arr;
  }

  function studentsHTML() {
    var cls = S.classFilter;
    var sortMode = S.showElo ? (S.studentSort || "elo") : (S.studentSort === "elo" ? "avg" : S.studentSort);
    var base = S.showElo ? rankedList(cls || null) : rankedByAvg(cls || null);
    var ranked = sortByMode(base, sortMode);
    var classes = classesList();
    var graded = ranked.filter(function (x) { return x.games > 0; });
    var active = ranked.filter(function (x) { return x.count > 0; });
    var avgRating = graded.length ? graded.reduce(function (sum, x) { return sum + x.rating; }, 0) / graded.length : 0;
    var avgScore = active.length ? active.reduce(function (sum, x) { return sum + (x.avg || 0); }, 0) / active.length : 0;
    var best = (S.showElo ? graded : active).slice().sort(function (a, b) {
      if (S.showElo) return b.rating - a.rating;
      return (b.avg || 0) - (a.avg || 0);
    })[0];
    var sortLabel = sortMode === "avg" ? "按平均分排序" : sortMode === "best" ? "按最高分排序" :
      sortMode === "count" ? "按提交数排序" : (cls ? "按班内等级分排序" : "按等级分排序");
    var sortOptions = [];
    if (S.showElo) sortOptions.push({ v: "elo", label: "等级分" });
    sortOptions.push({ v: "avg", label: "平均分" }, { v: "best", label: "最高分" }, { v: "count", label: "提交数" });

    var rows = ranked.map(function (s, i) {
      var last = s.subs.slice(-2);
      var trend = "—";
      if (last.length === 2) {
        var d = last[1].score - last[0].score;
        trend = d > 0 ? '<span class="trend-up">↑ +' + d + "</span>" : d < 0 ? '<span class="trend-down">↓ ' + d + "</span>" : '<span class="muted">–</span>';
      }
      return '<tr data-act="student" data-key="' + esc(s.key) + '"><td class="num rank">' + (s.count ? i + 1 : "—") + '</td><td class="name"><a class="linkname" href="#/student/' + encodeURIComponent(s.key) + '">' + esc(s.name) + "</a></td>" +
        '<td class="muted">' + esc(s.cls) + "</td>" +
        (S.showElo ? '<td class="num score">' + (s.games > 0 ? s.rating : "—") + "</td>" : "") +
        '<td class="num">' + (s.avg === null ? "—" : s.avg.toFixed(1)) + "</td>" +
        '<td class="num">' + (s.count || 0) + "</td><td>" + trend + "</td></tr>";
    }).join("");

    return '' +
      '<div class="desk-head"><div><div class="eyebrow">' + esc(cls || "全年级") + " · " + (S.showElo ? "等级分" : "平均分") + '</div><h1 class="assignment">学生榜</h1>' +
      '<div class="chips"><span class="tag">' + ranked.length + ' 名学生</span><span class="tag">' + sortLabel + '</span>' + (S.showElo ? '<span class="tag">动态 K</span>' : "") + "</div></div>" +
      '<div class="desk-actions"><button class="btn btn--line" data-act="add-student">＋ 添加学生</button>' +
      '<a class="btn btn--primary" href="#/report">班级报告</a></div></div>' +

      '<section class="stats">' +
      '<div class="stat"><span class="stat-k">学生</span><span class="stat-v">' + ranked.length + '<span class="unit">人</span></span></div>' +
      '<div class="stat"><span class="stat-k">' + (S.showElo ? "平均等级分" : "平均分") + '</span><span class="stat-v">' +
        (S.showElo ? (graded.length ? Math.round(avgRating) : "—") : (active.length ? avgScore.toFixed(1) : "—")) +
        (S.showElo ? "" : '<span class="unit">/ 20</span>') + "</span></div>" +
      '<div class="stat"><span class="stat-k">' + (S.showElo ? "最高等级分" : "最高平均分") + '</span><span class="stat-v">' +
        (best ? (S.showElo ? best.rating : (best.avg === null ? "—" : best.avg.toFixed(1))) : "—") + '<em>' + (best ? esc(best.name) : "") + "</em></span></div>" +
      '<div class="stat"><span class="stat-k">班级</span><span class="stat-v">' + (classes.length || 1) + '<span class="unit">个</span></span></div>' +
      "</section>" +

      '<div class="toolbar"><div class="rowflex">' +
      ddHTML("class-filter", cls, [{ v: "", label: "全部班级" }].concat(classes.map(function (c) { return { v: c, label: c }; }))) +
      ddHTML("student-sort", (sortOptions.filter(function (o) { return o.v === sortMode; })[0] || sortOptions[0]).label, sortOptions) + "</div>" +
      '<span class="tiny muted">' + (S.showElo ? "等级分以 1000 为基准；每道题更新一次，K 随已做作业数从 32 降到 16，未命名提交不计入。" : "已切换为平均分视图；可在设置里恢复完整视图。") + "</span></div>" +

      '<section class="panel"><div class="table-wrap"><table class="tbl matrix-ish"><thead><tr><th class="num">#</th><th>学生</th><th>班级</th>' +
      (S.showElo ? '<th class="num">等级分</th>' : "") +
      '<th class="num">平均分</th><th class="num">提交</th><th>最近变化</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="' + (S.showElo ? 7 : 6) + '"><div class="empty">还没有学生。添加学生或导入学生作文后会自动出现。</div></td></tr>') +
      "</tbody></table></div></section>";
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
      '<div class="desk-head"><div><div class="eyebrow">' + esc([a.cls, a.term].filter(Boolean).join(" · ") || "英语写作") + '</div><h1 class="assignment">班级批改报告</h1>' +
      '<div class="chips"><span class="tag">' + st.done + " / " + subs.length + ' 份</span><span class="tag">20 分制</span>' + difficultyTag(a) + '<span class="tag">' + esc(a.title) + "</span></div></div>" +
      '<div class="desk-actions">' + ddHTML("report-assign", a.id, S.assignments.map(function (x) { return { v: x.id, label: x.title }; })) +
      '<button class="btn btn--line" data-act="export-pdf-class">导出 PDF</button>' +
      '<button class="btn btn--line" data-act="export-class-md">导出 MD</button>' +
      '<button class="btn btn--primary" data-act="export-class-html">导出 HTML</button></div></div>' +

      '<section class="kpis">' +
      '<div class="kpi"><div class="k">平均分</div><div class="v">' + (st.done ? st.avg.toFixed(1) : "—") + '</div><div class="s">满分 20</div></div>' +
      '<div class="kpi"><div class="k">最高 / 最低</div><div class="v">' + st.max + ' <span style="font-size:14px;color:var(--muted)">/ ' + st.min + '</span></div><div class="s">' + st.done + " 份已批</div></div>" +
      '<div class="kpi"><div class="k">五档</div><div class="v">' + (st.dist[5] || 0) + '<span style="font-size:12px;color:var(--muted)"> 份</span></div><div class="s">17–20 分</div></div>' +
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

  /* ---------- render ---------- */
  function render() {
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
  }

  function newJobId() {
    return "job-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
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

  async function pollJob(a, sub) {
    for (var i = 0; i < 100; i++) {
      var body = await api("/api/job/" + encodeURIComponent(sub.jobId));
      if (body && body.__status === 200) {
        if (body.ok) {
          applyResult(sub, body.result);
          recordUsage("批改", body.usage, body.model, sub);
          sub.status = "done";
          sub.error = "";
          logEvent("grade.recover.ok", { sub: sub.id, jobId: sub.jobId, requestId: body.requestId || "" });
        } else {
          sub.status = "error";
          sub.error = body.message || "批改失败";
          logEvent("grade.recover.error", { sub: sub.id, jobId: sub.jobId, message: sub.error });
        }
        if (sub.custom) saveCustom(); else saveStates();
        finishRecovery(sub, body.ok);
        return;
      }
      if (body && body.__status === 404) {
        sub.status = "error";
        sub.error = body.message || "批改结果不存在，请重试";
        if (sub.custom) saveCustom(); else saveStates();
        logEvent("grade.recover.gone", { sub: sub.id, jobId: sub.jobId, message: sub.error });
        finishRecovery(sub, false);
        return;
      }
      if (body && body.__status === 202) { await sleep(1500); continue; }
      if (body && body.__status === 429) { await sleep(3000); continue; }
      await sleep(1500);
    }
    sub.status = "error";
    sub.error = "批改结果未返回，请重试";
    if (sub.custom) saveCustom(); else saveStates();
    logEvent("grade.recover.timeout", { sub: sub.id, jobId: sub.jobId });
    finishRecovery(sub, false);
  }

  function resumeJobs() {
    var jobs = [], errors = 0;
    S.assignments.forEach(function (a) {
      a.submissions.forEach(function (s) {
        if (s.status === "grading") {
          if (s.jobId) jobs.push({ a: a, s: s });
          else { s.status = "error"; s.error = "批改中断（缺少任务号），请重试"; errors++; }
        } else if (s.status === "queued") {
          s.status = "error";
          s.error = "排队中断，请重试";
          errors++;
        }
      });
    });
    saveCustom(); saveStates();
    if (!jobs.length) {
      if (S.lastJob && errors) S.lastJob.interrupted = true;
      if (S.lastJob && (!errors || S.lastJob.done >= S.lastJob.total)) { S.lastJob = null; saveLastJob(); }
      render();
      return;
    }
    S.recovering = true;
    S.recoverDone = 0;
    S.recoverTotal = jobs.length;
    S.recoverErrors = errors;
    if (!S.lastJob) S.lastJob = { assignmentId: S.assignmentId, total: jobs.length, done: 0, interrupted: true };
    S.lastJob.interrupted = true;
    saveLastJob();
    render();
    jobs.forEach(function (x) {
      logEvent("grade.recover.start", { sub: x.s.id, jobId: x.s.jobId, name: x.s.name });
      pollJob(x.a, x.s);
    });
  }

  async function gradeSubmission(sub) {
    if (!S.ai.configured) throw new Error("模型未配置");
    var found = findSubGlobal(sub.id);
    var a = found ? found.a : currentAssignment();
    sub.status = "grading";
    sub.error = "";
    if (!sub.jobId) sub.jobId = newJobId();
    var gradeStarted = Date.now();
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
    try {
      var body = await api("/api/grade", {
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
      applyResult(sub, body.result);
      recordUsage("批改", body.usage, body.model, sub);
      sub.status = "done";
      logEvent("grade.ok", { sub: sub.id, name: sub.name, assignment: a.id, requestId: body.requestId || "", ms: Date.now() - gradeStarted, input: body.usage && body.usage.prompt_tokens, output: body.usage && body.usage.completion_tokens });
    } catch (e) {
      var em = String(e.message || "批改失败");
      sub.status = "error";
      sub.error = em;
      logEvent("grade.error", { sub: sub.id, name: sub.name, assignment: a.id, ms: Date.now() - gradeStarted, message: em, requestId: body && body.requestId || "" });
    }
    refreshRow(sub);
    if (sub.custom) saveCustom();
    else saveStates();
    if (S.route.name === "detail" && S.route.sid === sub.id) render();
  }

  async function gradeAll() {
    var a = currentAssignment();
    var pending = a.submissions.filter(function (s) { return s.status !== "done" && s.status !== "grading"; });
    if (!pending.length) { toast("全部习作都已批改"); return; }
    if (!S.ai.configured) { toast("先配置模型；批改由服务端调用 AI 完成"); settingsModal("ai"); return; }
    if (S.grading) { toast("正在批改，请稍候"); return; }
    S.grading = true;
    S.job = { assignmentId: a.id, total: pending.length, done: 0, workers: Math.max(1, Math.min(20, S.gradeConc || 2)) };
    S.lastJob = { assignmentId: a.id, total: pending.length, done: 0, interrupted: false };
    saveLastJob();
    logEvent("grade.queue", { assignment: a.id, total: pending.length, workers: S.job.workers });
    pending.forEach(function (s) { s.status = "queued"; });
    saveCustom(); saveStates();
    render();
    var queue = pending.slice();
    async function worker() {
      while (queue.length) {
        var s = queue.shift();
        await gradeSubmission(s);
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
    if (!S.ai.configured) { toast("先配置模型；批改由服务端调用 AI 完成"); settingsModal("ai"); return; }
    var found = findSubGlobal(id);
    if (!found) return;
    if (found.sub.status === "grading") { toast("正在批改，请稍候"); return; }
    S.assignmentId = found.a.id;
    await gradeSubmission(found.sub);
    render();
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
  function uploadModal() {
    S.upFiles = [];
    S.upImages = [];
    var a = currentAssignment();
    openModal(
      '<div class="mhead"><div><h3>导入学生作文</h3><p>' + esc(a.title) + " · 拍照或粘贴文本，AI 会识别姓名与正文。</p></div>" +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody">' +
      '<div class="seg" id="up-mode" style="margin-bottom:14px"><button class="on" data-mode="image">图片</button><button data-mode="file">文本文件</button><button data-mode="paste">粘贴文本</button></div>' +
      '<div data-pane="image"><div class="drop" id="drop-image"><span class="ic"></span><b>拖入作文照片，或点击选择</b><span>每张图片 = 一篇作文，可多选批量导入</span></div>' +
      '<input type="file" id="imgin" accept="image/*" multiple hidden>' +
      '<div class="batch-list" id="thumbs"></div>' +
      '<div class="rowflex" style="margin-top:12px"><span class="hint" id="img-hint">还没有图片</span></div></div>' +
      '<div data-pane="file" hidden><div class="drop" id="drop"><span class="ic"></span><b>拖入 .txt / .md</b><span>可多选</span></div>' +
      '<input type="file" id="filein" accept=".txt,.md,.text,text/plain" multiple hidden>' +
      '<div class="filelist" id="files"></div></div>' +
      '<div data-pane="paste" hidden><div class="field"><span>学生姓名</span><input class="input" id="p-name" placeholder="如：王小雨"></div>' +
      '<div class="field"><span>作文正文</span><textarea class="input" id="p-text" style="min-height:170px" placeholder="粘贴英文作文……"></textarea></div></div>' +
      (S.ai.configured ? "" : '<div class="note-box"><b>还没有配置模型。</b><button class="linkbtn" data-act="settings" style="margin-left:6px">去配置</button></div>') +
      "</div>" +
      '<div class="mfoot"><span class="hint" id="up-hint">还没有文件</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button>' +
      '<button class="btn btn--primary" id="up-go" data-act="do-upload" disabled>加入作业</button></div>',
      "modal--wide"
    );
    renderThumbs();
    syncUploadFooter();
  }

  function readFiles(list) {
    var files = Array.prototype.slice.call(list).slice(0, 6 - S.upFiles.length);
    files.forEach(function (f) {
      var reader = new FileReader();
      reader.onload = function () {
        S.upFiles.push({ name: f.name.replace(/\.[^.]+$/, ""), size: f.size, text: String(reader.result || "") });
        renderFileList();
      };
      reader.readAsText(f, "utf-8");
    });
  }

  function renderFileList() {
    var box = $("#files");
    if (!box) return;
    box.innerHTML = S.upFiles.map(function (f, i) {
      return '<div class="fileitem"><span>文</span><span class="nm">' + esc(f.name) + '</span><span class="sz">' + Math.ceil(f.size / 1024) + ' KB</span><button class="rm" data-rm-file="' + i + '" aria-label="移除">×</button></div>';
    }).join("");
    var hint = $("#up-hint");
    if (hint) hint.textContent = S.upFiles.length ? S.upFiles.length + " 份待加入" : "还没有文件";
    syncUploadFooter();
  }

  async function readImages(list) {
    var files = Array.prototype.slice.call(list);
    var room = 30 - S.upImages.length;
    if (files.length > room) { toast("一次最多 30 张，已截取前 " + room + " 张"); files = files.slice(0, room); }
    for (var i = 0; i < files.length; i++) {
      try {
        var url = await compressImage(files[i], 1600);
        var grade = await compressImage(files[i], 1200);
        var thumb = await compressImage(files[i], 640);
        S.upImages.push({
          name: files[i].name.replace(/\.[^.]+$/, ""), url: url, grade: grade, thumb: thumb,
          status: "pending", ocr: null, error: ""
        });
      } catch (e) { toast("有一张图片读取失败"); }
    }
    renderThumbs();
  }

  function renderThumbs() {
    var box = $("#thumbs");
    if (!box) return;
    box.innerHTML = S.upImages.map(function (im, i) {
      var label = im.status === "recognizing" ? "识别中…" :
        im.status === "done" ? ("已识别 · " + ((im.ocr && im.ocr.name) || "未识别姓名")) :
        im.status === "error" ? ("识别失败 · " + (im.error || "")) : "待识别";
      return '<div class="batch-item"><button type="button" class="bi-thumb" data-act="view-image" data-src="' + esc(im.url) + '"><img src="' + esc(im.thumb || im.url) + '" alt=""></button>' +
        '<div class="bi-main"><b>' + esc(im.name || ("图片 " + (i + 1))) + '</b><span class="bi-st ' + esc(im.status) + '">' + esc(label) + "</span></div>" +
        '<button class="rm" data-rm-img="' + i + '" aria-label="移除">×</button></div>';
    }).join("");
    var hint = $("#img-hint");
    var busy = S.upImages.some(function (x) { return x.status === "recognizing"; });
    if (hint) hint.textContent = busy ? "AI 识别中…" : (S.upImages.length ? S.upImages.length + " 张图片 · 每张一篇" : "还没有图片");
    syncUploadFooter();
  }

  function syncUploadFooter() {
    var go = $("#up-go");
    if (!go) return;
    var modeBtn = $("#up-mode .on");
    var mode = modeBtn ? modeBtn.dataset.mode : "image";
    if (mode === "image") {
      var busy = S.upImages.some(function (x) { return x.status === "recognizing"; });
      go.disabled = !S.upImages.length || busy;
      go.textContent = busy ? "识别中…" : "识别并核对";
    } else if (mode === "file") {
      go.disabled = !S.upFiles.length;
      go.textContent = "加入作业";
    } else {
      var ta = $("#p-text");
      go.disabled = !(ta && ta.value.trim());
      go.textContent = "加入作业";
    }
  }

  async function ocrStart() {
    if (!S.upImages.length) return;
    if (S.upImages.some(function (x) { return x.status === "recognizing"; })) return;
    if (!S.ai.configured) { toast("先配置模型"); settingsModal("ai"); return; }
    var queue = S.upImages.filter(function (x) { return x.status !== "done"; });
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
        }
        renderThumbs();
      }
    }
    var workers = Math.max(1, Math.min(20, S.ocrConc || 10));
    var startCount = Math.min(workers, queue.length);
    logEvent("ocr.queue", { total: queue.length, workers: startCount });
    var tasks = [];
    for (var w = 0; w < startCount; w++) tasks.push(worker());
    await Promise.all(tasks);
    var ok = S.upImages.filter(function (x) { return x.status === "done"; });
    if (!ok.length) { toast("没有识别成功的图片"); return; }
    openBatchReview();
  }

  function openOCRReview() {
    var a = currentAssignment();
    var ocr = S.ocr || { name: "", no: "", paras: [] };
    var cs = classesList();
    var classOptions = cs.concat(["未分班"]).filter(function (c, i, arr) { return arr.indexOf(c) === i; })
      .map(function (c) { return '<option value="' + esc(c) + '">'; }).join("");
    openModal(
      '<div class="mhead"><div><h3>核对识别结果</h3><p>姓名与正文都可以改。名单里没有的学生会提示，确认后可以加入。</p></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody"><div class="review-imgs">' + S.upImages.map(function (i) { return '<img src="' + esc(i.url) + '" alt="">'; }).join("") + "</div>" +
      '<div class="ai-grid" style="margin-top:12px">' +
      '<div class="ai-row"><label>姓名</label><input class="input" id="rv-name" value="' + esc(ocr.name) + '" placeholder="必须填写"></div>' +
      '<div class="ai-row"><label>学号</label><input class="input" id="rv-no" value="' + esc(ocr.no) + '" placeholder="可留空"></div>' +
      '<div class="ai-row"><label>班级</label><input class="input" id="rv-class" list="rv-class-list" value="' + esc(a.cls) + '"><datalist id="rv-class-list">' + classOptions + "</datalist></div>" +
      "</div>" +
      '<div class="note-box" id="rv-roster" style="margin-top:10px"></div>' +
      '<label class="check" style="margin-top:10px"><input type="checkbox" id="rv-add" checked> 确认后加入学生名单</label>' +
      '<div class="field" style="margin-top:12px"><span>正文（可修改）</span><textarea class="input" id="rv-text" style="min-height:220px">' + esc(ocr.paras.join("\n\n")) + "</textarea></div>" +
      "</div>" +
      '<div class="mfoot"><span class="hint">识别自 ' + S.upImages.length + ' 张图片</span><span class="spacer"></span><button class="btn btn--ghost" data-close>返回</button>' +
      '<button class="btn btn--primary" data-act="confirm-ocr">确认并加入</button></div>',
      "modal--wide"
    );
    updateRosterNote();
  }

  function updateRosterNote() {
    var el = $("#rv-roster");
    if (!el) return;
    var name = ($("#rv-name") || {}).value || "";
    var no = ($("#rv-no") || {}).value || "";
    var clsField = ($("#rv-class") || {}).value || "";
    var hit = rosterMatch(name, no, clsField);
    if (!name.trim()) {
      el.innerHTML = "<b>姓名没有识别出来</b><br>请手动填写姓名，再确认班级。";
      el.style.borderColor = "var(--warn)";
    } else if (hit) {
      S.ocrRosterId = hit.id || null;
      el.innerHTML = "<b>名单内：</b>" + esc(hit.name) + (hit.class ? " · " + esc(hit.class) : "") + (hit.no ? " · " + esc(hit.no) : "");
      el.style.borderColor = "var(--line)";
      var field = $("#rv-class");
      if (field && hit.class) field.value = hit.class;
    } else {
      S.ocrRosterId = null;
      el.innerHTML = "<b>名单里没有「" + esc(name.trim()) + "」</b><br>请确认班级；勾选“加入学生名单”后会写进当前账号的名单。";
      el.style.borderColor = "var(--warn)";
    }
  }

  async function confirmOCR() {
    var name = ($("#rv-name").value || "").trim();
    var no = ($("#rv-no").value || "").trim();
    var cls = ($("#rv-class").value || "").trim();
    var text = ($("#rv-text").value || "").trim();
    var add = $("#rv-add").checked;
    var anon = !name;
    if (!text) { toast("正文不能为空"); return; }
    if (add && !anon) await addRoster({ id: S.ocrRosterId || undefined, name: name, no: no, class: cls });
    var sub = createSubmission(anon ? "未命名" : name, no, cls, text, anon);
    sub.scan = S.upImages.map(function (im) { return im.grade || im.thumb || im.url; });
    saveCustom();
    S.upImages = [];
    S.upFiles = [];
    S.ocrRosterId = null;
    closeModal();
    render();
    toast(anon ? "已保存为未命名，不计入等级分" : "已加入，点「并行批改」开始批改", "待批改");
  }

  function openBatchReview() {
    var a = currentAssignment();
    var done = S.upImages.map(function (im, i) { return { im: im, i: i }; })
      .filter(function (x) { return x.im.status === "done"; });
    var classes = classesList().concat(["未分班"]).filter(function (c, i, arr) { return arr.indexOf(c) === i; });
    var options = classes.map(function (c) { return '<option value="' + esc(c) + '">'; }).join("");
    var rows = done.map(function (x, n) {
      var im = x.im, ocr = im.ocr || {};
      var known = rosterMatch(ocr.name, ocr.no, a.cls);
      return '<div class="batch-row" data-idx="' + x.i + '">' +
        '<button type="button" class="batch-thumb" data-act="view-image" data-src="' + esc(im.url) + '"><img src="' + esc(im.thumb || im.url) + '" alt=""></button>' +
        '<div class="batch-fields">' +
        '<div class="batch-line">' +
        '<input class="input" data-b-name value="' + esc(ocr.name || "") + '" placeholder="姓名（空=未命名）">' +
        '<input class="input" data-b-no value="' + esc(ocr.no || "") + '" placeholder="学号">' +
        ddHTML("b-class-" + x.i, (known && known.class) || a.cls, classDDItems((known && known.class) || a.cls)) + '<input type="hidden" id="b-cls-' + x.i + '" data-b-class value="' + esc((known && known.class) || a.cls) + '">' +
        "</div>" +
        '<div class="batch-note"><span>' + (known ? "名单内 · " + esc(known.class || "未分班") : "名单外，确认后可加入") + '</span>' +
        (known ? "" : '<label class="check check--inline"><input type="checkbox" data-b-add checked> 加入名单</label>') + "</div>" +
        '<details class="batch-details"><summary><span>正文</span><em>可修改</em></summary>' +
        '<div class="batch-text-wrap"><textarea class="batch-text" data-b-text aria-label="识别正文">' + esc((ocr.paras || []).join("\n\n")) + "</textarea></div></details>" +
        "</div></div>";
    }).join("");
    openModal(
      '<div class="mhead"><div><h3>核对识别结果 · ' + done.length + " 份</h3><p>每张图片是一篇作文。姓名、学号、班级、正文都能改；确认后逐份加入，不自动批改。</p></div>" +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody"><div class="batch-review">' + rows + "</div></div>" +
      '<div class="mfoot"><span class="hint">识别完成 ' + done.length + " 份</span><span class=\"spacer\"></span><button class=\"btn btn--ghost\" data-close>返回</button>" +
      '<button class="btn btn--primary" data-act="confirm-batch">全部加入</button></div>',
      "modal--wide"
    );
  }

  async function confirmBatch() {
    var a = currentAssignment();
    var rows = $$(".batch-row");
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
      if (!text) continue;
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
    toast("已加入 " + added + " 份，点「并行批改」开始", "待批改");
  }

  function editSubMeta(sub) {
    var found = findSubGlobal(sub.id);
    if (!found) return;
    var a = found.a;
    var known = rosterMatch(sub.name, sub.no, sub.cls);
    openModal(
      '<div class="mhead"><div><h3>姓名与班级</h3><p>修改后会重新计入学生榜与等级分。</p></div><button class="iconbtn" data-close>' + ICON.close + '</button></div>' +
      '<div class="mbody"><div class="ai-grid">' +
      '<div class="ai-row"><label>姓名</label><input class="input" id="sub-name" value="' + esc(sub.anon ? "" : sub.name) + '" placeholder="留空则保持未命名"></div>' +
      '<div class="ai-row"><label>学号</label><input class="input" id="sub-no" value="' + esc(sub.no) + '"></div>' +
      '<div class="ai-row"><label>班级</label>' + ddHTML("sub-class", sub.cls || a.cls, classDDItems(sub.cls || a.cls)) + '<input type="hidden" id="sub-cls" value="' + esc(sub.cls || a.cls) + '"></div>' +
      '</div>' +
      '<label class="check" style="margin-top:12px"><input type="checkbox" id="sub-add"' + (known ? "" : " checked") + "> 保存后加入学生名单</label>" +
      "</div>" +
      '<div class="mfoot"><span class="hint">未命名提交不计入等级分</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button><button class="btn btn--primary" data-act="save-sub-meta" data-id="' + esc(sub.id) + '">保存</button></div>',
      "modal--wide"
    );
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
    return sub;
  }

  function doUpload() {
    var mode = $("#up-mode .on").dataset.mode;
    if (mode === "image") { ocrStart(); return; }
    var items = [];
    if (mode === "file") {
      items = S.upFiles.map(function (f) { return { name: f.name, text: f.text }; });
    } else {
      var name = ($("#p-name").value || "").trim() || "未命名";
      var text = ($("#p-text").value || "").trim();
      if (!text) { toast("先粘贴作文正文"); return; }
      items = [{ name: name, text: text }];
    }
    if (!items.length) { toast("先选择文件"); return; }
    var a = currentAssignment();
    items.forEach(function (it) {
      var anon = !it.name || it.name === "未命名";
      createSubmission(anon ? "未命名" : it.name, nextNo(a), a.cls, it.text, anon);
    });
    saveCustom();
    closeModal();
    render();
    toast("已加入 " + items.length + " 份，点「并行批改」开始", "待批改");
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

  function topicDropHTML(pickId, fileId, statusId, prevId) {
    return '<div class="topic-drop" id="' + pickId + '"><span class="td-ic">题</span>' +
      '<div class="td-text"><b>拖入 / 点击上传题目照片</b><span>AI 解析标题、要求和要点，自动填入下面</span></div>' +
      '<span class="tiny muted" id="' + statusId + '">jpg / png / webp</span>' +
      '<input type="file" id="' + fileId + '" accept="image/*" hidden></div>' +
      '<div class="topic-prev" id="' + prevId + '"></div>';
  }

  /* ---------- new assignment ---------- */
  var NEW_TOPIC = { file: null, preview: "" };

  function newAssignmentModal() {
    NEW_TOPIC = { file: null, preview: "" };
    S.newAssignmentClass = "";
    openModal(
      '<div class="mhead"><div><h3>新建题目</h3><p>上传题目照片，AI 识别后进入确认页；班级在下一步选择，也可以跳过识别手动填。</p></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody">' +
      '<div class="drop" id="new-topic-pick"><span class="ic"></span><b>拖入 / 点击上传题目照片</b><span>AI 解析标题、要求和要点，自动生成评分标准</span></div>' +
      '<input type="file" id="new-topic-img" accept="image/*" hidden>' +
      '<div class="batch-list" id="new-topic-list"></div>' +
      '<div class="rowflex" style="margin-top:12px"><span class="hint" id="new-topic-status">还没有图片</span></div>' +
      '<p class="tiny muted" style="margin-top:8px">识别结果会进入“请确认自动识别结果是否正确”，可以逐项修改。</p>' +
      "</div>" +
      '<div class="mfoot"><button class="btn btn--ghost" data-act="manual-new">跳过识别，手动填写</button><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button>' +
      '<button class="btn btn--primary" id="new-topic-go" data-act="new-topic-start" disabled>识别题目并生成评分标准</button></div>',
      "modal--wide"
    );
    renderNewTopic();
  }

  function renderNewTopic() {
    var list = $("#new-topic-list");
    if (!list) return;
    if (!NEW_TOPIC.file) {
      list.innerHTML = "";
      var go0 = $("#new-topic-go");
      if (go0) go0.disabled = true;
      var st0 = $("#new-topic-status");
      if (st0) st0.textContent = "还没有图片";
      return;
    }
    list.innerHTML = '<div class="batch-item"><button type="button" class="bi-thumb" data-act="view-image" data-src="' + esc(NEW_TOPIC.preview) + '"><img src="' + esc(NEW_TOPIC.preview) + '" alt="题目照片"></button>' +
      '<div class="bi-main"><b>题目照片</b><span class="bi-st done">已选择 · 点击识别</span></div>' +
      '<button class="rm" data-act="new-topic-remove" aria-label="移除">×</button></div>';
    var go = $("#new-topic-go");
    if (go) go.disabled = false;
    var st = $("#new-topic-status");
    if (st) st.textContent = "已选择 · 点击识别";
  }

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
    if (!NEW_TOPIC.file) { toast("先选择题目照片"); return; }
    if (!S.ai.configured) { toast("先配置模型；也可以手动填写"); return; }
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
      toast(e.message || "识别失败");
    } finally {
      if (btn) { btn.disabled = false; btn.classList.remove("is-loading"); btn.textContent = "识别题目并生成评分标准"; }
    }
  }

  function confirmNewAssignment(parsed, prompt, img, manual) {
    parsed = parsed || {};
    var pts = (parsed.points || []).join("\n");
    openModal(
      '<div class="mhead"><div><h3>' + (manual ? "手动新建题目" : "请确认自动识别结果是否正确") + "</h3><p>" +
      (manual ? "填写题目、要求和要点；班级必须填写。" : "识别结果都可以修改；班级必须填写。评分标准已自动生成初稿，也可以改。") +
      "</p></div>" +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody">' +
      (img ? '<div class="topic-prev"><img src="' + esc(img) + '" alt="题目照片"></div>' : "") +
      '<div class="field"><span>作文题目</span><input class="input" id="na-title" value="' + esc(parsed.title || "") + '" placeholder="The person I admire"></div>' +
      '<div class="field"><span>班级（必填）</span>' + ddHTML("na-class", S.newAssignmentClass || "", classDDItems(S.newAssignmentClass || "")) + '<input type="hidden" id="na-cls" value="' + esc(S.newAssignmentClass || "") + '"></div>' +
      '<div class="field"><span>题目要求</span><textarea class="input" id="na-req" style="min-height:80px" placeholder="写清楚要点、词数与格式要求。">' + esc(formatRequirement(parsed.requirement || "")) + "</textarea></div>" +
      '<div class="field"><span>要点（每行一条，最多四条）</span><textarea class="input" id="na-pts" style="min-height:62px" placeholder="介绍对象&#10;说明理由&#10;写出影响">' + esc(pts) + "</textarea></div>" +
      '<div class="field"><span>评分标准 / 系统提示词（自动生成，可修改）</span><textarea class="input" id="na-prompt" style="min-height:130px;font-family:var(--mono);font-size:11px">' + esc(prompt || DESK.standardPrompt) + "</textarea></div>" +
      "</div>" +
      '<div class="mfoot"><span class="hint">保存在本机浏览器</span><span class="spacer"></span>' +
      '<button class="btn btn--ghost" data-act="new-assignment">重新上传</button>' +
      '<button class="btn btn--primary" data-act="create-assignment">创建题目</button></div>',
      "modal--wide"
    );
  }

  function manualNewAssignment() {
    confirmNewAssignment({ title: "", requirement: "", points: [] }, DESK.standardPrompt, "", true);
  }

  async function parseTopicFile(file, prefix) {
    if (!file) return;
    if (!S.ai.configured) { toast("先配置模型"); settingsModal("ai"); return; }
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

  function editAssignmentModal() {
    var a = currentAssignment();
    if (!a) { toast("还没有作业"); return; }
    openModal(
      '<div class="mhead"><div><h3>编辑题目 · ' + esc(a.title) + '</h3><p>题目、班级、要点、要求和提示词都能改；也可以重新拍题目照片让 AI 覆盖。</p></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody">' +
      topicDropHTML("etopic-pick", "topic-img-edit", "etopic-status", "etopic-prev") +
      '<div class="field"><span>作文题目</span><input class="input" id="ea-title" value="' + esc(a.title) + '"></div>' +
      '<div class="field"><span>班级</span>' + ddHTML("ea-class", a.cls, classDDItems(a.cls)) + '<input type="hidden" id="ea-cls" value="' + esc(a.cls) + '"></div>' +
      '<div class="field"><span>题目要求</span><textarea class="input" id="ea-req" style="min-height:90px">' + esc(formatRequirement(a.requirement)) + "</textarea></div>" +
      '<div class="field"><span>要点（每行一条，最多四条）</span><textarea class="input" id="ea-pts" style="min-height:76px">' + esc((a.points || []).map(function (p) { return p.t; }).join("\n")) + "</textarea></div>" +
      '<div class="field"><span>系统提示词</span><textarea class="input" id="ea-prompt" style="min-height:130px;font-family:var(--mono);font-size:11px">' + esc(promptFor(a)) + "</textarea>" +
      '<div class="rowflex" style="margin-top:6px"><button class="btn btn--line btn--sm" data-act="draft-edit-prompt">AI 生成提示词初稿</button><span class="tiny" id="edit-draft-status"></span></div></div>' +
      "</div>" +
      '<div class="mfoot"><button class="btn btn--danger" data-act="delete-assignment">删除题目</button><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button>' +
      '<button class="btn btn--primary" data-act="save-assignment">保存</button></div>',
      "modal--wide"
    );
  }

  async function draftEditPrompt() {
    var a = {
      title: ($("#ea-title").value || "").trim(),
      requirement: ($("#ea-req").value || "").trim(),
      points: ($("#ea-pts").value || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean),
      cls: ($("#ea-cls").value || "").trim()
    };
    if (!a.requirement) { toast("先填写题目要求"); return; }
    if (!S.ai.configured) { toast("先配置模型"); settingsModal("ai"); return; }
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
      cls: ($("#na-cls").value || "").trim() || currentAssignment().cls
    };
    if (!a.requirement) { toast("先填写题目要求"); return; }
    if (!S.ai.configured) { toast("先配置模型"); settingsModal("ai"); return; }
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
  function promptModal() {
    var a = currentAssignment();
    if (!a) { toast("还没有作业，先新建一份"); return; }
    openModal(
      '<div class="mhead"><div><h3>系统提示词 · ' + esc(a.title) + '</h3><p>只作用于当前作业。批改时作为 system message 发送。</p></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody"><textarea class="input" id="prompt-text" style="min-height:320px;font-family:var(--mono);font-size:11.5px;line-height:1.7">' + esc(promptFor(a)) + "</textarea>" +
      '<div class="rowflex" style="margin-top:8px"><button class="btn btn--line btn--sm" data-act="draft-current-prompt">AI 初稿</button>' +
      '<button class="linkbtn" data-act="reset-prompt">恢复标准模板</button><span class="tiny muted" style="margin-left:auto" id="prompt-status"></span></div></div>' +
      '<div class="mfoot"><span class="hint">保存在本机浏览器</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button><button class="btn btn--primary" data-act="save-prompt">保存</button></div>',
      "modal--wide"
    );
  }

  async function draftCurrentPrompt() {
    var a = currentAssignment();
    var st = $("#prompt-status");
    if (!S.ai.configured) { toast("先配置模型"); settingsModal("ai"); return; }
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
    var root = $("#overlay");
    root.innerHTML = '<div class="scrim" data-close></div><div class="modal ' + (cls || "") + '">' + html + "</div>";
    requestAnimationFrame(function () {
      $(".scrim", root).classList.add("on");
      $(".modal", root).classList.add("on");
    });
    root.dataset.open = "1";
    var first = $(".modal input, .modal textarea, .modal select", root);
    if (first) setTimeout(function () { first.focus(); }, 60);
  }
  function closeModal() {
    var root = $("#overlay");
    var scrim = $(".scrim", root), modal = $(".modal", root);
    if (scrim) scrim.classList.remove("on");
    if (modal) modal.classList.remove("on");
    root.dataset.open = "";
    setTimeout(function () { if (!root.dataset.open) root.innerHTML = ""; }, 180);
  }

  function settingsModal(section) {
    var themes = [["auto", "跟随系统"], ["light", "浅色"], ["dark", "深色"]];
    var presets = (S.ai.presets && S.ai.presets.length) ? S.ai.presets : [
      { id: "opencode-go", label: "OpenCode Go", baseUrl: "https://opencode.ai/zen/go/v1", model: "deepseek-v4.1-flash" },
      { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
      { id: "custom", label: "自定义", baseUrl: "", model: "" }
    ];
    var presetId = S.ai.configured ? S.ai.preset : (presets[0] && presets[0].id);
    var first = presets.filter(function (p) { return p.id === presetId; })[0] || presets[0] || {};
    var baseUrl = S.ai.baseUrl || first.baseUrl || "";
    var model = S.ai.model || first.model || "";
    var presetBtns = presets.map(function (p) {
      return '<button class="ai-preset' + (p.id === presetId ? " on" : "") + '" data-preset="' + esc(p.id) + '" data-base="' + esc(p.baseUrl) + '" data-model="' + esc(p.model) + '">' + esc(p.label) + "</button>";
    }).join("");
    var sourceText = S.ai.source === "user" ? "本账号配置" : S.ai.source === "env" ? "服务端环境变量" : "未配置";
    var statusText = S.ai.configured ? "已配置 · " + (S.ai.model || "") + " · " + sourceText : "未配置：批改与图片识别不可用";

    openModal(
      '<div class="mhead"><div><h3>设置</h3><p>外观、模型与本地数据。</p></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody">' +
      '<div class="field"><span>主题</span><div class="radio-row">' +
      themes.map(function (t) { return '<label class="radio"><input type="radio" name="theme" value="' + t[0] + '"' + (S.theme === t[0] ? " checked" : "") + ">" + t[1] + "</label>"; }).join("") +
      "</div></div>" +
      '<div class="field" style="margin-top:14px"><span>显示</span><label class="check"><input type="checkbox" id="show-elo"' + (S.showElo ? " checked" : "") + "> 显示等级分（Elo）</label>" +
      '<p class="tiny muted" style="margin-top:4px">关闭后学生榜、学生页和走势图不再出现等级分；后台仍会计算，不影响数据。</p></div>' +
      '<div class="field" style="margin-top:20px"><span>AI 模型</span><div class="ai-grid">' +
      '<div class="ai-presets" id="ai-presets">' + presetBtns + "</div>" +
      '<div class="ai-row"><label>Base URL</label><input class="input" id="ai-base" value="' + esc(baseUrl) + '" spellcheck="false"></div>' +
      '<div class="ai-row"><label>模型名</label><div class="ai-model-line"><input class="input" id="ai-model" value="' + esc(model) + '" spellcheck="false"><button class="btn btn--line btn--sm" data-act="ai-models">获取模型</button></div></div>' +
      '<div id="ai-model-wrap"></div>' +
      '<div class="ai-row"><label>API Key</label><input class="input" id="ai-key" type="password" placeholder="' + (S.ai.hasKey ? "已保存 " + esc(S.ai.maskedKey || "••••••") + "，留空不修改" : "粘贴密钥") + '" autocomplete="off"></div>' +
      "</div>" +
      '<p class="ai-status' + (S.ai.configured ? " ok" : "") + '" id="ai-status">' + esc(statusText) + "</p>" +
      '<div class="rowflex" style="margin-top:8px"><button class="btn btn--line btn--sm" data-act="ai-test">测试连接</button>' +
      '<button class="btn btn--primary btn--sm" data-act="ai-save">保存配置</button>' +
      '<button class="btn btn--ghost btn--sm" data-act="ai-clear"' + (S.ai.source === "user" ? "" : " disabled") + ">清除本账号配置</button></div>" +

      "</div>" +
      '<div class="field" style="margin-top:20px"><span>批改行为</span>' +
      '<div class="ai-row"><label>并行识别</label><input class="input" id="ocr-conc" type="number" min="1" max="20" step="1" value="' + S.ocrConc + '"></div>' +
      '<div class="ai-row"><label>并行批改</label><input class="input" id="grade-conc" type="number" min="1" max="20" step="1" value="' + S.gradeConc + '"></div>' +
      '<p class="tiny muted">识别默认同时处理 10 张；批改按设定的份数并行。两者都可填 1–20。</p></div>' +
      '<div class="field" style="margin-top:20px"><span>用量与花费</span><p class="tiny muted">用量、每日/每周 Token 图和花费估算已移到独立页面。</p><button class="btn btn--line btn--sm" data-act="open-usage">查看用量</button></div>' +
      '<div class="field" style="margin-top:20px"><span>诊断</span><p class="tiny muted">遇到批改中断、网络错误或并发异常时，导出日志可以定位问题。服务端日志在 <span class="mono">data/logs/server.log</span>。</p><div class="rowflex"><button class="btn btn--line btn--sm" data-act="export-logs">导出客户端日志</button><button class="btn btn--ghost btn--sm" data-act="clear-logs">清空</button></div></div>' +
      '<div class="field" style="margin-top:20px"><span>数据</span><div class="rowflex">' + (S.demo ? '<button class="btn btn--line btn--sm" data-act="reset-demo">重置演示数据</button>' : "") + '<button class="btn btn--line btn--sm" data-act="clear-custom">清除上传的习作</button></div>' +
      '<p class="tiny muted" style="margin-top:8px">作文、自建作业与批改状态保存在服务器（data/desk，按账号隔离），浏览器保留缓存；同一账号换窗口会自动同步。学生名单也在服务端。</p></div>' +
      "</div>" +
      '<div class="mfoot"><span class="hint">' + (S.local ? "本地预览（未连接服务端）" : "已登录 · " + esc(S.user ? S.user.username : "")) + '</span><span class="spacer"></span><button class="btn btn--primary" data-close>完成</button></div>',
      "modal--wide"
    );
    if (section === "ai") setTimeout(function () { var el = $("#ai-key"); if (el) el.focus(); }, 80);
  }

  function addStudentModal() {
    var a = currentAssignment();
    if (!a) { toast("先新建一份作业"); return; }
    var classes = classesList();
    openModal(
      '<div class="mhead"><div><h3>添加学生</h3><p>加入名单后，图片识别到同名学生会自动匹配班级。</p></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody"><div class="ai-grid">' +
      '<div class="ai-row"><label>姓名</label><input class="input" id="as-name"></div>' +
      '<div class="ai-row"><label>学号</label><input class="input" id="as-no" placeholder="可留空"></div>' +
      '<div class="ai-row"><label>班级</label><div>' + ddHTML("as-class", (currentAssignment() || {}).cls || "", classDDItems((currentAssignment() || {}).cls || "")) + '<input type="hidden" id="as-class-hidden" value="' + esc((currentAssignment() || {}).cls || "") + '"></div>' +
      '<datalist id="class-list">' + classes.map(function (c) { return '<option value="' + esc(c) + '">'; }).join("") + "</datalist></div>" +
      "</div></div>" +
      '<div class="mfoot"><span class="hint">按账号保存</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button>' +
      '<button class="btn btn--primary" data-act="create-student">添加</button></div>',
      "modal--wide"
    );
  }

  /* ---------- AI config ---------- */
  async function loadAI() {
    var body = await api("/api/ai-config");
    if (!body) return;
    if (body.__status === 200) S.ai = body;
    else if (body.__status === 404) S.ai = { configured: false, presets: [], model: "", baseUrl: "", hasKey: false, source: "none" };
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

  async function saveAI() {
    var base = ($("#ai-base").value || "").trim();
    var model = ($("#ai-model").value || "").trim();
    var key = ($("#ai-key").value || "").trim();
    var onPreset = $("#ai-presets .on");
    var preset = onPreset ? onPreset.dataset.preset : "custom";
    if (!base || !model) { setAIStatus("Base URL 与模型名都要填", "err"); return; }
    var body = await api("/api/ai-config", { method: "POST", body: JSON.stringify({ baseUrl: base, model: model, apiKey: key, preset: preset }) });
    if (!body) return;
    if (body.__status !== 200) { setAIStatus(body.message || "保存失败", "err"); return; }
    S.ai = body;
    setAIStatus("已保存 · " + S.ai.model, "ok");
    renderTopbar();
    var k = $("#ai-key");
    if (k) { k.value = ""; k.placeholder = S.ai.hasKey ? "已保存 " + (S.ai.maskedKey || "••••") + "，留空不修改" : "粘贴密钥"; }
    toast("模型配置已保存");
    fetchModels();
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
      setAIStatus("连接成功 · " + body.model + " · " + body.latencyMs + "ms", "ok");
      fetchModels();
    } else setAIStatus("连接失败：" + (body.message || "未知错误"), "err");
  }

  function setAIStatus(text, cls) {
    var el = $("#ai-status");
    if (!el) return;
    el.textContent = text;
    el.className = "ai-status" + (cls ? " " + cls : "");
  }

  /* ---------- score ---------- */
  function changeScore(k, d) {
    var found = findSubGlobal(S.route.sid);
    if (!found || !found.sub.scores) return;
    var max = DESK.rubric.filter(function (r) { return r.key === k; })[0].max;
    var v = Math.max(0, Math.min(max, (Number(found.sub.scores[k]) || 0) + d));
    found.sub.scores[k] = v;
    var input = $('.stepper input[data-k="' + k + '"]');
    if (input) input.value = v;
    refreshTotal(found.sub);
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
  async function buildPdfHTML(kind, subs) {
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
    if (kind === "class") fragment = fragment.replace('<div class="pdf-root">', '<div class="pdf-root pdf-class">');
    var printCss = [
      "html,body{margin:0!important;background:#fff!important;width:auto!important}",
      "body{width:794px;margin:0 auto!important}",
      ".pdf-stage{position:static!important;left:auto!important;top:auto!important;width:auto!important;z-index:auto!important;background:#fff!important}",
      ".pdf-root{width:794px!important;margin:0 auto!important;box-shadow:none!important}",
      ".pdf-root .report{padding:0 0 4mm!important; max-width:none!important}",
      ".pdf-cover{padding:0 0 8mm!important}",
      ".pdf-class .pdf-cover{break-after:page;page-break-after:always}",
      ".pdf-class .report{break-before:page;page-break-before:always}",
      ".pdf-root .rhead{break-after:avoid}",
      ".pdf-root .rsec{break-inside:auto}",
      ".pdf-root .rsec>h4{break-after:avoid}",
      ".pdf-root .answers,.pdf-root .rcard{break-inside:avoid}",
      ".pdf-root .rsec p{orphans:3;widows:3}",
      "@page{size:A4;margin:15mm 13mm 16mm}",
      "@media print{html,body{width:auto!important}.pdf-root{width:auto!important}.pdf-stage{width:auto!important}.pdf-root .report{padding:0 0 4mm!important}.pdf-cover{padding:0 0 8mm!important}}"
    ].join("\n");
    return '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><title>' +
      "Grading Desk" + '</title><style>' + PDF_CSS_CACHE + "\n" + printCss +
      '</style></head><body><div class="pdf-stage">' + fragment + "</div></body></html>";
  }

  async function exportPDF(kind, one) {
    var a = currentAssignment();
    var subs = kind === "class" ? a.submissions : [one];
    var done = subs.filter(function (s) { return s.status === "done"; });
    if (!done.length) { toast("还没有已批改的作文"); return; }
    toast("正在生成可复制文字的 PDF…");
    try {
      var list = kind === "class" ? done : [done[0]];
      var html = await buildPdfHTML(kind === "class" ? "class" : "student", list);
      var resp = await fetch("/api/pdf", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ html: html, name: fileSafe(a.title + (kind === "class" ? "-全班报告" : "-" + done[0].name)) })
      });
      if (!resp.ok) {
        var msg = "PDF 生成失败";
        try { var err = await resp.json(); msg = err.message || msg; } catch (e) { }
        throw new Error(msg);
      }
      var blob = await resp.blob();
      if (!blob.size) throw new Error("PDF 为空");
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = fileSafe(a.title + (kind === "class" ? "-全班报告" : "-" + done[0].name)) + ".pdf";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
      toast("PDF 已生成（文字可复制）");
    } catch (e) {
      toast("PDF 生成失败：" + (e.message || "未知错误"));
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
    if (!found || found.sub.status !== "done") { toast("先批改再导出"); return; }
    E.setAssignment(found.a);
    download(fileSafe(found.sub.name + "-" + found.sub.no + "-作文批改报告") + ".md", E.mdStudent(found.sub));
    toast("已导出 Markdown");
  }
  function exportAllMD() {
    var a = currentAssignment(); E.setAssignment(a);
    download(fileSafe(a.title + "-教学教研与反馈报告") + ".md", E.mdAll(a.submissions));
    toast("已导出 Markdown");
  }
  function exportHTML() {
    var a = currentAssignment(); E.setAssignment(a);
    download(fileSafe(a.title + "-全班作文批改报告合集") + ".html", E.standaloneHTML(a.submissions), "text/html;charset=utf-8");
    toast("已导出 HTML");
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
      ? '<div class="user-card"><b>' + esc(S.user.name || S.user.username) + "</b><span>" + esc(S.user.username) + ' · 已登录</span></div><button data-act="logout">退出登录</button>'
      : '<div class="user-card"><b>本地预览</b><span>未连接服务端</span></div>';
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
        var wrap = el.closest(".dd");
        var menu = $(".dd-menu", wrap);
        var open = menu && !menu.hidden;
        closeAllDD();
        if (!open && menu) { menu.hidden = false; wrap.classList.add("open"); }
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
          setClassValue("b-cls-" + bm[1], ddId, bCls);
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
            toast("班级已更新");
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
          setClassValue(classMap[ddId], ddId, ddVal);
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
      case "upload": uploadModal(); break;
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
        writeLS(key("deleted-assignments.v1"), JSON.stringify(S.deletedAssignments));
        queueSync();
        S.assignments = S.assignments.filter(function (x) { return x.id !== da2.id; });
        if (S.lastJob && S.lastJob.assignmentId === da2.id) { S.lastJob = null; saveLastJob(); }
        delete S.prompts[da2.id];
        delete S.metaOverrides[da2.id];
        savePrompts();
        writeLS(key("meta.v1"), JSON.stringify(S.metaOverrides));
        if (da2.custom) saveAssignments();
        saveCustom();
        saveStates();
        closeModal();
        S.assignmentId = S.assignments[0] ? S.assignments[0].id : null;
        location.hash = "#/";
        toast("题目已删除");
        break;
      }
      case "new-topic-start": startNewAssignment(); break;
      case "new-topic-remove": {
        if (NEW_TOPIC.preview) URL.revokeObjectURL(NEW_TOPIC.preview);
        NEW_TOPIC = { file: null, preview: "" };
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
        var ncls = ($("#sub-cls").value || "").trim() || ssm.a.cls;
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
        toast("已保存");
        break;
      }
      case "topic-parse-edit": parseTopicEdit(); break;
      case "draft-edit-prompt": draftEditPrompt(); break;
      case "save-assignment": {
        var ea = currentAssignment();
        var t = ($("#ea-title").value || "").trim();
        var r = formatRequirement(($("#ea-req").value || "").trim());
        var cl = ($("#ea-cls").value || "").trim();
        var ps = ($("#ea-pts").value || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 4);
        var pp = ($("#ea-prompt").value || "").trim();
        if (!t) { toast("先填作文题目"); return; }
        ea.title = t;
        ea.cls = cl || ea.cls;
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
        toast("题目已保存");
        break;
      }
      case "add-student": addStudentModal(); break;
      case "create-student": {
        var nm = ($("#as-name").value || "").trim();
        if (!nm) { toast("先填姓名"); return; }
        await addRoster({ name: nm, no: ($("#as-no").value || "").trim(), class: ($("#as-class-hidden").value || "").trim() || "未分班" });
        closeModal(); render();
        toast("已加入学生名单");
        break;
      }
      case "create-assignment": {
        var title = ($("#na-title").value || "").trim();
        var req = formatRequirement(($("#na-req").value || "").trim());
        var ptxt = ($("#na-pts").value || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 4);
        var prompt = ($("#na-prompt").value || "").trim() || DESK.standardPrompt;
        var clsInput = ($("#na-cls").value || "").trim();
        if (!title) { toast("先填作文题目"); return; }
        if (!clsInput) { toast("请填写班级（必填）"); return; }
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
        NEW_TOPIC = { file: null, preview: "" };
        S.assignmentId = meta.id;
        writeLS("desk.assign", meta.id);
        saveAssignments();
        closeModal();
        location.hash = "#/a/" + meta.id;
        render();
        toast("作业已创建");
        break;
      }
      case "topic-parse": parseTopicImage(); break;
      case "draft-new-prompt": draftPrompt(); break;
      case "draft-prompt": {
        if (!S.ai.configured) { toast("先配置模型，再生成提示词初稿"); settingsModal("ai"); break; }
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
        toast("已删除");
        break;
      }
      case "step": changeScore(el.dataset.k, Number(el.dataset.d)); break;
      case "to-report": S.tab = "report"; render(); toast("报告已按当前评分生成"); break;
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
        toast("批注已更新");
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
        toast("批注已删除");
        break;
      }
      case "save-comment": {
        var found = findSubGlobal(S.route.sid);
        var ta = $("[data-comment]");
        if (found && ta) { found.sub.comment = ta.value; if (found.sub.custom) saveCustom(); else saveStates(); }
        toast("已保存");
        break;
      }
      case "edit-prompt": promptModal(); break;
      case "settings": settingsModal(); break;
      case "theme":
        S.theme = effectiveTheme() === "dark" ? "light" : "dark";
        writeLS("desk.theme", S.theme);
        applyTheme();
        break;
      case "export-menu": exportMenu(el); break;
      case "user-menu": userMenu(el); break;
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
      case "regen": toast("摘要已重新计算"); render(); break;
      case "save-prompt": {
        var v = $("#prompt-text").value;
        if (v.trim().length < 20) { toast("提示词太短"); return; }
        S.prompts[S.assignmentId] = v;
        savePrompts();
        closeModal();
        render();
        toast("提示词已保存");
        break;
      }
      case "reset-prompt": $("#prompt-text").value = DESK.standardPrompt; break;
      case "open-usage": closeModal(); location.hash = "#/usage"; break;
      case "export-logs": {
        var logBody = JSON.stringify({ exportedAt: new Date().toISOString(), user: S.user ? S.user.username : "local", logs: S.logs }, null, 2);
        download("grading-desk-logs-" + new Date().toISOString().slice(0, 10) + ".json", logBody);
        toast("客户端日志已导出");
        break;
      }
      case "clear-logs": S.logs = []; writeLS(key("logs.v1"), "[]"); toast("客户端日志已清空"); break;
      case "reset-usage":
        S.usage = { calls: 0, input: 0, output: 0, cost: 0, byModel: {}, events: [] };
        saveUsage();
        closeModal(); render();
        toast("用量统计已重置");
        break;
      case "reset-demo":
        S.metaOverrides = {};
        S.deleted = {};
        S.deletedAssignments = {};
        S.lastJob = null;
        saveLastJob();
        writeLS(key("meta.v1"), "{}");
        rmLs(key("deleted.v1"));
        rmLs(key("deleted-assignments.v1"));
        rmLs(key("subs.v2")); rmLs(key("assignments.v2")); rmLs(key("prompts.v1")); rmLs(key("states.v1"));
        S.assignments = clone(DESK.assignments);
        S.prompts = {};
        S.assignmentId = S.assignments[0].id;
        queueSync(50);
        closeModal();
        render();
        toast("已重置为演示数据");
        break;
      case "clear-custom":
        S.assignments.forEach(function (a) { a.submissions = a.submissions.filter(function (s) { return !s.custom; }); });
        rmLs(key("subs.v2"));
        queueSync(50);
        closeModal(); render();
        toast("已清除上传的习作");
        break;
      case "ai-test": testAI(); break;
      case "ai-models": fetchModels(); break;
      case "ai-save": saveAI(); break;
      case "ai-clear": {
        var body = await api("/api/ai-config", { method: "DELETE" });
        if (!body) return;
        if (body.__status === 200) { S.ai = body; closeModal(); renderTopbar(); toast("已清除本账号配置"); }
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
        render(); toast("已加入名单");
        break;
      }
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
      toast(S.showElo ? "已显示等级分" : "已隐藏等级分（后台仍计算）");
    }
    if (e.target.id === "report-assign") { S.assignmentId = e.target.value; writeLS("desk.assign", S.assignmentId); render(); }
    if (e.target.id === "class-filter") { S.classFilter = e.target.value; render(); }
    if (e.target.id === "ocr-conc") {
      S.ocrConc = Math.max(1, Math.min(20, Number(e.target.value) || 10));
      writeLS("desk.ocrConc", String(S.ocrConc));
      e.target.value = S.ocrConc;
    }
    if (e.target.id === "grade-conc") {
      S.gradeConc = Math.max(1, Math.min(20, Number(e.target.value) || 1));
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
      var v = Math.max(0, Math.min(max, parseInt(e.target.value || "0", 10) || 0));
      found.sub.scores[k] = v;
      refreshTotal(found.sub);
      if (found.sub.custom) saveCustom(); else saveStates();
    }
  });

  document.addEventListener("input", function (e) {
    if (e.target.id === "ocr-conc") {
      S.ocrConc = Math.max(1, Math.min(20, Number(e.target.value) || 10));
      writeLS("desk.ocrConc", String(S.ocrConc));
    }
    if (e.target.id === "grade-conc") {
      S.gradeConc = Math.max(1, Math.min(20, Number(e.target.value) || 1));
      writeLS("desk.gradeConc", String(S.gradeConc));
    }
  });
  document.addEventListener("click", function (e) { if (!e.target.closest(".dd")) closeAllDD(); });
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
      if ($("#overlay").dataset.open) closeModal();
      hidePop(); hideMenu(); closeAllDD();
    }
    if (e.key === "Enter" && e.target.closest(".mk")) showPop(e.target.closest(".mk"));
  });

  $("#overlay").addEventListener("click", function (e) {
    if (e.target.classList.contains("scrim")) closeModal();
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
    }

    $("#btn-theme").addEventListener("click", function () { act("theme"); });
    $("#btn-settings").addEventListener("click", function () { settingsModal(); });
    $("#model-chip").addEventListener("click", function () { settingsModal("ai"); });
    $("#user-btn").addEventListener("click", function () { userMenu(this); });
  }

  boot();
})();
