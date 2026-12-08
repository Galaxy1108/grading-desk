/* ============================================================
   批阅台 · 学生页（走势图容器 / 分数段 / 五维 / 弱点）
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, E = ctx.E, DESK = ctx.DESK, esc = ctx.esc;
    var studentIndex = ctx.studentIndex, rankedList = ctx.rankedList, rankedByAvg = ctx.rankedByAvg;
    var classesList = ctx.classesList, ddHTML = ctx.ddHTML, classDDItems = ctx.classDDItems;
    var chartWindowStart = ctx.chartWindowStart, chartRangeControl = ctx.chartRangeControl;
    var scoreChartSVG = ctx.scoreChartSVG, ratingPointsFor = ctx.ratingPointsFor, ratingChartSVG = ctx.ratingChartSVG;
    var avgScores = ctx.avgScores, classDimAvgs = ctx.classDimAvgs, issueStats = ctx.issueStats;
    var TOTAL = DESK.rubricTotal;
    var persist = ctx.persist, key = ctx.key, readLS = ctx.readLS;
    var render = ctx.render, toast = ctx.toast, logEvent = ctx.logEvent;

  /* 姓名 + 班级（缺省未分班）+ 学号（双方都有时）严格对齐名单，避免同名跨班误判。 */
  function rosterEntry(name, no, cls) {
    var c = cls || "未分班";
    return (S.roster || []).filter(function (r) {
      if (String(r.name || "") !== String(name || "")) return false;
      if (String(r.class || "未分班") !== String(c)) return false;
      return !r.no || !no || String(r.no) === String(no);
    })[0] || null;
  }

  /* ---------- 等级分说明：本地偏好 ----------
     写入统一走 sync.js 的 persist()：这里只在 STORE_KINDS 里登记一个
     设备级、不参与服务器同步的缓存类型（思路同 desk.theme 这类偏好），
     不直接读写 localStorage 绕过统一入口。 */
  var HINT_KIND = "eloHint";
  var HINT_CACHE = "elo-hint.v1";
  if (ctx.STORE_KINDS && !ctx.STORE_KINDS[HINT_KIND]) {
    ctx.STORE_KINDS[HINT_KIND] = { cache: HINT_CACHE, sync: false, field: "" };
  }

  function hintSeen() {
    var raw = readLS(key(HINT_CACHE));
    if (raw === null || raw === undefined) return false;
    try {
      var v = JSON.parse(raw);
      return v === true || v === 1 || v === "1";
    } catch (e) {
      return raw === "true" || raw === "1";
    }
  }
  function rememberHint() {
    if (!persist) { if (logEvent) logEvent("elo-hint.persist", { error: "persist 未注入" }); return; }
    try { persist(HINT_KIND, true); } catch (e) {
      if (logEvent) logEvent("elo-hint.persist", { error: e.message });
    }
  }
  /* 说明里的两个按钮（知道了 / 再打开的小问号）用事件委托处理：
     views 层只产出结构，不能在 HTML 里写 onclick（CSP 禁止内联脚本）。 */
  function onHintClick(e) {
    var el = e.target && e.target.closest ? e.target.closest("[data-elo-hint]") : null;
    if (!el) return;
    var mode = el.getAttribute("data-elo-hint");
    if (mode === "close") {
      S.eloHintOpen = false;
      rememberHint();
      render();
      toast("已记住：等级分说明不再自动显示", "", { type: "ok" });
    } else if (mode === "open") {
      S.eloHintOpen = true;
      render();
    }
  }
  document.addEventListener("click", onHintClick);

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
    var roster = rosterEntry(st.name, st.no, st.cls);
    var inRoster = !!roster;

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
          '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.avg === null ? "—" : st.avg.toFixed(1)) + '<span class="unit">/ ' + TOTAL + '</span></span></div>' +
          "</section>"
        : '<section class="stats">' +
          '<div class="stat"><span class="stat-k">等级分</span><span class="stat-v">' + (classRating === null ? st.rating : classRating) + '<em>Elo</em></span></div>' +
          '<div class="stat"><span class="stat-k">班内排名</span><span class="stat-v">' + (cst && cst.games ? classRank : "—") + '<span class="unit">' + (cst && cst.games ? "共 " + classList.length + " 人" : "班内未比较") + "</span></span></div>" +
          '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.avg === null ? "—" : st.avg.toFixed(1)) + '<span class="unit">/ ' + TOTAL + '</span></span></div>' +
          '<div class="stat"><span class="stat-k">提交</span><span class="stat-v">' + (st.count || 0) + '<span class="unit">份</span></span></div>' +
          "</section>")
      : '<section class="stats">' +
        '<div class="stat"><span class="stat-k">总榜排名</span><span class="stat-v">' + (rank || "—") + '<span class="unit">按平均分</span></span></div>' +
        '<div class="stat"><span class="stat-k">平均分</span><span class="stat-v">' + (st.avg === null ? "—" : st.avg.toFixed(1)) + '<span class="unit">/ ' + TOTAL + '</span></span></div>' +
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

    /* 等级分说明：只在显示等级分时出现；看过一次（desk.eloHintSeen 类偏好）后不再自动弹出，
       但表头的小问号一直保留，可以随时再打开。 */
    var hintSeenNow = hintSeen();
    var hintOpen = !!S.eloHintOpen;
    var hintHTML = (S.showElo && (!hintSeenNow || hintOpen))
      ? '<section class="elo-hint" role="note" aria-labelledby="elo-hint-t"><div class="elo-hint-body">' +
        '<b class="elo-hint-t" id="elo-hint-t">等级分怎么理解</b>' +
        '<p class="elo-hint-p">等级分只用于相对排序，不是官方分数。基线 1000；每份作业批改完成后，按同班同学这一次的表现对比更新一次（K 随已做作业数从 32 降到 16，未命名提交不计）。班内等级分只在本班内比较，不能跨班直接比；本页走势图优先使用班内等级分。</p>' +
        "</div>" +
        '<div class="elo-hint-acts"><button type="button" class="btn btn--primary btn--sm" data-elo-hint="close">知道了</button></div></section>'
      : "";
    var hintEntry = S.showElo
      ? '<button type="button" class="elo-hint-q" data-elo-hint="open" title="等级分说明：基线 1000，每份作业按同班对比更新，只用于相对排序" aria-label="等级分说明">?</button>'
      : "";

    return '' +
      '<div class="crumb"><a href="#/">工作台</a><span class="sep">/</span><a href="#/students">学生榜</a><span class="sep">/</span><span class="now">' + esc(st.name) + "</span></div>" +
      '<header class="dhead"><div><h2>' + esc(st.name) + '<span class="no">' + esc(st.no || "—") + "</span></h2>" +
      '<div class="chips"><span class="tag">' + esc(st.cls) + '</span>' + (S.showElo ? '<span class="tag">等级分 ' + st.rating + "</span>" + hintEntry : "") + '<span class="tag">' + (st.count || 0) + " 次作业</span>" +
      (inRoster ? '<span class="tag tag--blue">名单内</span>' : '<span class="tag">不在名单</span>') + "</div></div>" +
      '<div class="dhead-actions">' + ddHTML("student-class-dd", st.cls, classDDItems(st.cls)) +
      (inRoster ? "" : '<button class="btn btn--line" data-act="add-to-roster" data-key="' + esc(st.key) + '">加入名单</button>') +
      (inRoster ? '<button class="btn btn--line" data-act="remove-from-roster" data-id="' + esc(roster.id) + '" title="只移出名单，不删除作文">移出名单</button>' : "") +
      '<a class="btn btn--line" href="#/students">返回学生榜</a></div></header>' +

      hintHTML +
      statsHtml +
      chartPanel +
      analytics +

      '<section class="panel" style="margin-top:16px"><div class="panel-h"><span class="panel-t">历次作业</span><span class="count">' + history.length + " 份</span></div>" +
      (rows ? '<div class="table-wrap"><table class="tbl"><thead><tr><th>作业</th><th>学期</th><th class="num">得分</th><th>档位</th><th>时间</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>" : '<div class="empty">还没有已批改的作业。</div>') +
      "</section>";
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

    return { studentHTML: studentHTML, bandPanel: bandPanel, dimsPanel: dimsPanel, weakPanel: weakPanel };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.student = { init: init };
})();
