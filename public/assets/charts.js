/* ============================================================
   批阅台 · SVG 图表（分数走势 / 等级分走势）
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, esc = ctx.esc;
    var avgScores = ctx.avgScores;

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

  /* 分数轴满分量：优先用服务端/数据层已解析的合计（DESK.rubricTotal），
     其次用评分配置源（DESK_RUBRIC.TOTAL），都拿不到时退回 20。 */
  function rubricTotal() {
    var v = ctx.DESK && ctx.DESK.rubricTotal;
    if (!(v > 0)) v = window.DESK_RUBRIC && window.DESK_RUBRIC.TOTAL;
    return v > 0 ? v : 20;
  }

  function scoreChartSVG(history, startIdx, wide) {
    var W = wide ? 1000 : 560, H = wide ? 280 : 230;
    var L = wide ? 40 : 32, R = wide ? 60 : 44, T = wide ? 18 : 14, B = wide ? 38 : 32;
    var n = history.length;
    if (!n) return '<div class="chart-empty">还没有已批改的作业。</div>';
    var total = rubricTotal();
    function x(i) { return chartX(i, n, L, R, W); }
    function y(v) { return T + (H - T - B) * (1 - Math.max(0, Math.min(total, v)) / total); }
    var avg = avgScores(history);
    var grid = [0, 0.25, 0.5, 0.75, 1].map(function (p) {
      return Math.round(p * total * 100) / 100;
    }).map(function (v) {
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

    return { chartWindowStart: chartWindowStart, chartRangeControl: chartRangeControl, chartDate: chartDate, chartTicks: chartTicks, chartX: chartX, scoreChartSVG: scoreChartSVG, ratingPointsFor: ratingPointsFor, ratingScale: ratingScale, ratingChartSVG: ratingChartSVG };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.charts = { init: init };
})();
