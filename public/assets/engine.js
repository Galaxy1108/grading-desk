/* ============================================================
   批阅台 · 引擎
   - 报告 / 批注渲染
   - 班级统计与教研摘要
   - Markdown / 独立 HTML 导出
   - 上传文本的离线演示评分
   ============================================================ */
window.Engine = (function () {
  "use strict";

  var RUBRIC = window.DESK.rubric;
  var BANDS = window.DESK.bands;
  var MAX = {}, TOTAL = 0;
  RUBRIC.forEach(function (r) { MAX[r.key] = r.max; TOTAL += r.max; });

  /* ---------- 基础 ---------- */
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function totalOf(scores) {
    return RUBRIC.reduce(function (sum, r) { return sum + (Number(scores[r.key]) || 0); }, 0);
  }

  function bandOf(total) {
    if (total >= 17) return BANDS[0];
    if (total >= 13) return BANDS[1];
    if (total >= 9) return BANDS[2];
    if (total >= 5) return BANDS[3];
    if (total >= 1) return BANDS[4];
    return { id: 0, name: "未达档", range: "0" };
  }

  function difficultyMeta() {
    var d = window.DESK.assignment && window.DESK.assignment.difficulty;
    if (!d || !d.level) return "";
    return '<span title="难度指数 ' + d.elo + '（基准 1000）· 样本 ' + d.n + ' 人">题目难度 ' +
      esc(d.level) + " · " + d.n + " 人</span>";
  }

  /* 作业可以面向多个班（班级留空）：报告里统一写「混合班级」，不显示空括号。 */
  function classLabel(a) {
    var cls = String(((a || window.DESK.assignment) || {}).cls || "").trim();
    var mixed = !cls || cls === "混合" || cls === "混合班级" || cls === "混合班级（不指定）";
    return mixed ? "混合班级" : cls;
  }

  function countWords(text) {
    var m = String(text).replace(/[“”‘’]/g, " ").match(/[A-Za-z][A-Za-z'’\-]*/g);
    return m ? m.length : 0;
  }

  function essayText(sub) {
    return sub.essay.paras.map(function (segs) {
      return segs.map(function (s) { return typeof s === "string" ? s : s.t; }).join("");
    }).join("\n\n");
  }

  function annotationsOf(sub) {
    var out = [], n = 0;
    sub.essay.paras.forEach(function (segs, pi) {
      segs.forEach(function (s) {
        if (typeof s === "string") return;
        n++;
        out.push({
          n: n, k: s.k, ty: s.ty, note: s.note, fix: s.fix || "",
          text: s.t, para: pi, seg: s
        });
      });
    });
    return out;
  }

  /* ---------- 人工调分（AI 分 → 教师人工分） ---------- */
  /**
   * 人工调整记录挂在提交对象上（sub.adjust），旧数据没有这个字段，等同于「未调整」：
   *   sub.adjust = { at: ISO 时间, dims: { 维度键: { ai: 原 AI 分, manual: 人工分 } } }
   * 只有 ai !== manual 的维度才算一次调整；改回 AI 分时调用方会删掉该维度。
   * 这里只做读取与展示，绝不参与总分、档位、等级分（Elo）的计算。
   */
  function signed(n) {
    n = Math.round((Number(n) || 0) * 10) / 10;
    if (!n) return "0";
    return (n > 0 ? "+" : "") + (n % 1 === 0 ? String(n) : n.toFixed(1));
  }
  function adjustAtText(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (!d || isNaN(d.getTime())) return "";
    try { return d.toLocaleString("zh-CN", { hour12: false }); }
    catch (e) { return String(iso).slice(0, 16).replace("T", " "); }
  }
  function adjustInfo(sub) {
    var adj = sub && sub.adjust;
    if (!adj || typeof adj !== "object" || !adj.dims || typeof adj.dims !== "object") return null;
    var dims = [];
    RUBRIC.forEach(function (r) {
      var d = adj.dims[r.key];
      if (!d || typeof d !== "object") return;
      var ai = Number(d.ai), manual = Number(d.manual);
      if (!isFinite(ai) || !isFinite(manual) || ai === manual) return;
      dims.push({ key: r.key, label: r.short, full: r.label, ai: ai, manual: manual, delta: manual - ai });
    });
    if (!dims.length) return null;
    var delta = dims.reduce(function (sum, d) { return sum + d.delta; }, 0);
    return {
      at: typeof adj.at === "string" ? adj.at : "",
      atText: adjustAtText(adj.at),
      dims: dims,
      delta: delta,
      text: dims.map(function (d) { return d.label + " " + d.ai + "→" + d.manual; }).join("、") +
        (delta ? "（总分 " + signed(delta) + "）" : "")
    };
  }
  /**
   * 作业级「AI 与人工偏差」：只有存在调整记录时才返回统计，否则返回 null（旧数据不显示）。
   * 均值偏差 = 每份有调整的作文（人工总分 − AI 总分）的平均；各维度偏差同理按维度平均。
   */
  function adjustStats(subs) {
    var list = (subs || []).filter(function (s) { return s && s.status === "done"; });
    var recs = [];
    list.forEach(function (s) { var info = adjustInfo(s); if (info) recs.push(info); });
    if (!recs.length) return null;
    var dims = RUBRIC.map(function (r) {
      var deltas = [];
      recs.forEach(function (info) {
        var d = info.dims.filter(function (x) { return x.key === r.key; })[0];
        if (d) deltas.push(d.delta);
      });
      var sum = deltas.reduce(function (a, b) { return a + b; }, 0);
      return { key: r.key, label: r.short, full: r.label, n: deltas.length, mean: deltas.length ? sum / deltas.length : 0 };
    }).filter(function (d) { return d.n > 0; });
    var totalDelta = recs.reduce(function (sum, info) { return sum + info.delta; }, 0);
    return { total: list.length, n: recs.length, meanDelta: totalDelta / recs.length, dims: dims };
  }
  function adjustBiasHTML(subs) {
    var st = adjustStats(subs);
    if (!st) return "";
    var meanCls = st.meanDelta > 0 ? "is-up" : st.meanDelta < 0 ? "is-down" : "";
    var dims = st.dims.map(function (d) {
      var cls = d.mean > 0 ? "is-up" : d.mean < 0 ? "is-down" : "";
      return '<div class="adj-bias-row"><span>' + esc(d.full) + '</span><b class="' + cls + '">' + signed(d.mean) +
        '</b><span class="n">' + d.n + " 份</span></div>";
    }).join("");
    return '<div class="adj-bias-mean"><span>总分均值偏差</span><b class="' + meanCls + '">' + signed(st.meanDelta) +
      '</b><span class="n">' + st.n + " / " + st.total + ' 份有调整</span></div>' +
      (dims ? '<div class="adj-bias-dims">' + dims + "</div>" : "") +
      '<p class="adj-bias-note">偏差 = 人工分 − AI 分，只统计有调整记录的已批改作文；仅用于回看教师判断，不改变等级分（Elo）。</p>';
  }

  function renderEssay(sub, opts) {
    opts = opts || {};
    var out = [], n = 0;
    sub.essay.paras.forEach(function (segs) {
      var para = [];
      segs.forEach(function (s) {
        if (typeof s === "string") { para.push(esc(s)); return; }
        n++;
        var cls = "mk m-" + esc(s.k);
        var supCls = "an" + (s.k === "del" ? " an--del" : s.k === "q" ? " an--q" : "");
        para.push('<span class="' + cls + '" data-an="' + n + '" role="button" tabindex="0" aria-label="批注 ' + n + '">' + esc(s.t) + '</span><sup class="' + supCls + '">' + n + "</sup>");
      });
      out.push('<p class="para">' + para.join("") + "</p>");
    });
    return out.join("\n");
  }

  function noteList(sub) {
    return annotationsOf(sub).map(function (a) {
      return '<div class="note note--' + esc(a.k) + '" data-an="' + a.n + '">' +
        '<span class="note-no">' + a.n + "</span>" +
        '<div class="note-main"><div class="note-type">' + esc(a.ty) + "</div>" +
        "<p>" + esc(a.note) + "</p>" +
        (a.fix ? '<p class="note-fix">' + esc(a.fix) + "</p>" : "") +
        '<div class="note-actions"><button class="linkbtn" data-act="edit-note" data-n="' + a.n + '">编辑</button>' +
        '<button class="linkbtn linkbtn--danger" data-act="delete-note" data-n="' + a.n + '">删除</button></div>' +
        "</div></div>";
    }).join("");
  }

  /* ---------- 报告 ---------- */
  function taskTable(sub) {
    var rows = sub.task.map(function (t, i) {
      var label = window.DESK.assignment.points[i] ? window.DESK.assignment.points[i].t : "要点 " + (i + 1);
      var state = t.state === "done" ? "完成" : t.state === "partial" ? "部分完成" : "缺失";
      return "<tr><td>" + esc(label) + "</td><td>" + state + "</td><td>" + esc(t.evidence) + "</td></tr>";
    }).join("");
    return '<div class="table-wrap"><table class="tbl task-tbl"><thead><tr><th>题目要求</th><th>是否完成</th><th>原文证据</th></tr></thead><tbody>' + rows + "</tbody></table></div>";
  }

  function scoreTable(sub) {
    var rows = RUBRIC.map(function (r) {
      return "<tr><td>" + r.label + "</td><td class=\"num\">" + r.max + "</td><td class=\"num\"><b>" + (sub.scores[r.key] || 0) + "</b></td><td>" + esc(sub.evidence[r.key] || "") + "</td></tr>";
    }).join("");
    return '<table class="tbl"><thead><tr><th>维度</th><th class="num">满分</th><th class="num">得分</th><th>证据与给分说明</th></tr></thead><tbody>' + rows + "</tbody></table>";
  }

  /* 维度兜底结论：模型没给 evidence 时按得分回退一句中性结论，避免 PDF 表格出现空单元格。 */
  var DIM_FALLBACK = {
    content: function (g, m) { return g >= m ? "内容全覆盖" : g >= m - 1 ? "内容基本覆盖，细节略单薄" : "内容有缺项"; },
    logic: function (g, m) { return g >= m ? "结构有层次、推进自然" : "结构清楚，衔接偏平"; },
    grammar: function (g, m) { return g >= m ? "语法准确且有句式变化" : g >= m - 1 ? "语法基本准确，句式仍以简单句为主" : "语法错误较明显"; },
    vocab: function (g, m) { return g >= m ? "词汇有贴切搭配" : "词汇朴素但准确"; },
    punct: function (g, m) { return g >= Math.ceil(m / 2) ? "标点清晰规范" : "标点有多处需订正"; }
  };

  function bandReason(sub) {
    var s = sub.scores;
    return DIM_FALLBACK.content(s.content, MAX.content) + "；" +
      DIM_FALLBACK.logic(s.logic, MAX.logic) + "；" +
      DIM_FALLBACK.grammar(s.grammar, MAX.grammar) + "；" +
      DIM_FALLBACK.vocab(s.vocab, MAX.vocab) + "。";
  }

  function reportQuote(sub) {
    var notes = annotationsOf(sub);
    var num = 0;
    var quote = sub.essay.paras.map(function (segs) {
      var parts = [];
      segs.forEach(function (s) {
        if (typeof s === "string") { parts.push(esc(s)); return; }
        num++;
        var cls = "an" + (s.k === "del" ? " an--del" : s.k === "q" ? " an--q" : "");
        parts.push('<span class="mk m-' + esc(s.k) + '">' + esc(s.t) + '</span><sup class="' + cls + '">' + num + "</sup>");
      });
      return "<p>" + parts.join("") + "</p>";
    }).join("");
    var list = notes.map(function (a) {
      return "<li><span class=\"no\">" + a.n + "</span><span><b>" + esc(a.ty) + "</b> · " + esc(a.note) +
        (a.fix ? " → " + esc(a.fix) : "") + "</span></li>";
    }).join("");
    return '<div class="rquote">' + quote + "</div>" + (list ? '<ul class="rnotes">' + list + "</ul>" : "");
  }

  function issueTable(sub) {
    if (!sub.issues || !sub.issues.length) return '<p class="muted">本次未检出需要单列的问题。</p>';
    var rows = sub.issues.slice(0, 8).map(function (it, i) {
      return "<tr><td class=\"num\">" + (i + 1) + "</td><td>" + esc(it.orig) + "</td><td>" + esc(it.ty) + "</td><td>" + esc(it.fix) + "</td><td>" + esc(it.why) + "</td></tr>";
    }).join("");
    return '<div class="table-wrap"><table class="tbl issue-tbl"><colgroup><col style="width:30px"><col style="width:27%"><col style="width:112px"><col style="width:27%"><col></colgroup><thead><tr><th class="num">#</th><th>原文（可截取）</th><th>类型</th><th>改为</th><th>原因</th></tr></thead><tbody>' + rows + "</tbody></table></div>";
  }

  function practiceHTML(sub) {
    var items = (sub.issues || []).slice(0, 4);
    var A = items.map(function (it, i) {
      return '<div class="pq" data-n="' + (i + 1) + '"><div class="pq-body">' + esc(it.orig) + "　<span class=\"muted tiny\">（" + esc(it.ty) + "）</span></div></div>";
    }).join("");
    var B = (sub.merge || []).map(function (m, i) {
      return '<div class="pq" data-n="' + (i + 1) + '"><div class="pq-body">' + esc(m.prompt) + "</div></div>";
    }).join("");
    var C = (sub.chunks || []).slice(0, 4).map(function (c, i) {
      var ex = c.ex || "";
      var shown = ex;
      if (c.en && ex.toLowerCase().indexOf(c.en.toLowerCase()) >= 0) {
        var re = new RegExp(c.en.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        shown = ex.replace(re, "______");
      } else {
        shown = "______";
      }
      return '<div class="pq" data-n="' + (i + 1) + '"><div class="pq-body">' + esc(shown) + "　<span class=\"muted tiny\">（" + esc(c.zh) + "）</span></div></div>";
    }).join("");
    var ansA = items.map(function (it, i) { return "<li><span>" + (i + 1) + ".</span><span><b>" + esc(it.fix) + "</b></span></li>"; }).join("");
    var ansB = (sub.merge || []).map(function (m, i) { return "<li><span>" + (i + 1) + ".</span><span><b>" + esc(m.answer) + "</b></span></li>"; }).join("");
    var ansC = (sub.chunks || []).slice(0, 4).map(function (c, i) { return "<li><span>" + (i + 1) + ".</span><span><b>" + esc(c.en) + "</b> · " + esc(c.zh) + "</span></li>"; }).join("");

    return '<div class="practice">' +
      (A ? '<div class="rsub"><h5>A. 单句改错（每题标考点）</h5>' + A + "</div>" : "") +
      (B ? '<div class="rsub"><h5>B. 句子合并或升格</h5>' + B + "</div>" : "") +
      (C ? '<div class="rsub"><h5>C. 词块填空</h5>' + C + "</div>" : "") +
      '<div class="answers"><h5>参考答案</h5><ol>' + ansA + ansB + ansC + "</ol></div>" +
      "</div>";
  }

  function reportHTML(sub, opts) {
    opts = opts || {};
    var total = totalOf(sub.scores);
    var band = bandOf(total);
    var words = countWords(essayText(sub));
    var date = (sub.submitted || "").slice(0, 10);
    var adj = adjustInfo(sub);

    var h = '<article class="report" id="report">' +
      '<div class="rhead">' +
      '<div class="rk"><span>作文批改报告 · 中考英语</span><span class="rs">' + total + " / " + TOTAL + "</span></div>" +
      "<h3>" + esc(sub.essay.title || window.DESK.assignment.title) + "</h3>" +
      '<div class="rm"><span>' + esc(sub.name) + "</span><span>" + esc(sub.no) + "</span><span>" + esc(classLabel()) + "</span><span>" + words + " 词</span><span>" + esc(date) + "</span>" + difficultyMeta() + "</div>" +
      "</div>";

    h += '<section class="rsec"><h4><span class="n">01</span>综合评价</h4>' +
      "<p>" + esc(sub.summary) + "</p>" +
      (sub.handwriting ? '<p class="rhand"><b>字迹与卷面</b>' + esc(sub.handwriting) + "</p>" : "") +
      (sub.lever ? '<p class="lever"><b>提分杠杆</b>' + esc(sub.lever) + "</p>" : "") +
      "</section>";

    h += '<section class="rsec"><h4><span class="n">02</span>五维评分' +
      (adj ? '<span class="rflag">已人工调整</span>' : "") + "</h4>" +
      '<h5 class="rsub-h">任务完成核对</h5>' + taskTable(sub) + scoreTable(sub) +
      '<div class="rband"><b>' + total + " / " + TOTAL + "</b><span class=\"band band--" + band.id + "\">" + band.name + "</span>" +
      '<span class="rr">' + esc(band.range) + " 分</span></div>" +
      '<p class="rnote">定档依据：' + esc(bandReason(sub)) + "</p>" +
      (adj ? '<p class="radj"><b>已人工调整</b> ' + esc(adj.text) +
        (adj.atText ? " · " + esc(adj.atText) : "") + " · 以教师人工分为准。</p>" : "") +
      "</section>";

    h += '<section class="rsec"><h4><span class="n">03</span>原文批注</h4>' +
      '<p class="tiny muted" style="margin-bottom:8px">加粗＝亮点；删除线＝需要修改；编号对应文末批注说明。</p>' +
      reportQuote(sub) +
      '<h5 class="rsub-h">重点问题清单</h5>' + issueTable(sub) + "</section>";

    h += '<section class="rsec"><h4><span class="n">04</span>下一步改法</h4>' +
      '<div class="rgrid2"><div><h5 class="rsub-h">先保分（今天就能改）</h5><ul class="rlist">' +
      (sub.fixes.now || []).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>" +
      '<div><h5 class="rsub-h">再提分（结构和表达）</h5><ul class="rlist">' +
      (sub.fixes.then || []).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div></div>" +
      (sub.rewrite ? '<h5 class="rsub-h">参考改写</h5><div class="rewrite">' + esc(sub.rewrite) + "</div>" : '<p class="rnote">参考改写需接入模型后生成。</p>') +
      "</section>";

    h += '<section class="rsec"><h4><span class="n">05</span>值得积累</h4>' +
      '<h5 class="rsub-h">原文亮点</h5><ul class="rlist">' +
      (sub.strengths || []).map(function (s) {
        return "<li><span><b>" + esc(s.en) + "</b> · " + esc(s.why) + " <span class=\"muted tiny\">可用于：" + esc(s.use) + "</span></span></li>";
      }).join("") + "</ul>" +
      '<h5 class="rsub-h">替换升级</h5><ul class="rlist">' +
      (sub.upgrades || []).map(function (u) {
        return "<li><span><s class=\"muted\">" + esc(u.from) + "</s> → <b>" + esc(u.to) + "</b>　<span class=\"muted tiny\">" + esc(u.zh) + "</span></span></li>";
      }).join("") + "</ul>" +
      '<h5 class="rsub-h">话题词块</h5><div class="rgrid2">' +
      (sub.chunks || []).map(function (c) {
        return '<div class="rcard"><span class="en">' + esc(c.en) + '</span><span class="zh">' + esc(c.zh) + '</span><span class="ex">' + esc(c.ex) + "</span></div>";
      }).join("") + "</div></section>";

    h += '<section class="rsec"><h4><span class="n">06</span>针对性练习</h4>' + practiceHTML(sub) + "</section>";
    var usageText = "";
    if (sub.usage) {
      usageText = "本次 " + (sub.usage.input || 0) + " in / " + (sub.usage.output || 0) + " out · 估算 $" + Number(sub.usage.cost || 0).toFixed(4) + " · ";
    }
    h += '<div class="rfoot"><span>批阅台 · Grading Desk</span><span>' + usageText + "本评分为教学参考，不代表官方阅卷结果。</span></div>";
    h += "</article>";
    return h;
  }

  /* ---------- 统计 ---------- */
  function stats(subs) {
    var list = subs.filter(function (s) { return s.status === "done" && s.scores; });
    var totals = list.map(function (s) { return totalOf(s.scores); });
    var sum = totals.reduce(function (a, b) { return a + b; }, 0);
    var dist = {};
    BANDS.forEach(function (b) { dist[b.id] = 0; });
    totals.forEach(function (t) {
      if (t >= 1) dist[bandOf(t).id]++;
    });
    var dims = RUBRIC.map(function (r) {
      var avg = list.length ? list.reduce(function (a, s) { return a + (s.scores[r.key] || 0); }, 0) / list.length : 0;
      return { key: r.key, label: r.short, full: r.label, max: r.max, avg: avg };
    });
    var issues = [];
    list.forEach(function (s) {
      (s.issues || []).forEach(function (it) {
        issues.push({ cat: String(it.ty).split(" · ")[0], ty: it.ty, orig: it.orig, fix: it.fix, why: it.why, name: s.name });
      });
    });
    var cats = {};
    issues.forEach(function (i) { cats[i.cat] = (cats[i.cat] || 0) + 1; });
    var catList = Object.keys(cats).map(function (k) { return { cat: k, n: cats[k] }; })
      .sort(function (a, b) { return b.n - a.n; });

    /* 共性问题：必须跨学生出现，不能把同一个学生的多处错误算成“共性” */
    var byCat = {};
    issues.forEach(function (i) {
      if (!byCat[i.cat]) byCat[i.cat] = { cat: i.cat, students: {}, count: 0, example: i };
      byCat[i.cat].students[i.name] = 1;
      byCat[i.cat].count++;
    });
    var threshold = Math.max(2, Math.ceil(list.length * 0.4));
    var common = Object.keys(byCat).map(function (k) {
      var g = byCat[k];
      return { cat: g.cat, students: Object.keys(g.students).length, count: g.count, example: g.example };
    }).filter(function (g) { return list.length >= 2 && g.students >= threshold; })
      .sort(function (a, b) { return b.students - a.students || b.count - a.count; });

    return {
      count: subs.length,
      done: list.length,
      avg: list.length ? sum / list.length : 0,
      max: totals.length ? Math.max.apply(null, totals) : 0,
      min: totals.length ? Math.min.apply(null, totals) : 0,
      dist: dist,
      dims: dims,
      issues: issues,
      cats: catList,
      common: common,
      commonThreshold: threshold
    };
  }

  function classSummary(subs) {
    var st = stats(subs);
    if (!st.done) {
      return { lead: "还没有已批改的习作。上传或选择一份作业开始批改，摘要会自动生成。", items: [] };
    }
    var best = subs.slice().filter(function (s) { return s.status === "done"; })
      .sort(function (a, b) { return totalOf(b.scores) - totalOf(a.scores); })[0];
    var worst = subs.slice().filter(function (s) { return s.status === "done"; })
      .sort(function (a, b) { return totalOf(a.scores) - totalOf(b.scores); })[0];
    var d5 = st.dist[5], d4 = st.dist[4], d3 = st.dist[3];
    var lead = "本次 " + st.done + " 份习作，平均 " + st.avg.toFixed(1) + " 分，最高 " + st.max + "、最低 " + st.min +
      "；五档 " + d5 + " 份、四档 " + d4 + " 份" + (d3 ? "、三档 " + d3 + " 份" : "") + "。";
    var items = [];
    if (st.common.length) {
      items.push("共性问题：" + st.common.slice(0, 3).map(function (c) { return c.cat + "（" + c.students + " 人）"; }).join("、") + "。");
    } else if (st.done >= 2) {
      items.push("样本 " + st.done + " 份，暂未归纳出跨学生的共性问题；建议先面批，不硬套“共性问题”。");
    }
    if (worst && st.min < 15) {
      items.push("优先面批：" + worst.name + "（" + totalOf(worst.scores) + " 分），先解决 " + (worst.issues[0] ? worst.issues[0].ty : "句子衔接") + "。");
    }
    var his = [];
    subs.forEach(function (s) {
      if (s.status !== "done") return;
      (s.essay.paras || []).forEach(function (segs) {
        segs.forEach(function (g) {
          if (typeof g !== "string" && g.k === "hi" && g.t.length > 18) his.push({ name: s.name, t: g.t });
        });
      });
    });
    if (his.length) {
      var quote = his.sort(function (a, b) { return b.t.length - a.t.length; })[0];
      items.push("可当范文的句子：" + quote.name + " 的 “" + quote.t + "”。");
    }
    var topTy = [];
    st.issues.forEach(function (i) {
      var sub = String(i.ty).split(" · ")[1];
      if (sub && topTy.indexOf(sub) < 0) topTy.push(sub);
    });
    if (topTy.length) {
      items.push("讲评建议：先用 5 分钟集中改“" + topTy.slice(0, 2).join(" / ") + "”，再练一次“把三个短句合成一句”。");
    }
    var bias = adjustStats(subs);
    if (bias) {
      items.push("AI 与人工偏差：" + bias.n + " 份有调整（共 " + bias.total + " 份已批），总分均值 " + signed(bias.meanDelta) +
        (bias.dims.length ? "；" + bias.dims.map(function (d) { return d.label + " " + signed(d.mean) + "（" + d.n + " 份）"; }).join("、") : "") +
        "。偏差只用于回看人工判断，不改变等级分（Elo）。");
    }
    return { lead: lead, items: items };
  }

  /* ---------- Markdown ---------- */
  function mdEssay(sub) {
    return sub.essay.paras.map(function (segs) {
      return "> " + segs.map(function (s) {
        if (typeof s === "string") return s;
        if (s.k === "hi") return "**" + s.t + "**";
        if (s.k === "q") return s.t + "〔可升级 → " + s.fix + "〕";
        return "~~" + s.t + "~~ → " + s.fix + "〔" + s.ty + "〕";
      }).join("");
    }).join("\n>\n");
  }

  function mdStudent(sub) {
    var total = totalOf(sub.scores), band = bandOf(total);
    var words = countWords(essayText(sub));
    var adj = adjustInfo(sub);
    var out = [];
    out.push("## " + sub.name + "（" + sub.no + "）· " + total + "/" + TOTAL + "（" + band.name + "）");
    var diff = window.DESK.assignment && window.DESK.assignment.difficulty;
    if (diff) out.push("", "**题目难度**：" + diff.level + "（样本 " + diff.n + " 人）");
    out.push("");
    out.push("### 综合评价");
    out.push("");
    out.push(sub.summary);
    if (sub.handwriting) out.push("", "**字迹与卷面**：" + sub.handwriting);
    if (sub.lever) out.push("", "**提分杠杆**：" + sub.lever);
    out.push("", "### 五维评分", "");
    out.push("| 维度 | 满分 | 得分 | 依据 |", "|---|---:|---:|---|");
    RUBRIC.forEach(function (r) {
      out.push("| " + r.label + " | " + r.max + " | " + (sub.scores[r.key] || 0) + " | " + (sub.evidence[r.key] || "") + " |");
    });
    out.push("", "**总分：" + total + " / " + TOTAL + "（" + band.name + "，" + band.range + " 分）**", "");
    if (adj) out.push("**已人工调整**：" + adj.text + (adj.atText ? " · " + adj.atText : "") + "（以教师人工分为准）", "");
    out.push("定档依据：" + bandReason(sub));
    out.push("", "### 原文批注", "");
    out.push("批注说明：**加粗**＝亮点；~~删除线~~＝需要修改；`→` 后为建议。", "");
    out.push(mdEssay(sub));
    out.push("", "### 重点问题清单", "");
    out.push("| # | 原文 | 类型 | 改为 | 原因 |", "|---:|---|---|---|---|");
    (sub.issues || []).forEach(function (it, i) {
      out.push("| " + (i + 1) + " | " + it.orig + " | " + it.ty + " | " + it.fix + " | " + it.why + " |");
    });
    out.push("", "### 下一步改法", "");
    out.push("**先保分**");
    (sub.fixes.now || []).forEach(function (x) { out.push("- " + x); });
    out.push("", "**再提分**");
    (sub.fixes.then || []).forEach(function (x) { out.push("- " + x); });
    if (sub.rewrite) out.push("", "**参考改写**", "", sub.rewrite);
    out.push("", "### 值得积累", "");
    out.push("**原文亮点**");
    (sub.strengths || []).forEach(function (s) { out.push("- **" + s.en + "**：" + s.why); });
    out.push("", "**替换升级**");
    (sub.upgrades || []).forEach(function (u) { out.push("- " + u.from + " → **" + u.to + "**（" + u.zh + "）"); });
    out.push("", "**话题词块**");
    (sub.chunks || []).forEach(function (c) { out.push("- " + c.en + "（" + c.zh + "） · " + c.ex); });
    out.push("", "### 针对性练习", "");
    out.push("**A. 单句改错**");
    (sub.issues || []).slice(0, 4).forEach(function (it, i) { out.push((i + 1) + ". " + it.orig + "（" + it.ty + "）"); });
    out.push("", "**B. 句子合并或升格**");
    (sub.merge || []).forEach(function (m, i) { out.push((i + 1) + ". " + m.prompt); });
    out.push("", "**C. 词块填空**");
    (sub.chunks || []).slice(0, 4).forEach(function (c, i) { out.push((i + 1) + ". " + c.ex.replace(c.en, "______") + "（" + c.zh + "）"); });
    out.push("", "**参考答案**", "");
    out.push("A. " + (sub.issues || []).slice(0, 4).map(function (it) { return it.fix; }).join(" ／ "));
    out.push("", "B. " + (sub.merge || []).map(function (m) { return m.answer; }).join(" ／ "));
    out.push("", "C. " + (sub.chunks || []).slice(0, 4).map(function (c) { return c.en; }).join(" ／ "));
    out.push("", "> 本评分为教学参考，不代表官方阅卷结果。", "");
    return out.join("\n");
  }

  function mdAll(subs) {
    var st = stats(subs);
    var cs = classSummary(subs);
    var out = [];
    out.push("# " + window.DESK.assignment.title + " · 全班作文批改报告");
    out.push("");
    out.push("> " + [classLabel(), window.DESK.assignment.term].filter(Boolean).join(" · ") + " · " + st.done + " 份 · 平均 " + st.avg.toFixed(1) + " 分");
    var diff = window.DESK.assignment && window.DESK.assignment.difficulty;
    if (diff) out.push("> 题目难度：" + diff.level + "（样本 " + diff.n + " 人）");
    out.push("");
    out.push("## 教研摘要");
    out.push("");
    out.push(cs.lead);
    cs.items.forEach(function (x) { out.push("- " + x); });
    out.push("");
    subs.filter(function (s) { return s.status === "done"; }).forEach(function (s) {
      out.push(mdStudent(s));
      out.push("\n---\n");
    });
    out.push("本评分为教学参考，不代表官方阅卷结果。");
    return out.join("\n");
  }

  /* ---------- 独立 HTML ---------- */
  var DOC_CSS = [
    "*{box-sizing:border-box}",
    "body{margin:0;background:#f5f5f2;color:#16181d;font:14px/1.7 'Inter','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;-webkit-font-smoothing:antialiased}",
    ".wrap{max-width:820px;margin:0 auto;padding:32px 24px 60px}",
    ".doc{background:#fff;border:1px solid #e6e6e1;border-radius:8px;padding:38px 46px 44px}",
    ".cover{border-bottom:1px solid #e6e6e1;padding-bottom:22px;margin-bottom:26px}",
    ".cover .k{font-size:10px;letter-spacing:.16em;color:#8b8f98;text-transform:uppercase}",
    ".cover h1{font-size:28px;letter-spacing:-.02em;margin:10px 0 8px;font-weight:650}",
    ".cover .m{font-size:11.5px;color:#8b8f98;display:flex;gap:14px;flex-wrap:wrap}",
    ".cover .stats{display:flex;gap:28px;margin-top:16px}",
    ".cover .stats div{font-size:11px;color:#8b8f98}",
    ".cover .stats b{display:block;font-size:20px;color:#16181d;font-weight:600;letter-spacing:-.02em}",
    ".stu{margin-top:34px;padding-top:24px;border-top:1px solid #e6e6e1;page-break-inside:avoid}",
    ".stu:first-of-type{margin-top:0;padding-top:0;border-top:0}",
    ".stu h2{font-size:19px;margin:0 0 4px;letter-spacing:-.01em}",
    ".stu .sm{font-size:11px;color:#8b8f98;margin-bottom:16px}",
    ".stu h3{font-size:10.5px;letter-spacing:.12em;color:#8b8f98;text-transform:uppercase;margin:22px 0 8px;font-weight:500}",
    "p{margin:0 0 8px}",
    ".lever{padding:9px 12px;border-left:2px solid #1e4fd6;background:#eef2fe;font-size:12.5px;border-radius:0 4px 4px 0}",
    ".quote{margin:10px 0;padding:14px 18px;border-left:2px solid #d8d8d2;background:#fafaf7;border-radius:0 6px 6px 0}",
    ".quote p{margin:0 0 9px;font-size:13px;line-height:1.95}",
    ".quote p:last-child{margin:0}",
    ".quote .hi{font-weight:600;background:linear-gradient(transparent 58%,#eef2fe 58%)}",
    ".quote .del{text-decoration:line-through;text-decoration-color:#bf3a2b;background:#fdf0ee}",
    ".quote .q{border-bottom:1px dashed #8f6410}",
    "table{width:100%;border-collapse:collapse;font-size:12px;margin:4px 0 8px}",
    "th{text-align:left;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#8b8f98;font-weight:500;padding:0 8px 7px;border-bottom:1px solid #e6e6e1}",
    "td{padding:8px;border-bottom:1px solid #efefe9;vertical-align:top;line-height:1.6;color:#4b4f57}",
    "tr:last-child td{border-bottom:0}",
    ".num{text-align:right;font-variant-numeric:tabular-nums;color:#16181d}",
    ".band{display:inline-block;font-size:10.5px;padding:2px 7px;border-radius:20px;background:#eaf5f0;color:#17795b}",
    ".total{font-size:15px;font-weight:600;margin:10px 0 2px}",
    ".muted{color:#8b8f98}",
    ".foot{margin-top:30px;padding-top:14px;border-top:1px solid #e6e6e1;font-size:10.5px;color:#8b8f98;display:flex;justify-content:space-between;gap:12px}",
    "@media print{body{background:#fff}.wrap{max-width:none;padding:0}.doc{border:0;border-radius:0;padding:0}.stu{page-break-inside:avoid}@page{margin:18mm 16mm}}"
  ].join("\n");


  var REPORT_DOC_CSS = [
    ".rep{margin-top:34px;padding-top:8px;border-top:1px solid #e6e6e1;page-break-before:always}",
    ".rep:first-of-type{border-top:0;margin-top:0;padding-top:0;page-break-before:auto}",
    ".rep .report{border:0;border-radius:0;box-shadow:none;padding:0;max-width:none;background:#fff}",
    ".rep .rhead{border-bottom:1px solid #e6e6e1;padding-bottom:16px;margin-bottom:20px}",
    ".rep .rk{display:flex;justify-content:space-between;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#8b8f98}",
    ".rep .rhead h3{font-size:24px;letter-spacing:-.02em;margin:9px 0 6px;font-weight:600}",
    ".rep .rm{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:#8b8f98}",
    ".rep .rsec{margin-bottom:22px}",
    ".rep .rsec>h4{display:flex;gap:9px;align-items:center;font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:#8b8f98;margin:0 0 9px;font-weight:500}",
    ".rep .rsec>h4 .n{font-family:monospace;color:#b4b7bd;font-size:9.5px}",
    ".rep .rsec p{font-size:12.5px;line-height:1.85;color:#4b4f57;margin:0 0 8px}",
    ".rep .rsub-h{font-size:10px;letter-spacing:.09em;text-transform:uppercase;color:#8b8f98;margin:14px 0 6px;font-weight:500}",
    ".rep .rband{display:flex;align-items:baseline;gap:10px;margin-top:10px;padding-top:10px;border-top:1px solid #e6e6e1}",
    ".rep .rband b{font-size:20px;letter-spacing:-.02em}",
    ".rep .rband .rr{margin-left:auto;font-size:10px;color:#8b8f98}",
    ".rep .rnote{font-size:11px;color:#8b8f98;line-height:1.7;margin-top:6px}",
    ".rep .rhand{margin-top:8px;padding:8px 11px;border-left:2px solid #8f6410;background:#fbf3df;border-radius:0 4px 4px 0;font-size:12px;line-height:1.8;color:#4b4f57}",
    ".rep .rhand b{color:#16181d;font-weight:600;margin-right:5px}",
    ".rep .rflag{display:inline-block;margin-left:7px;padding:1px 6px;border-radius:20px;background:#fbf3df;color:#8f6410;font-size:9.5px;letter-spacing:.04em;text-transform:none}",
    ".rep .radj{margin-top:8px;padding:7px 10px;border-left:2px solid #8f6410;background:#fbf3df;border-radius:0 4px 4px 0;font-size:11.5px;line-height:1.75;color:#4b4f57}",
    ".rep .radj b{color:#8f6410;font-weight:600;margin-right:3px}",
    ".adj-bias{margin-top:14px;padding:12px 14px;border:1px solid #e6e6e1;border-radius:6px;background:#fafaf7}",
    ".adj-bias-mean{display:flex;align-items:baseline;gap:8px;font-size:11px;color:#8b8f98}",
    ".adj-bias-mean b{font-size:18px;font-weight:600;color:#16181d;letter-spacing:-.01em}",
    ".adj-bias-mean b.is-up{color:#bf3a2b}",
    ".adj-bias-mean b.is-down{color:#17795b}",
    ".adj-bias-mean .n{margin-left:auto}",
    ".adj-bias-dims{display:grid;gap:4px;margin-top:8px}",
    ".adj-bias-row{display:grid;grid-template-columns:1fr 52px 44px;gap:8px;align-items:baseline;font-size:11px;color:#4b4f57}",
    ".adj-bias-row b{text-align:right;font-variant-numeric:tabular-nums;color:#16181d;font-weight:600}",
    ".adj-bias-row b.is-up{color:#bf3a2b}",
    ".adj-bias-row b.is-down{color:#17795b}",
    ".adj-bias-row .n{text-align:right;color:#8b8f98;font-size:10px}",
    ".adj-bias-note{margin:8px 0 0;font-size:10.5px;line-height:1.7;color:#8b8f98}",
    ".rep .rquote{margin:10px 0 2px;padding:12px 16px;border-left:2px solid #d8d8d2;background:#fafaf7;border-radius:0 6px 6px 0}",
    ".rep .rquote p{font-size:13px;line-height:1.95;color:#16181d;margin:0 0 9px}",
    ".rep .rquote p:last-child{margin:0}",
    ".rep .m-hi{font-weight:600;background:linear-gradient(transparent 58%,#eef2fe 58%)}",
    ".rep .m-del{text-decoration:line-through;text-decoration-color:#bf3a2b;background:#fdf0ee}",
    ".rep .m-q{border-bottom:1px dashed #8f6410}",
    ".rep sup.an{font-family:monospace;font-size:8px;background:#eef2fe;color:#1e4fd6;border:1px solid #1e4fd6;padding:0 2px;border-radius:3px;margin-left:2px;vertical-align:super}",
    ".rep .rnotes{display:grid;gap:5px;margin-top:8px;padding:0}",
    ".rep .rnotes li{display:grid;grid-template-columns:15px 1fr;gap:7px;font-size:11px;line-height:1.65;color:#4b4f57;list-style:none}",
    ".rep .rnotes .no{font-family:monospace;font-size:9px;color:#8b8f98;padding-top:2px}",
    ".rep .rlist{display:grid;gap:6px;margin:0;padding:0}",
    ".rep .rlist li{display:grid;grid-template-columns:16px 1fr;gap:8px;font-size:12px;line-height:1.7;color:#4b4f57;list-style:none}",
    ".rep .rlist li::before{content:'·';color:#b4b7bd;text-align:center}",
    ".rep .rcard{display:grid;gap:2px;padding:8px 10px;border:1px solid #e6e6e1;border-radius:5px;margin-top:6px;background:#fafaf7}",
    ".rep .rcard .en{font-weight:600;font-size:12px}",
    ".rep .rcard .zh{font-size:10.5px;color:#8b8f98}",
    ".rep .rcard .ex{font-size:11px;color:#4b4f57;line-height:1.6}",
    ".rep .rgrid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}",
    ".rep .rewrite{font-size:12.5px;line-height:1.85;color:#16181d;padding:11px 14px;background:#fafaf7;border:1px solid #e6e6e1;border-radius:6px;margin-top:8px;white-space:pre-wrap}",
    ".rep .practice{display:grid;gap:12px}",
    ".rep .pq{display:grid;grid-template-columns:18px 1fr;gap:8px;font-size:12px;line-height:1.75;color:#4b4f57}",
    ".rep .pq::before{content:attr(data-n);color:#b4b7bd;font-family:monospace;font-size:9px;padding-top:3px}",
    ".rep .answers{margin-top:10px;padding:10px 12px;border:1px dashed #d6d6cf;border-radius:6px;background:#fafaf7}",
    ".rep .answers h5{font-size:9.5px;letter-spacing:.1em;color:#8b8f98;margin:0 0 5px;text-transform:uppercase}",
    ".rep .answers ol{margin:0;padding:0;display:grid;gap:4px}",
    ".rep .answers li{display:grid;grid-template-columns:14px 1fr;gap:6px;font-size:11px;line-height:1.65;color:#4b4f57;list-style:none}",
    ".rep .rfoot{margin-top:24px;padding-top:12px;border-top:1px solid #e6e6e1;font-size:10px;color:#8b8f98;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}",
    ".rep .tbl th{white-space:nowrap}",
    ".rep .issue-tbl{table-layout:fixed;width:100%}",
    ".rep .issue-tbl th:nth-child(3),.rep .issue-tbl td:nth-child(3){width:112px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".rep .task-tbl,.rep .score-tbl{table-layout:fixed;width:100%}",
    ".rep .task-tbl th:nth-child(1),.rep .task-tbl td:nth-child(1){width:40%}",
    ".rep .task-tbl th:nth-child(2),.rep .task-tbl td:nth-child(2){width:78px;white-space:nowrap}",
    ".rep .score-tbl th:nth-child(1),.rep .score-tbl td:nth-child(1){width:32%}",
    ".rep .score-tbl th:nth-child(2),.rep .score-tbl td:nth-child(2){width:48px;white-space:nowrap}",
    ".rep .score-tbl th:nth-child(3),.rep .score-tbl td:nth-child(3){width:44px;white-space:nowrap}",
  ].join("\n");

  function standaloneHTML(subs, opts) {
    opts = opts || {};
    var st = stats(subs);
    var cs = classSummary(subs);
    var list = subs.filter(function (s) { return s.status === "done"; });
    var out = [];
    out.push("<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>" +
      esc(window.DESK.assignment.title) + " · 全班作文批改报告</title><style>" + DOC_CSS + REPORT_DOC_CSS + "</style></head><body><div class=\"wrap\"><div class=\"doc\">");
    out.push('<div class="cover"><div class="k">' + esc([classLabel(), window.DESK.assignment.term].filter(Boolean).join(" · ")) + " · 全班作文批改报告</div>");
    out.push("<h1>" + esc(window.DESK.assignment.title) + "</h1>");
    out.push('<div class="m"><span>' + list.length + " 份已批</span><span>平均 " + st.avg.toFixed(1) + " / " + TOTAL + "</span><span>最高 " + st.max + "</span><span>最低 " + st.min + "</span>" + difficultyMeta() + "<span>生成于 " + new Date().toLocaleString("zh-CN") + "</span></div>");
    out.push('<div class="stats"><div><b>' + st.avg.toFixed(1) + "</b>平均分</div><div><b>" + (st.dist[5] || 0) + "</b>五档</div><div><b>" + (st.dist[4] || 0) + "</b>四档</div><div><b>" + (st.dist[3] || 0) + "</b>三档</div></div></div>");
    out.push('<h3 style="font-size:10.5px;letter-spacing:.12em;color:#8b8f98;text-transform:uppercase;margin:0 0 8px;font-weight:500">教研摘要</h3>');
    out.push("<p>" + esc(cs.lead) + "</p><ul>");
    cs.items.forEach(function (x) { out.push("<li>" + esc(x) + "</li>"); });
    out.push("</ul>");
    var bias = adjustBiasHTML(list);
    if (bias) out.push('<div class="adj-bias">' + bias + "</div>");
    list.forEach(function (sub) {
      out.push('<section class="rep">' + reportHTML(sub) + "</section>");
    });
    out.push('<div class="foot"><span>批阅台 · Grading Desk</span><span>本评分为教学参考，不代表官方阅卷结果。</span></div>');
    out.push("</div></div></body></html>");
    return out.join("\n");
  }

  /* 把模型返回的 annotations 落回原文段落，生成可渲染的 segments */
  function segmentsFromAnnotations(paras, anns) {
    return (paras || []).map(function (p, pi) {
      var list = (anns || []).filter(function (a) { return Number(a.para) === pi && a.quote; })
        .map(function (a) {
          var idx = p.indexOf(a.quote);
          if (idx < 0) idx = p.toLowerCase().indexOf(String(a.quote).toLowerCase());
          return idx >= 0 ? { start: idx, end: idx + a.quote.length, a: a } : null;
        }).filter(Boolean).sort(function (x, y) { return x.start - y.start; });
      var segs = [], cur = 0;
      list.forEach(function (m) {
        if (m.start < cur) return;
        if (m.start > cur) segs.push(p.slice(cur, m.start));
        segs.push({
          t: p.slice(m.start, m.end),
          k: m.a.kind === "hi" ? "hi" : m.a.kind === "del" ? "del" : "q",
          ty: m.a.type || "批注",
          note: m.a.note || "",
          fix: m.a.fix || ""
        });
        cur = m.end;
      });
      if (cur < p.length) segs.push(p.slice(cur));
      return segs.length ? segs : [p];
    });
  }


  function setAssignment(a) {
    window.DESK.assignment = a;
  }


  /* 班级 PDF 封面：只保留标题、统计与名单摘要（教研摘要已从 PDF 收紧掉）。 */
  function pdfClassCover(done) {
    var a = window.DESK.assignment;
    var st = stats(done);
    return '<header class="pdf-cover">' +
      '<div class="pdf-kicker">' + esc([classLabel(a), a.term].filter(Boolean).join(" · ")) + " · 全班作文批改报告</div>" +
      "<h1>" + esc(a.title) + "</h1>" +
      '<div class="pdf-meta"><span>' + done.length + " 份已批</span><span>平均 " + st.avg.toFixed(1) + " / " + TOTAL + "</span><span>最高 " + st.max + "</span><span>最低 " + st.min + "</span>" + difficultyMeta() + "<span>" + new Date().toLocaleDateString("zh-CN") + "</span></div>" +
      (done.length ? '<div class="pdf-roster"><b>名单</b>' + done.map(function (s) {
        return "<span>" + esc(s.name) + " " + totalOf(s.scores) + "</span>";
      }).join("") + "</div>" : "") +
      "</header>";
  }

  function pdfCoverHTML(subs) {
    var done = (subs || []).filter(function (s) { return s.status === "done"; });
    return '<div class="pdf-root">' + pdfClassCover(done) + "</div>";
  }

  /* ---------- PDF 精简版：分数与定档 → 01 五维评分 → 02 原文标注（批注 + 升级说明） ---------- */

  /* PDF 表格里的「原文」列允许截取，避免长句把 A4 版心撑开。 */
  function clipText(s, max) {
    s = String(s === undefined || s === null ? "" : s).replace(/\s+/g, " ").trim();
    max = max || 120;
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }

  /* 替换升级条目归类：单词/短语算词汇升级，带从句连接或较长的结构算句式升级。 */
  function upgradeKind(u) {
    var from = String((u && u.from) || "").replace(/\s+/g, " ").trim();
    var plain = from.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "");
    var clause = /[,;:—–]|\b(?:and|but|or|because|although|though|while|when|which|who|whom|whose|that|if|so)\b/i.test(plain);
    var words = plain.split(/\s+/).filter(Boolean);
    return clause || words.length > 3 ? "句式 · 升级" : "词汇 · 升级";
  }

  /* 分数与定档：整份 PDF 的第一块——总分 / 20、档位与档位区间、定档依据。 */
  function pdfScoreHead(sub) {
    var total = totalOf(sub.scores);
    var band = bandOf(total);
    var adj = adjustInfo(sub);
    var essay = sub.essay || {};
    var title = essay.title || window.DESK.assignment.title;
    var date = (sub.submitted || "").slice(0, 10);
    return '<div class="pdf-score pdf-score--first">' +
      '<div class="rband"><span class="pdf-score-k">总分</span><b>' + total + " / " + TOTAL + "</b>" +
      '<span class="band band--' + band.id + '">' + band.name + "</span>" +
      '<span class="rr">' + esc(band.range) + " 分</span></div>" +
      '<p class="rnote">定档依据：' + esc(bandReason(sub)) + "</p>" +
      (adj ? '<p class="radj"><b>已人工调整</b> ' + esc(adj.text) +
        (adj.atText ? " · " + esc(adj.atText) : "") + " · 以教师人工分为准。</p>" : "") +
      "</div>" +
      '<p class="pdf-id"><b>' + esc(title) + '</b><span>' + esc(sub.name) + "</span>" +
      (sub.no ? "<span>" + esc(sub.no) + "</span>" : "") +
      "<span>" + esc(classLabel()) + "</span><span>" + countWords(essayText(sub)) + " 词</span>" +
      (date ? "<span>" + esc(date) + "</span>" : "") + difficultyMeta() + "</p>";
  }

  /* 五维评分表：维度 / 满分 / 得分 / 证据与结论说明；缺失分数按 0 分显示，证据缺失回退结论句。 */
  function pdfDimTable(sub) {
    var scores = sub.scores || {};
    var evidence = sub.evidence || {};
    var rows = RUBRIC.map(function (r) {
      var got = Number(scores[r.key]);
      if (!isFinite(got)) got = 0;
      got = Math.max(0, Math.min(r.max, Math.round(got)));
      var note = String(evidence[r.key] || "").replace(/\s+/g, " ").trim();
      if (!note) note = DIM_FALLBACK[r.key](got, r.max);
      return "<tr><td>" + esc(r.label) + '</td><td class="num">' + r.max +
        '</td><td class="num"><b>' + got + "</b></td><td>" + esc(note) + "</td></tr>";
    }).join("");
    return '<div class="table-wrap"><table class="tbl pdf-dims-tbl">' +
      '<thead><tr><th>维度</th><th class="num">满分</th><th class="num">得分</th><th>证据与结论说明</th></tr></thead>' +
      "<tbody>" + rows + "</tbody></table></div>";
  }

  function normText(s) {
    return String(s === undefined || s === null ? "" : s).replace(/[\s"'“”‘’]+/g, " ").trim().toLowerCase();
  }

  /* 相似度（Dice 系数）：批注说明与问题清单原因常常是同一句话的两种说法，只保留信息更多的那句。 */
  function similarText(a, b) {
    var na = normText(a).replace(/[，。；：、！？,.;:!?“”‘’"'（）()\-—…\s]/g, "");
    var nb = normText(b).replace(/[，。；：、！？,.;:!?“”‘’"'（）()\-—…\s]/g, "");
    if (!na || !nb) return false;
    if (na.indexOf(nb) >= 0 || nb.indexOf(na) >= 0) return true;
    if (na.length < 2 || nb.length < 2) return false;
    var grams = {};
    for (var i = 0; i < na.length - 1; i++) grams[na.slice(i, i + 2)] = (grams[na.slice(i, i + 2)] || 0) + 1;
    var inter = 0;
    for (var j = 0; j < nb.length - 1; j++) {
      var g = nb.slice(j, j + 2);
      if (grams[g]) { inter++; grams[g]--; }
    }
    return (2 * inter) / (na.length - 1 + nb.length - 1) >= 0.55;
  }

  /* 批注与 issues 去重合并：同一处原文只写一条说明，但 issues 的类型 / 改为 / 原因一条都不丢。 */
  function mergeNote(a, issues, used) {
    var at = normText(a.text);
    var af = normText(a.fix);
    for (var i = 0; i < issues.length; i++) {
      if (used[i]) continue;
      var it = issues[i] || {};
      var orig = normText(it.orig);
      if (!orig) continue;
      if (at && at.length >= 2 && (at.indexOf(orig) >= 0 || orig.indexOf(at) >= 0)) {
        used[i] = 1;
        return it;
      }
      if (af && af.length >= 2 && af === normText(it.fix)) {
        used[i] = 1;
        return it;
      }
    }
    return null;
  }

  /* 类型 · 问题 · 改为 · 原因：批注自身字段与合并进来的 issue 字段取并集，去掉完全重复的说明。 */
  function pdfNoteFields(a, issue) {
    /* 列表里的类型标签统一成「词汇 · 拼写」的间隔，与升级条目同一层级。 */
    var ty = String((issue && issue.ty) || a.ty || "批注").trim().replace(/\s*·\s*/g, " · ");
    var fix = String((issue && issue.fix) || a.fix || "").trim();
    var why = [];
    [a.note, issue && issue.why].forEach(function (x) {
      var t = String(x || "").replace(/\s+/g, " ").trim();
      if (!t) return;
      for (var i = 0; i < why.length; i++) {
        if (similarText(why[i], t)) {
          if (t.length > why[i].length) why[i] = t; // 同一句话的两种说法，保留信息更多的那句
          return;
        }
      }
      why.push(t);
    });
    var whyText = why.reduce(function (out, t) {
      if (!out) return t;
      return out + (/[。！？；;]$/.test(out) ? "" : "；") + t;
    }, "");
    return { ty: ty, fix: fix, why: whyText };
  }

  /* 批注列表条目：打印友好的三列栅格（编号 / 类型 / 说明），
     编号徽章直接复用网页的 sup.an 外观（同样的圆角方框、细边框、字号、语义色），
     只把上标位移归零，让它落在首行基线上；说明与「改为」分行，避免参差。 */
  function pdfNoteItem(o) {
    var cls = "an" + (o.kind === "del" ? " an--del" : o.kind === "q" ? " an--q" : "");
    var body;
    if (o.upgrade) {
      body = '<p class="pdf-note-top"><s class="muted">' + esc(o.from || "") + "</s> → <b>" +
        esc(o.fix || "") + "</b></p>" +
        (o.why ? '<p class="pdf-note-why">原因/释义：' + esc(o.why) + "</p>" : "");
    } else {
      body = (o.why ? '<p class="pdf-note-why">' + esc(o.why) + "</p>" : "") +
        (o.fix ? '<p class="pdf-note-fix">改为：<b>' + esc(o.fix) + "</b></p>" : "");
    }
    return '<li class="pdf-note"><sup class="' + cls + " pdf-note-no" +
      (o.plain ? " pdf-note-no--plain" : "") + '">' + o.n + "</sup>" +
      '<span class="pdf-note-ty">' + esc(o.ty) + "</span>" +
      '<div class="pdf-note-main">' + body + "</div></li>";
  }

  /* 原文标注：正文里的标记与编号 100% 复用网页报告（.mk / sup.an），
     字号 / 边框 / 颜色 / 上标位置都由 app.css 的网页规则决定，PDF 不覆盖。
     下方批注列表用打印友好的栅格重排，但编号徽章仍是同一套 sup.an 外观；
     替换升级并入同一列表末尾，编号接着批注往下编。 */
  function pdfAnnotatedEssay(sub) {
    var notes = annotationsOf(sub);
    var issues = sub.issues || [];
    var used = {};
    var num = 0;
    var quote = sub.essay.paras.map(function (segs) {
      var parts = [];
      segs.forEach(function (s) {
        if (typeof s === "string") { parts.push(esc(s)); return; }
        num++;
        var cls = "an" + (s.k === "del" ? " an--del" : s.k === "q" ? " an--q" : "");
        parts.push('<span class="mk m-' + esc(s.k) + '">' + esc(s.t) + '</span><sup class="' + cls + '">' +
          num + "</sup>");
      });
      return "<p>" + parts.join("") + "</p>";
    }).join("");
    var list = notes.map(function (a) {
      var issue = mergeNote(a, issues, used);
      var d = pdfNoteFields(a, issue);
      return pdfNoteItem({ n: a.n, kind: a.k, ty: d.ty, why: d.why, fix: d.fix });
    }).join("");

    /* 替换升级并入批注列表末尾：编号从批注总数接着编（不插队），类型写
       「词汇 · 升级 / 句式 · 升级」，条目沿用网页「值得积累」里升级条目的写法：
       原文删除线 → 改后加粗，下面一行「原因/释义：…」。 */
    var ups = (sub.upgrades || []).filter(function (u) { return u && (u.from || u.to); });
    var start = notes.length;
    list += ups.map(function (u, i) {
      return pdfNoteItem({
        n: start + i + 1, kind: "up", upgrade: true,
        ty: upgradeKind(u), from: u.from, fix: u.to, why: u.zh || "升级表达"
      });
    }).join("");

    /* 兜底：模型给了 issue 但没在原文标号的条目，附在编号说明后面，避免整条信息丢失。 */
    var rest = issues.filter(function (it, i) { return !used[i] && it && (it.orig || it.why || it.fix); });
    var extra = rest.length ? '<h5 class="rsub-h">清单补充（原文未标号）</h5><ul class="rnotes pdf-notes">' +
      rest.map(function (it) {
        var fix = String(it.fix || "").trim();
        var why = String(it.why || "").replace(/\s+/g, " ").trim();
        var ty = String(it.ty || "问题").trim().replace(/\s*·\s*/g, " · ");
        return pdfNoteItem({
          n: "·", plain: true, kind: "up", upgrade: true, ty: ty,
          from: clipText(it.orig, 90), fix: fix, why: why
        });
      }).join("") + "</ul>" : "";

    return '<div class="rquote">' + quote + "</div>" +
      (list ? '<ul class="rnotes pdf-notes">' + list + "</ul>" : "") + extra;
  }

  function pdfReportHTML(sub) {
    var h = '<article class="report pdf-report">' + pdfScoreHead(sub);

    /* 五维评分永远输出五行：分数缺失按 0 分显示（不整块跳过，避免版面只剩四行）。 */
    h += '<section class="rsec pdf-dims"><h4><span class="n">01</span>五维评分</h4>' +
      '<p class="pdf-hint">五维满分合计 ' + TOTAL + ' 分；某一维得分缺失时按 0 分显示。</p>' +
      pdfDimTable(sub) + "</section>";

    if (sub.essay && sub.essay.paras && sub.essay.paras.length) {
      h += '<section class="rsec"><h4><span class="n">02</span>原文标注</h4>' +
        '<p class="tiny muted" style="margin-bottom:8px">加粗＝亮点；删除线＝需要修改；' +
        "编号对应下方批注说明，末尾为升级表达。</p>" +
        pdfAnnotatedEssay(sub) + "</section>";
    }

    /* PDF 不输出页脚信息条（品牌 / token 用量 / 估算花费 / 免责说明整行去掉）。 */
    h += "</article>";
    return h;
  }

  function pdfHTML(kind, subs) {
    var done = (subs || []).filter(function (s) { return s.status === "done"; });
    if (kind === "student") {
      var one = done[0] || (subs || [])[0];
      return '<div class="pdf-root">' + (one ? pdfReportHTML(one) : "") + "</div>";
    }
    var cover = pdfClassCover(done);
    var body = done.map(function (s, i) {
      return (i ? '<div class="pdf-break"></div>' : "") + pdfReportHTML(s);
    }).join("");
    return '<div class="pdf-root">' + cover + body + "</div>";
  }

  return {
    esc: esc,
    setAssignment: setAssignment,
    pdfCoverHTML: pdfCoverHTML,
    pdfHTML: pdfHTML,
    segmentsFromAnnotations: segmentsFromAnnotations,
    totalOf: totalOf,
    bandOf: bandOf,
    bandReason: bandReason,
    countWords: countWords,
    essayText: essayText,
    annotationsOf: annotationsOf,
    renderEssay: renderEssay,
    noteList: noteList,
    reportHTML: reportHTML,
    adjustInfo: adjustInfo,
    adjustStats: adjustStats,
    adjustBiasHTML: adjustBiasHTML,
    stats: stats,
    classSummary: classSummary,
    mdAll: mdAll,
    mdStudent: mdStudent,
    standaloneHTML: standaloneHTML,
  };
})();
