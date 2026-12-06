/* ============================================================
   批阅台 · 用量页
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, esc = ctx.esc;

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

    return { usageHTML: usageHTML, usageFmt: usageFmt, usageDateKey: usageDateKey, usageWeekStart: usageWeekStart };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.usage = { init: init };
})();
