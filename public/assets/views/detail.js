/* ============================================================
   批阅台 · 批改详情页
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, E = ctx.E, DESK = ctx.DESK, esc = ctx.esc;
    var total = ctx.total, wordsOf = ctx.wordsOf, pad2 = ctx.pad2;
    var nameLink = ctx.nameLink, statusPill = ctx.statusPill;
    var TOTAL = DESK.rubricTotal;

  /* ---------- 批改等待：计时 / 预计剩余 ---------- */
  function aiReady() { return !!(S.ai && S.ai.configured) && S.aiTest !== "fail"; }
  function fmtWait(ms) {
    var s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    return Math.floor(s / 60) + ":" + pad2(s % 60);
  }
  function fmtRemain(ms) {
    if (ms <= 0) return "可能还需一会儿";
    var s = Math.max(1, Math.round(ms / 1000));
    return s < 60 ? "约 " + s + " 秒" : "约 " + Math.ceil(s / 60) + " 分钟";
  }
  /** 历史批改耗时中位数（所有作业里已完成的 gradeMs）；没有历史时返回 0。 */
  function medianGradeMs() {
    var arr = [];
    S.assignments.forEach(function (as) {
      (as.submissions || []).forEach(function (s) {
        var ms = Number(s.gradeMs);
        // 重新批改时当前这份已变成 grading，但它上一次的耗时仍是有效历史。
        if (isFinite(ms) && ms > 0) arr.push(ms);
      });
    });
    if (!arr.length) return 0;
    arr.sort(function (x, y) { return x - y; });
    var mid = Math.floor(arr.length / 2);
    return arr.length % 2 ? arr[mid] : Math.round((arr[mid - 1] + arr[mid]) / 2);
  }
  function signed(n) {
    n = Math.round((Number(n) || 0) * 10) / 10;
    if (!n) return "0";
    return (n > 0 ? "+" : "") + (n % 1 === 0 ? String(n) : n.toFixed(1));
  }

  /* ---------- detail ---------- */
  function detailHTML(a, sub) {
    var done = sub.status === "done";
    var ready = aiReady();
    var adj = done ? E.adjustInfo(sub) : null;
    var adjByKey = {};
    if (adj) adj.dims.forEach(function (d) { adjByKey[d.key] = d; });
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

    var goSettings = '<button class="btn btn--primary btn--sm" data-act="go-ai-settings" title="先配置 AI 模型并测试连接">去设置</button>';
    var needModel = S.ai && S.ai.configured
      ? "上次连接测试没有通过：先到设置里测试连接"
      : "还没有可用的 AI 模型：批改与图片识别都要先配置模型并测试连接。";
    var notice = "";
    if (sub.status === "error") {
      notice = '<div class="pending-note pending-note--err"><div><b>批改失败</b> ' + esc(sub.error || "模型接口返回异常。") + '</div>' +
        (ready ? '<button class="btn btn--ghost btn--sm" data-act="grade-one" data-id="' + esc(sub.id) + '">重试</button>' : goSettings) + '</div>';
    } else if (sub.status === "grading") {
      var since = Number(sub._gradeStartedAt) || Date.now();
      var elapsed = Math.max(0, Date.now() - since);
      var est = medianGradeMs();
      var pct = est ? Math.max(2, Math.min(96, elapsed / est * 100)) : 0;
      notice = '<div class="pending-note pending-note--grading">' +
        '<div class="grade-wait">' +
        '<div><b>' + (S.recovering ? "已恢复，正在等待服务端结果" : "正在批改") + '</b> 完成后会自动刷新，请稍候。</div>' +
        '<div class="grade-wait-line" data-grade-wait data-since="' + since + '" data-est="' + (est || "") + '">' +
        '<span>已用 <b class="mono" data-grade-elapsed>' + fmtWait(elapsed) + "</b></span>" +
        (est
          ? '<span>预计剩余 <b class="mono" data-grade-remain>' + fmtRemain(est - elapsed) + "</b></span>"
          : '<span class="grade-wait-hint">通常 1–2 分钟</span>') +
        '<span class="grade-track"><span class="grade-fill' + (est ? "" : " grade-fill--indet") + '" data-grade-fill' + (est ? ' style="width:' + pct.toFixed(1) + '%"' : "") + '></span></span>' +
        "</div></div>" +
        '<div class="grade-wait-side"><button class="btn btn--ghost btn--sm" data-act="cancel-grade" data-id="' + esc(sub.id) + '">取消</button>' +
        '<span class="mono tiny" style="letter-spacing:.18em">' + (S.recovering ? "RECOVERING" : "WAITING") + "</span></div></div>";
    } else if (sub.status === "queued") {
      notice = '<div class="pending-note"><div><b>排队中</b> 并行批改位已满，轮到它会自动开始。</div>' +
        '<div class="grade-wait-side"><button class="btn btn--ghost btn--sm" data-act="cancel-grade" data-id="' + esc(sub.id) + '">取消</button>' +
        '<span class="mono tiny" style="letter-spacing:.18em">QUEUED</span></div></div>';
    } else if (!done) {
      notice = ready
        ? '<div class="pending-note"><div><b>等待批改</b> 正文和扫描件已保存，点右侧开始。</div><button class="btn btn--primary btn--sm" data-act="grade-one" data-id="' + esc(sub.id) + '">开始批改</button></div>'
        : '<div class="pending-note pending-note--warn"><div><b>' +
          (S.ai && S.ai.configured ? "模型还不可用" : "还没有可用的 AI 模型") + "</b> " + esc(needModel) + "</div>" + goSettings + "</div>";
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
      var ad = adjByKey[r.key];
      return '<div class="score-row' + (ad ? " is-adjusted" : "") + '" data-k="' + r.key + '"><label>' + esc(r.label) +
        '<span class="adj-mark" data-adjust-mark="' + r.key + '"' + (ad ? ' title="人工调整：AI ' + ad.ai + " → 人工 " + ad.manual + '"' : " hidden") + '>人工</span></label>' +
        '<div class="stepper"><button data-act="step" data-k="' + r.key + '" data-d="-1" aria-label="减">−</button>' +
        '<input value="' + v + '" data-k="' + r.key + '" inputmode="numeric" aria-label="' + esc(r.short) + '">' +
        '<button data-act="step" data-k="' + r.key + '" data-d="1" aria-label="加">+</button></div>' +
        '<span class="max">/' + r.max + "</span></div>";
    }).join("");

    var waitRows = DESK.rubric.map(function (r) {
      return '<div class="score-row score-row--wait"><label>' + esc(r.label) + '</label><span class="wait-val">—</span><span class="max">/' + r.max + "</span></div>";
    }).join("");
    var adjText = adj
      ? "已人工调整：" + adj.text + (adj.atText ? " · " + adj.atText : "") + " · 以教师人工分为准。"
      : "";
    var rubric = done
      ? '<div class="score-list">' + rows + "</div>" +
        '<div class="total-row"><b data-total>' + tot + '</b><span class="of">/ ' + TOTAL + '</span><span class="band band--' + band.id + '" data-band>' + band.name + "</span>" +
        (adj ? '<span class="adj-chip" data-adjust-flag title="' + esc(adjText) + '">已人工调整</span>' : '<span class="adj-chip" data-adjust-flag hidden></span>') + "</div>" +
        '<p class="band-note" data-bandnote>' + esc(band.range ? band.name + " " + band.range + " · " + band.note : "未达档") + "</p>" +
        '<p class="adj-note" data-adjust-note' + (adj ? "" : " hidden") + ">" + esc(adjText) + "</p>" +
        '<div class="comment-field" style="margin-top:10px"><label>总评</label><textarea data-comment placeholder="写一点只有读过全文才说得出来的话……">' + esc(sub.comment || "") + "</textarea></div>" +
        '<div class="rubric-actions"><button class="btn btn--line" data-act="save-comment">保存评分</button><button class="btn btn--primary" data-act="to-report">生成报告</button></div>'
      : '<div class="score-list rubric-wait">' + waitRows + '</div><p class="rubric-hint">' + (sub.status === "grading" ? (S.recovering ? "已恢复，正在等待服务端结果…" : "批改中…") : sub.status === "queued" ? "排队中，轮到后自动开始" : ready ? "批改后显示五维得分，可再微调" : "配置模型并测试连接后即可批改") + "</p>";

    var hist = history.length > 1
      ? '<div class="history"><span>该生历次：</span>' + history.map(function (h) {
          return '<a class="' + (h.cur ? "now" : "") + '" href="#/s/' + h.id + '" title="' + esc(h.title) + '">' + h.score + "</a>";
        }).join("") + "</div>"
      : "";

    var bias = E.adjustStats(a.submissions);
    var biasPanel = '<section class="panel adj-bias-panel" data-adjust-bias' + (bias ? "" : " hidden") + ">" +
      '<div class="panel-h"><span class="panel-t">本作业 · AI 与人工偏差</span><span class="count" data-adjust-bias-count>' + (bias ? bias.n + " 份有调整" : "") + "</span></div>" +
      '<div class="adj-bias-body" data-adjust-bias-body>' + (bias ? E.adjustBiasHTML(a.submissions) : "") + "</div></section>";

    return '' +
      '<div class="crumb"><a href="#/">工作台</a><span class="sep">/</span><a href="#/a/' + esc(a.id) + '">' + esc(a.title) + '</a><span class="sep">/</span><span class="now">' + esc(sub.name) + "</span></div>" +
      '<header class="dhead"><div><h2>' + nameLink(sub) + '<span class="no">' + esc(sub.no) + "</span></h2>" +
      '<div class="chips">' + statusPill(sub) + '<span class="tag">' + words + ' 词</span><span class="tag">' + esc(sub.time) + ' 提交</span>' +
      '<span class="tag">' + esc(sub.cls || a.cls) + "</span>" +
      (sub.gradedBy ? '<span class="tag tag--blue">' + esc(sub.gradedBy) + "</span>" : "") +
      '<span class="tag tag--warn" data-adjust-tag' + (adj ? "" : " hidden") + '>已人工调整</span>' + "</div>" + hist + "</div>" +
      '<div class="dhead-actions"><button class="btn btn--ghost" data-act="edit-sub-meta" data-id="' + esc(sub.id) + '">姓名/班级</button>' +
      '<button class="btn btn--ghost" data-act="back">返回</button>' +
      '<button class="btn btn--line" data-act="export-one-md">导出 MD</button>' +
      '<button class="btn btn--line" data-act="export-pdf-one">导出 PDF</button>' +
      (done ? (ready
        ? '<button class="btn btn--primary" data-act="regrade" data-id="' + esc(sub.id) + '">重新批改</button>'
        : '<button class="btn btn--primary" data-act="go-ai-settings" title="配置并测试模型后才能重新批改">去设置</button>') : "") +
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

      '<aside class="panel rubric"><div class="panel-h"><span class="panel-t">评分</span><span class="count">满分 ' + TOTAL + '</span></div>' + rubric + "</aside>" +
      "</div>" +
      biasPanel +
      '<p class="grade-leave-hint"><b>关于批改等待</b>离开或刷新页面不会中断服务端批改：服务端会继续完成并保留结果（默认 7 天），重新打开后会自动续接并显示结果，不会重新调用模型。只有服务端也找不到这次任务（超过保留期或服务重启）时，才显示「批改中断」，点「重试」会重新调用模型（再次消耗额度）。本页的「取消」只停止本页等待与后续排队，不会撤回已发给服务端的请求。</p>';
  }

    return { detailHTML: detailHTML };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.detail = { init: init };
})();
