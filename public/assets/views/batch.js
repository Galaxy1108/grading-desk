/* ============================================================
   批阅台 · 弹窗（上传 / OCR 核对 / 批量核对 / 新建与编辑题目 / 设置 / 添加学生）
   由 public/assets/app.js 按职责拆分而来；纯结构重构，逻辑与文案未改。
   挂到 window.DESK_MOD.<name>，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, DESK = ctx.DESK, ICON = ctx.ICON, esc = ctx.esc, $ = ctx.$;
    var openModal = ctx.openModal, currentAssignment = ctx.currentAssignment;
    var classesList = ctx.classesList, classDDItems = ctx.classDDItems, rosterMatch = ctx.rosterMatch;
    var promptFor = ctx.promptFor, formatRequirement = ctx.formatRequirement;
    var ddHTML = ctx.ddHTML, topicDropHTML = ctx.topicDropHTML, NEW_TOPIC = ctx.NEW_TOPIC;
    var findSubGlobal = ctx.findSubGlobal, toast = ctx.toast;
    var api = ctx.api, closeModal = ctx.closeModal, flushSync = ctx.flushSync;
    var applyRenamedAccount = ctx.applyRenamedAccount;
    var batchPlan = ctx.batchPlan, render = ctx.render, createSubmission = ctx.createSubmission;
    var saveCustom = ctx.saveCustom;
    var normalizeClass = ctx.normalizeClass;
    var tipShouldShow = ctx.tipShouldShow, markTipSeen = ctx.markTipSeen;
    var TIP_TEXT = ctx.TIP_TEXT, TIP_TIMEOUT = ctx.TIP_TIMEOUT;

  function uploadModal() {
    S.upFiles = [];
    S.upImages = [];
    /* 每次打开导入弹窗重新开始，「超过 50 张/份」的软提示最多各弹一次。 */
    S.bulkWarned = {};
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
      '<div class="ai-row"><label>班级</label><input class="input" id="rv-class" list="rv-class-list" value="' + esc(normalizeClass(a.cls)) + '" placeholder="未分班"><datalist id="rv-class-list">' + classOptions + "</datalist></div>" +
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

  /* ---------- 批量核对：折叠 / 名单高亮 / 键盘导航 ---------- */
  function batchRowList(scope) {
    var box = scope || $(".batch-review");
    if (!box) return [];
    var nodes = box.querySelectorAll(".batch-row");
    var list = [];
    for (var i = 0; i < nodes.length; i++) list.push(nodes[i]);
    return list;
  }

  function isHidden(el) {
    return !!(el && el.closest && el.closest("[hidden]"));
  }

  function visibleToggle(row) {
    var nodes = row.querySelectorAll("[data-b-toggle]");
    for (var i = 0; i < nodes.length; i++) {
      if (!isHidden(nodes[i])) return nodes[i];
    }
    return null;
  }

  function setRowExpanded(row, expanded) {
    if (!row) return;
    row.classList.toggle("is-collapsed", !expanded);
    row.dataset.expanded = expanded ? "1" : "0";
    var collapsed = $("[data-b-collapsed]", row);
    var body = $("[data-b-expanded]", row);
    if (collapsed) collapsed.hidden = expanded;
    if (body) body.hidden = !expanded;
    var toggles = row.querySelectorAll("[data-b-toggle]");
    for (var i = 0; i < toggles.length; i++) {
      toggles[i].setAttribute("aria-expanded", expanded ? "true" : "false");
    }
  }

  function focusRow(row, fromEl) {
    if (!row || row.isConnected === false) return;
    var target = null;
    if (row.classList.contains("is-collapsed")) {
      target = visibleToggle(row);
    } else {
      var sel = fromEl && fromEl.hasAttribute && fromEl.hasAttribute("data-b-no") ? "[data-b-no]" : "[data-b-name]";
      var cand = $(sel, row);
      if (isHidden(cand)) cand = null;
      if (!cand) {
        cand = $("[data-b-name]", row);
        if (isHidden(cand)) cand = null;
      }
      target = cand || visibleToggle(row);
    }
    if (!target) target = row;
    try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) { } }
    if (row.scrollIntoView) {
      try { row.scrollIntoView({ block: "nearest" }); } catch (e3) { }
    }
  }

  function markRowConfirmed(row, confirmed) {
    if (!row) return;
    row.classList.toggle("is-confirmed", !!confirmed);
    if (confirmed) row.dataset.confirmed = "1"; else delete row.dataset.confirmed;
    var states = row.querySelectorAll("[data-b-state]");
    for (var i = 0; i < states.length; i++) states[i].hidden = !confirmed;
  }

  function confirmBatchRow(row, fromEl) {
    if (!row) return;
    var list = batchRowList();
    var pos = list.indexOf(row);
    var textEl = $("[data-b-text]", row);
    var text = textEl ? String(textEl.value || "").trim() : "";
    if (!text) {
      toast("第 " + (pos + 1) + " 行还没有正文，补上后再确认", "", { type: "warn" });
      if (row.classList.contains("is-collapsed")) setRowExpanded(row, true);
      var details = $(".batch-details", row);
      if (details) details.open = true;
      var el = $("[data-b-text]", row);
      if (el) { try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); } }
      return;
    }
    markRowConfirmed(row, true);
    var next = list[pos + 1];
    if (!next) { toast("已确认第 " + (pos + 1) + " 行 · 已是最后一行", "", { type: "ok" }); return; }
    focusRow(next, fromEl);
  }

  function bindBatchKeyboard() {
    var review = $(".batch-review");
    if (!review) return;
    review.addEventListener("keydown", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var row = t.closest(".batch-row");
      if (!row) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Down" || e.key === "Up") {
        if (t.tagName === "TEXTAREA") return;
        if (t.closest(".dd-menu")) return;
        var list = batchRowList(review);
        var i = list.indexOf(row);
        var step = (e.key === "ArrowDown" || e.key === "Down") ? 1 : -1;
        var next = list[i + step];
        if (!next) return;
        e.preventDefault();
        focusRow(next, t);
        return;
      }
      if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
        if (t.tagName === "TEXTAREA" || t.tagName === "SUMMARY") return;
        if (t.type === "checkbox" || t.type === "radio") return;
        if (t.tagName === "BUTTON" && !t.hasAttribute("data-b-toggle")) return;
        e.preventDefault();
        confirmBatchRow(row, t);
      }
    });
    review.addEventListener("click", function (e) {
      var toggle = e.target.closest("[data-b-toggle]");
      if (!toggle) return;
      var row = toggle.closest(".batch-row");
      if (!row) return;
      var expand = row.classList.contains("is-collapsed");
      setRowExpanded(row, expand);
      var target = expand ? $("[data-b-name]", row) : visibleToggle(row);
      if (target && !isHidden(target)) {
        try { target.focus({ preventScroll: true }); } catch (err) { try { target.focus(); } catch (err2) { } }
      }
    });
    review.addEventListener("input", function (e) {
      var row = e.target && e.target.closest ? e.target.closest(".batch-row") : null;
      if (!row) return;
      if (row.classList.contains("is-confirmed")) markRowConfirmed(row, false);
      var nameEl = e.target.closest("[data-b-name]");
      if (nameEl) {
        var label = $(".batch-summary__name", row);
        if (label) label.textContent = String(nameEl.value || "").trim() || "未命名";
      }
    });
  }

  /* ---------- 批量核对：名单内自动入库，其余人工确认 ---------- */

  function ocrBody(ocr) {
    return String(((ocr && ocr.paras) || []).join("\n\n")).trim();
  }

  /* 一次识别结果 → { im, i, plan }；已自动入库的图片打上 added 标记，不重复处理。 */
  function batchPlans(a) {
    return S.upImages.map(function (im, i) { return { im: im, i: i }; })
      .filter(function (x) { return x.im.status === "done" && !x.im.added; })
      .map(function (x) {
        var ocr = x.im.ocr || {};
        return {
          im: x.im,
          i: x.i,
          plan: batchPlan.planRow(
            { name: ocr.name, no: ocr.no, text: ocrBody(ocr) },
            { roster: S.roster, assignmentClass: normalizeClass(a.cls) }
          )
        };
      });
  }

  /* 自动入库与人工确认共用 createSubmission / addRoster 这条路径。
     自动入库的行按定义已在名单内，不需要再写名单。 */
  function commitBatchRow(row) {
    var p = row.plan;
    var sub = createSubmission(p.name, p.no, p.cls, p.text, false);
    sub.scan = [row.im.grade || row.im.thumb];
    row.im.added = true;
    return sub;
  }

  function batchRowHTML(row, n, classPlaceholder) {
    var p = row.plan;
    var known = p.known;
    var name = p.name;
    var no = p.no;
    var cls = p.cls;
    var body = p.text;
    var chars = body.replace(/\s+/g, "").length;
    /* 名单内的行只会以「正文为空」的形式留在这里，展开让人直接补正文。 */
    var collapsed = !!known && !!body;
    var tag = "";
    if (!known) tag = '<span class="tag tag--warn batch-tag">' + (name ? "名单里没有" : "姓名未识别") + "</span>";
    else if (!body) tag = '<span class="tag tag--warn batch-tag">正文为空</span>';
    var bits = [];
    if (known) {
      bits.push("名单内");
      if (known.class) bits.push(known.class);
      if (no) bits.push("学号 " + no);
    } else if (cls) {
      bits.push(cls);
    }
    bits.push("正文 " + chars + " 字");
    var noteText = known
      ? "名单内 · 正文为空，补上后再确认"
      : (name ? "名单外，确认后可加入" : "留空会保存为未命名，不计入等级分");
    var stateTag = '<span class="batch-state" data-b-state hidden>已确认</span>';
    var rowCls = "batch-row " + (known ? "batch-row--matched" : "batch-row--unmatched") + (collapsed ? " is-collapsed" : "");
    return '<div class="' + rowCls + '" data-idx="' + row.i + '" data-expanded="' + (collapsed ? "0" : "1") +
      '" tabindex="-1" role="group" aria-label="' + esc("第 " + n + " 份 · " + (name || "未识别姓名")) + '">' +
      '<button type="button" class="batch-thumb" data-act="view-image" data-src="' + esc(row.im.url) + '"><img src="' + esc(row.im.thumb || row.im.url) + '" alt=""></button>' +
      '<div class="batch-fields">' +
      '<div class="batch-collapsed" data-b-collapsed' + (collapsed ? "" : " hidden") + ">" +
      '<button type="button" class="batch-summary" data-b-toggle aria-expanded="' + (collapsed ? "false" : "true") + '">' +
      '<span class="batch-summary__name">' + esc(name || "未命名") + '</span><span class="batch-summary__sep">·</span>' +
      tag + '<span class="batch-summary__meta">' + esc(bits.join(" · ")) + "</span>" + stateTag +
      '<span class="batch-summary__fold">展开</span></button></div>' +
      '<div class="batch-expanded" data-b-expanded' + (collapsed ? " hidden" : "") + ">" +
      '<div class="batch-line">' +
      '<input class="input" data-b-name value="' + esc(name) + '" placeholder="姓名（空=未命名）">' +
      '<input class="input" data-b-no value="' + esc(no) + '" placeholder="学号">' +
      ddHTML("b-class-" + row.i, cls, classDDItems(cls, { empty: classPlaceholder })) +
      '<input type="hidden" id="b-cls-' + row.i + '" data-b-class value="' + esc(cls) + '">' +
      '<button type="button" class="batch-fold" data-b-toggle aria-expanded="true" title="收起这一行">收起</button>' +
      "</div>" +
      '<div class="batch-note">' + stateTag + tag +
      '<span class="batch-note__text">' + esc(noteText) + "</span>" +
      (known ? "" : '<label class="check check--inline"><input type="checkbox" data-b-add checked> 加入名单</label>') + "</div>" +
      '<details class="batch-details"><summary><span>正文</span><em>' + chars + ' 字 · 可修改</em></summary>' +
      '<div class="batch-text-wrap"><textarea class="batch-text" data-b-text aria-label="识别正文">' + esc(body) + "</textarea></div></details>" +
      "</div></div></div>";
  }

  async function openBatchReview() {
    var a = currentAssignment();
    var all = batchPlans(a);
    var auto = all.filter(function (r) { return r.plan.auto; });
    var pending = all.filter(function (r) { return !r.plan.auto; });

    /* 需求：名单能对上、正文也有的行直接入库，不再要求逐行确认。 */
    if (auto.length) {
      auto.forEach(commitBatchRow);
      saveCustom();
      render();
      toast("已自动加入 " + auto.length + " 份（名单内）", "", { type: "ok" });
    }
    if (!pending.length) {
      S.upImages = [];
      S.upFiles = [];
      closeModal();
      return;
    }

    var placeholder = normalizeClass(a.cls) ? "选择班级" : "未分班";
    var rowsHtml = pending.map(function (r, n) { return batchRowHTML(r, n + 1, placeholder); }).join("");
    var unmatchedCount = pending.filter(function (r) { return !r.plan.known; }).length;
    var autoNote = auto.length ? " · 另有 " + auto.length + " 份已在名单内，已自动加入" : "";
    var autoHint = auto.length
      ? '<p class="batch-auto-hint tiny muted">名单内、正文完整的 ' + auto.length + " 份已自动加入，下面只列出要确认的。</p>"
      : "";
    openModal(
      '<div class="mhead"><div><h3>核对 ' + pending.length + " 份" + autoNote + "</h3><p>每张图片是一篇作文。姓名、学号、班级、正文都能改；确认后逐份加入，不自动批改。</p></div>" +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody">' + autoHint + '<div class="batch-review">' + rowsHtml + "</div></div>" +
      '<div class="mfoot"><span class="hint">识别完成 ' + all.length + " 份" + (unmatchedCount ? " · " + unmatchedCount + " 份不在名单" : "") +
      ' · ↑↓ 切换行 · 回车确认并下一行 · Esc 关闭</span><span class="spacer"></span><button class="btn btn--ghost" data-close>返回</button>' +
      '<button class="btn btn--primary" data-act="confirm-batch">全部加入</button></div>',
      "modal--wide"
    );
    bindBatchKeyboard();
    setTimeout(function () { focusRow(batchRowList()[0], null); }, 90);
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
      '<div class="ai-row"><label>班级</label>' + ddHTML("sub-class", normalizeClass(sub.cls) || normalizeClass(a.cls), classDDItems(normalizeClass(sub.cls) || normalizeClass(a.cls), { empty: "未分班" })) + '<input type="hidden" id="sub-cls" value="' + esc(normalizeClass(sub.cls) || normalizeClass(a.cls)) + '"></div>' +
      '</div>' +
      '<label class="check" style="margin-top:12px"><input type="checkbox" id="sub-add"' + (known ? "" : " checked") + "> 保存后加入学生名单</label>" +
      "</div>" +
      '<div class="mfoot"><span class="hint">未命名提交不计入等级分</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button><button class="btn btn--primary" data-act="save-sub-meta" data-id="' + esc(sub.id) + '">保存</button></div>',
      "modal--wide"
    );
  }

  function newAssignmentModal() {
    NEW_TOPIC.file = null; NEW_TOPIC.preview = "";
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

  function confirmNewAssignment(parsed, prompt, img, manual) {
    parsed = parsed || {};
    var pts = (parsed.points || []).join("\n");
    openModal(
      '<div class="mhead"><div><h3>' + (manual ? "手动新建题目" : "请确认自动识别结果是否正确") + "</h3><p>" +
      (manual ? "填写题目、要求和要点；班级默认面向所有班，也可以指定一个班。" : "识别结果都可以修改；班级默认面向所有班。评分标准已自动生成初稿，也可以改。") +
      "</p></div>" +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody">' +
      (img ? '<div class="topic-prev"><img src="' + esc(img) + '" alt="题目照片"></div>' : "") +
      '<div class="field"><span>作文题目</span><input class="input" id="na-title" value="' + esc(parsed.title || "") + '" placeholder="The person I admire"></div>' +
      '<div class="field"><span>班级</span>' + ddHTML("na-class", normalizeClass(S.newAssignmentClass), classDDItems(normalizeClass(S.newAssignmentClass), { mixed: true })) + '<input type="hidden" id="na-cls" value="' + esc(normalizeClass(S.newAssignmentClass)) + '"></div>' +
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

  function editAssignmentModal() {
    var a = currentAssignment();
    if (!a) { toast("还没有作业", "", { type: "warn" }); return; }
    openModal(
      '<div class="mhead"><div><h3>编辑题目 · ' + esc(a.title) + '</h3><p>题目、班级、要点、要求和提示词都能改；也可以重新拍题目照片让 AI 覆盖。</p></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody">' +
      topicDropHTML("etopic-pick", "topic-img-edit", "etopic-status", "etopic-prev") +
      '<div class="field"><span>作文题目</span><input class="input" id="ea-title" value="' + esc(a.title) + '"></div>' +
      '<div class="field"><span>班级</span>' + ddHTML("ea-class", normalizeClass(a.cls), classDDItems(normalizeClass(a.cls), { mixed: true })) + '<input type="hidden" id="ea-cls" value="' + esc(normalizeClass(a.cls)) + '"></div>' +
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

  function promptModal() {
    var a = currentAssignment();
    if (!a) { toast("还没有作业，先新建一份", "", { type: "warn" }); return; }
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

  /* ---------- 设置弹窗：分区导航、AI 连接状态与字段校验 ---------- */

  var SET_TABS = [
    { key: "appearance", label: "外观" },
    { key: "account", label: "账号" },
    { key: "ai", label: "AI 模型" },
    { key: "behavior", label: "批改行为" },
    { key: "usage", label: "用量与花费" },
    { key: "diagnostics", label: "诊断" },
    { key: "data", label: "数据" }
  ];

  /* AI 连接状态与最近测试时间由 app.js 统一维护，这里只负责取值与渲染。 */
  function settingsAISummary() {
    if (ctx.aiSettingsState) return ctx.aiSettingsState();
    return {
      state: S.ai.configured ? "untested" : "none",
      label: S.ai.configured ? "已配置 · 未测试" : "未配置",
      meta: S.ai.configured ? (S.ai.model || "") : "还没有可用的模型",
      lastTest: S.ai.configured ? "还没有测试过。" : ""
    };
  }

  function settingsFieldHint(id, text) {
    return '<p class="set-hint" id="' + id + '">' + esc(text) + "</p>";
  }

  /* 设置里的字段名/功能名都做成帮助入口：文字外观不变，点击跳到对应章节。 */
  function setHelp(text, slug, title) {
    return '<a class="set-label-help" href="#/help/' + slug + '" title="' + esc(title) + '">' + esc(text) + "</a>";
  }

  function settingsNavHTML(activeKey, aiState) {
    return '<nav class="set-nav" id="set-nav" aria-label="设置分区">' + SET_TABS.map(function (t) {
      var on = t.key === activeKey;
      return '<button type="button" class="set-nav__btn' + (on ? " on" : "") + '" data-set-nav="' + t.key + '"' +
        (on ? ' aria-current="true"' : "") + ">" + esc(t.label) +
        (t.key === "ai" ? '<i class="set-nav__dot" id="set-nav-ai-dot" data-state="' + esc(aiState) + '" aria-hidden="true"></i>' : "") +
        "</button>";
    }).join("") + "</nav>";
  }

  function settingsBaseError(v) {
    v = String(v || "").trim();
    if (!v) return "必填：先填 OpenAI 兼容地址，例如 https://api.deepseek.com/v1";
    if (!/^https?:\/\//i.test(v)) return "要以 http:// 或 https:// 开头";
    if (/\s/.test(v)) return "不能包含空格或换行";
    var u;
    try { u = new URL(v); } catch (e) { return "格式不正确，检查主机名与端口"; }
    if (!/^https?:$/.test(u.protocol)) return "只支持 http / https";
    if (u.username || u.password) return "不能包含账号密码";
    if (/\/chat\/completions\/?$/.test(v)) return "填到 /v1 为止，不要带 /chat/completions";
    return "";
  }

  function settingsModelError(v) {
    return String(v || "").trim() ? "" : "必填：例如 deepseek-chat 或 gpt-4o-mini";
  }

  function settingsConcError(v) {
    var n = Number(v);
    return (isFinite(n) && n % 1 === 0 && n >= 1) ? "" : "需要 1 及以上的整数";
  }

  /* 思考强度：服务端返回允许的取值，标签在前端固定，避免多语言/顺序漂移。 */
  var REASONING_LABELS = { default: "默认（不指定）", low: "低", medium: "中", high: "高" };
  function reasoningLevels() {
    var levels = S.ai && S.ai.reasoningLevels;
    if (!Array.isArray(levels) || !levels.length) levels = ["default", "low", "medium", "high"];
    return levels.filter(function (v) { return REASONING_LABELS[v]; });
  }
  function reasoningSelect(id, value) {
    return '<select class="input" id="' + id + '">' + reasoningLevels().map(function (v) {
      return '<option value="' + esc(v) + '"' + (v === value ? " selected" : "") + ">" + esc(REASONING_LABELS[v]) + "</option>";
    }).join("") + "</select>";
  }

  /* 只是即时提示，不改保存/测试的数据与接口；失焦和 change 时再校验一次。 */
  function settingsWatchField(input, hint, validate, okText) {
    function paint() {
      if (!input) return;
      var err = validate(input.value);
      input.setAttribute("aria-invalid", err ? "true" : "false");
      if (hint) {
        hint.textContent = err || okText;
        hint.className = "set-hint" + (err ? " is-bad" : "");
      }
    }
    if (input) {
      input.addEventListener("input", paint);
      input.addEventListener("change", paint);
      input.addEventListener("blur", paint);
    }
    return paint;
  }

  function settingsBindAIFields() {
    var vBase = settingsWatchField($("#ai-base"), $("#ai-base-hint"), settingsBaseError,
      "");
    var vModel = settingsWatchField($("#ai-model"), $("#ai-model-hint"), settingsModelError,
      "");
    settingsBindConc();
    // 点预设会由全局委托填值，这里等填完再刷新提示。
    var wrap = $("#ai-presets");
    if (wrap) wrap.addEventListener("click", function () { setTimeout(function () { vBase(); vModel(); paintConcFields(); }, 0); });
  }

  /* 并行识别 / 并行批改的并发提示：按输入值与当前 Base URL / 预设就地判断。
   * 规则（含阈值、文案与错误优先）在 public/assets/limits.js，两个字段共用同一套判定与渲染，
   * 设置页与「保存配置」也共用，避免页面提示和保存校验各说一套。 */
  var paintConcFields = function () { };
  function settingsBindConc() {
    var base = $("#ai-base");
    var LIMITS = window.DESK_LIMITS;
    if (!LIMITS) return;
    function presetId() {
      var on = $("#ai-presets .on");
      return on ? on.getAttribute("data-preset") : "custom";
    }
    var fields = [
      { input: $("#ocr-conc"), hint: $("#ocr-conc-hint"), notes: $("#ocr-conc-notes"), activity: "ocr" },
      { input: $("#grade-conc"), hint: $("#grade-conc-hint"), notes: $("#grade-conc-notes"), activity: "grade" }
    ].filter(function (f) { return !!f.input; });
    if (!fields.length) return;
    function paint(f) {
      var invalid = settingsConcError(f.input.value);
      var st = LIMITS.concState({
        value: f.input.value,
        baseUrl: base ? base.value : "",
        preset: presetId(),
        activity: f.activity
      });
      var bad = !!invalid || st.blocked;
      f.input.setAttribute("aria-invalid", bad ? "true" : "false");
      if (f.hint) {
        // 错误只出现一次：红字直接写在输入框下方的说明位，不再和提示列表重复。
        f.hint.textContent = invalid || (st.blocked ? LIMITS.MSG.official : "1 及以上。");
        f.hint.className = "set-hint" + (bad ? " is-bad" : "");
      }
      if (f.notes) {
        f.notes.innerHTML = (invalid || st.blocked ? [] : st.notices).map(function (n) {
          return '<p class="set-notice set-notice--' + (n.level === "error" ? "bad" : "warn") + '">' + esc(n.text) + "</p>";
        }).join("");
      }
    }
    paintConcFields = function () { fields.forEach(paint); };
    fields.forEach(function (f) {
      ["input", "change", "blur"].forEach(function (ev) {
        f.input.addEventListener(ev, paintConcFields);
      });
    });
    if (base) {
      ["input", "change", "blur"].forEach(function (ev) {
        base.addEventListener(ev, paintConcFields);
      });
    }
    paintConcFields();
  }

  /* ---------- 设置 · 账号：改名与修改密码 ---------- */

  function settingsAccountError(v) {
    var s = String(v || "").trim();
    if (!s) return "必填：2–32 位字母、数字、点、下划线或短横线";
    if (!/^[a-zA-Z0-9._-]{2,32}$/.test(s)) return "只能使用字母、数字、点、下划线或短横线，长度 2–32";
    if (S.user && s === S.user.username) return "新用户名与当前用户名相同";
    return "";
  }

  function settingsAccountHint(text, bad) {
    var hint = $("#acc-rename-hint");
    if (!hint) return;
    hint.textContent = text || "";
    hint.className = "set-hint" + (bad ? " is-bad" : "");
  }

  /** 服务端遇到进行中的批改会回 409；客户端先拦一次，连排队中的也一起挡住。 */
  function hasActiveGradingNow() {
    if (S.grading) return true;
    for (var i = 0; i < S.assignments.length; i++) {
      var subs = S.assignments[i].submissions || [];
      for (var j = 0; j < subs.length; j++) {
        var status = subs[j] && subs[j].status;
        if (status === "grading" || status === "queued") return true;
      }
    }
    return false;
  }

  async function doAccountRename() {
    var nameInput = $("#acc-new");
    var passInput = $("#acc-pass");
    var btn = $("#acc-rename");
    var newName = String(nameInput ? nameInput.value : "").trim();
    var password = String(passInput ? passInput.value : "");
    var err = settingsAccountError(newName);
    if (err) {
      settingsAccountHint(err, true);
      if (nameInput) nameInput.focus();
      return;
    }
    if (!password) {
      settingsAccountHint("请输入当前密码", true);
      if (passInput) passInput.focus();
      return;
    }
    if (hasActiveGradingNow()) {
      settingsAccountHint("还有批改在跑，等全部完成后再改名。", true);
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = "改名中…"; }
    settingsAccountHint("正在校验密码并改名…", false);
    try {
      // 先把本地待同步的改动写回服务器，避免旧账号缓存停在半路。
      if (typeof flushSync === "function") {
        try { await flushSync(); } catch (e) { }
      }
      var body = await api("/api/account/rename", {
        method: "POST",
        body: JSON.stringify({ newUsername: newName, password: password })
      });
      if (!body) {
        settingsAccountHint("网络中断，改名可能没有生效；刷新页面确认当前用户名。", true);
        return;
      }
      if (body.__status !== 200) {
        settingsAccountHint(body.message || "改名失败", true);
        return;
      }
      await applyRenamedAccount({ username: body.username, name: body.name });
      closeModal();
      toast("已改名为 " + body.username, "", { type: "ok" });
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "改名"; }
    }
  }

  function settingsBindAccount() {
    settingsWatchField($("#acc-new"), $("#acc-new-hint"), settingsAccountError,
      "登录名区分大小写；改名后其他设备需要用新用户名重新登录。");
    var btn = $("#acc-rename");
    if (btn) btn.addEventListener("click", doAccountRename);
    var passBtn = $("#acc-change-pass");
    if (passBtn) passBtn.addEventListener("click", doAccountPassword);
  }

  /* 修改密码：前端先校验两次新密码一致，再交给服务端校验当前密码与长度。
   * 失败原因显示在这段表单下方（inline），不用 alert；成功用 toast 提示。 */
  function settingsPassHint(text, bad) {
    var hint = $("#acc-change-hint");
    if (!hint) return;
    hint.textContent = text || "";
    hint.className = "set-hint" + (bad ? " is-bad" : "");
  }

  async function doAccountPassword() {
    var curInput = $("#acc-cur-pass");
    var newInput = $("#acc-new-pass");
    var againInput = $("#acc-new-pass2");
    var btn = $("#acc-change-pass");
    var current = String(curInput ? curInput.value : "");
    var next = String(newInput ? newInput.value : "");
    var again = String(againInput ? againInput.value : "");
    if (!current) {
      settingsPassHint("请输入当前密码", true);
      if (curInput) curInput.focus();
      return;
    }
    if (!next) {
      settingsPassHint("请输入新密码", true);
      if (newInput) newInput.focus();
      return;
    }
    if (next.length < 8) {
      settingsPassHint("新密码至少 8 位", true);
      if (newInput) newInput.focus();
      return;
    }
    if (next !== again) {
      settingsPassHint("两次输入的新密码不一致", true);
      if (againInput) againInput.focus();
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = "修改中…"; }
    settingsPassHint("正在修改密码…", false);
    try {
      var body = await api("/api/account/password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: current, newPassword: next })
      });
      if (!body) {
        settingsPassHint("网络中断，密码是否已修改未确认；请刷新后重新登录试试。", true);
        return;
      }
      if (body.__status !== 200) {
        settingsPassHint(body.message || "修改密码失败", true);
        return;
      }
      [curInput, newInput, againInput].forEach(function (el) { if (el) el.value = ""; });
      settingsPassHint("", false);
      toast("密码已修改，其它设备需要重新登录", "", { type: "ok" });
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "修改密码"; }
    }
  }

  /* 锚定切换：只滚动弹窗内容，不重绘；滚动时同步高亮当前分区。 */
  function settingsBindNav(initialKey) {
    var body = $(".set-body");
    var nav = $("#set-nav");
    if (!body || !nav) return;
    var links = Array.prototype.slice.call(nav.querySelectorAll("[data-set-nav]"));
    var secs = Array.prototype.slice.call(body.querySelectorAll("[data-set-sec]"));
    if (!links.length || !secs.length) return;
    var lockUntil = 0, tick = 0;
    function relTop(sec) {
      return sec.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    }
    function topGap() {
      var row = false;
      try { row = getComputedStyle(nav).flexDirection === "row"; } catch (e) { }
      return row ? nav.offsetHeight + 8 : 8;
    }
    function mark(key) {
      links.forEach(function (b) {
        var on = b.getAttribute("data-set-nav") === key;
        b.classList.toggle("on", on);
        if (on) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
      });
    }
    function jumpTo(key, smooth) {
      var sec = document.getElementById("set-sec-" + key);
      if (!sec) return;
      mark(key);
      lockUntil = Date.now() + 600;
      var top = Math.max(0, relTop(sec) - topGap());
      try {
        if (smooth && body.scrollTo) body.scrollTo({ top: top, behavior: "smooth" });
        else body.scrollTop = top;
      } catch (e) { body.scrollTop = top; }
    }
    nav.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-set-nav]");
      if (!btn) return;
      e.preventDefault();
      jumpTo(btn.getAttribute("data-set-nav"), true);
    });
    body.addEventListener("scroll", function () {
      if (tick) return;
      tick = requestAnimationFrame(function () {
        tick = 0;
        if (Date.now() < lockUntil) return;
        var line = body.scrollTop + topGap() + 12;
        var cur = secs[0];
        secs.forEach(function (s) { if (relTop(s) <= line) cur = s; });
        if (body.scrollTop + body.clientHeight >= body.scrollHeight - 2) cur = secs[secs.length - 1];
        mark(cur.getAttribute("data-set-sec"));
      });
    }, { passive: true });
    jumpTo(initialKey, false);
    return jumpTo;
  }

  function settingsModal(section) {
    var themes = [["auto", "跟随系统"], ["light", "浅色"], ["dark", "深色"]];
    var presets = (S.ai.presets && S.ai.presets.length) ? S.ai.presets : [
      { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
      { id: "opencode-go", label: "OpenCode Go", baseUrl: "https://opencode.ai/zen/go/v1", model: "deepseek-v4.1-flash" },
      { id: "custom", label: "自定义", baseUrl: "", model: "" }
    ];
    var presetId = S.ai.configured ? S.ai.preset : (presets[0] && presets[0].id);
    var first = presets.filter(function (p) { return p.id === presetId; })[0] || presets[0] || {};
    var baseUrl = S.ai.baseUrl || first.baseUrl || "";
    var model = S.ai.model || first.model || "";
    var presetBtns = presets.map(function (p) {
      return '<button class="ai-preset' + (p.id === presetId ? " on" : "") + '" data-preset="' + esc(p.id) + '" data-base="' + esc(p.baseUrl) + '" data-model="' + esc(p.model) + '">' + esc(p.label) + "</button>";
    }).join("");
    var statusText = S.ai.configured ? "" : "未配置：批改与图片识别不可用。";
    var aiSt = settingsAISummary();
    var activeKey = "appearance";
    if (section && SET_TABS.some(function (t) { return t.key === section; })) activeKey = section;

    openModal(
      '<div class="mhead"><div><h3>设置</h3></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody set-body">' +
      '<div class="set-shell">' + settingsNavHTML(activeKey, aiSt.state) +
      '<div class="set-panes">' +

      '<section class="set-sec" id="set-sec-appearance" data-set-sec="appearance" aria-labelledby="set-h-appearance">' +
      '<div class="set-sec__hd"><h4 id="set-h-appearance">' + setHelp("外观", "theme", "主题与等级分显示") + "</h4></div>" +
      '<div class="field"><span>' + setHelp("主题", "theme", "主题只影响这台设备") + '</span><div class="radio-row">' +
      themes.map(function (t) { return '<label class="radio"><input type="radio" name="theme" value="' + t[0] + '"' + (S.theme === t[0] ? " checked" : "") + ">" + t[1] + "</label>"; }).join("") +
      "</div></div>" +
      '<div class="field"><span>' + setHelp("显示", "rating", "等级分的显示开关") + '</span><label class="check"><input type="checkbox" id="show-elo"' + (S.showElo ? " checked" : "") + "> 显示" +
      setHelp("等级分（Elo）", "rating", "等级分只用于相对排序") + "</label>" +
      '<p class="set-hint">关闭后学生榜和学生页不再显示等级分，数据仍在。</p></div>' +
      "</section>" +

      '<section class="set-sec" id="set-sec-account" data-set-sec="account" aria-labelledby="set-h-account">' +
      '<div class="set-sec__hd"><h4 id="set-h-account">' + setHelp("账号", "account", "改名、改密码与登录规则") + "</h4>" +
      "<p>改用户名后，你的名单、模型配置与作文数据都会转到新用户名下。</p></div>" +
      (S.user && !S.local ?
        '<div class="ai-row"><label>' + setHelp("当前用户名", "account", "改名后数据转到新用户名下") + '</label><div class="mono" id="acc-current">' + esc(S.user.username) + "</div></div>" +
        '<div class="ai-row"><label for="acc-new">' + setHelp("新用户名", "account", "2–32 位字母、数字、点、下划线或短横线") + '<i class="set-req">必填</i></label><input class="input" id="acc-new" autocomplete="off" spellcheck="false" inputmode="text" aria-required="true" aria-describedby="acc-new-hint" placeholder="如：lin-laoshi"></div>' +
        settingsFieldHint("acc-new-hint", "登录名区分大小写；改名后其他设备需要用新用户名重新登录。") +
        '<div class="ai-row"><label for="acc-pass">' + setHelp("当前密码", "account", "改名时需要验证当前密码") + '<i class="set-req">必填</i></label><input class="input" id="acc-pass" type="password" autocomplete="current-password" aria-required="true"></div>' +
        '<p class="set-hint" id="acc-rename-hint" aria-live="polite"></p>' +
        '<div class="rowflex"><button class="btn btn--primary btn--sm" id="acc-rename">改名</button></div>' +
        '<div class="set-sec__hd" style="margin-top:18px;margin-bottom:8px"><h4>' + setHelp("修改密码", "account", "新密码至少 8 位") + '</h4><p>修改后，其它设备需要用新密码重新登录。</p></div>' +
        '<div class="ai-row"><label for="acc-cur-pass">' + setHelp("当前密码", "account", "修改密码时先验证当前密码") + '<i class="set-req">必填</i></label><input class="input" id="acc-cur-pass" type="password" autocomplete="current-password" aria-required="true"></div>' +
        '<div class="ai-row"><label for="acc-new-pass">' + setHelp("新密码", "account", "至少 8 位") + '<i class="set-req">必填</i></label><input class="input" id="acc-new-pass" type="password" autocomplete="new-password" aria-required="true" placeholder="至少 8 位"></div>' +
        '<div class="ai-row"><label for="acc-new-pass2">' + setHelp("确认新密码", "account", "再输入一次新密码") + '<i class="set-req">必填</i></label><input class="input" id="acc-new-pass2" type="password" autocomplete="new-password" aria-required="true"></div>' +
        '<p class="set-hint" id="acc-change-hint" aria-live="polite"></p>' +
        '<div class="rowflex"><button class="btn btn--primary btn--sm" id="acc-change-pass" data-act="acc-change-pass">修改密码</button></div>'
        :
        '<div class="note-box">本地预览模式没有账号；登录后才能修改用户名或密码。</div>') +
      "</section>" +

      '<section class="set-sec" id="set-sec-ai" data-set-sec="ai" aria-labelledby="set-h-ai">' +
      '<div class="set-sec__hd"><h4 id="set-h-ai">' + setHelp("AI 模型", "model", "模型地址、密钥与连接测试") + "</h4></div>" +
      '<div class="set-ai-state" id="set-ai-state" data-state="' + esc(aiSt.state) + '">' +
      '<i class="set-ai-state__dot" aria-hidden="true"></i>' +
      '<div class="set-ai-state__main"><b id="set-ai-state-label">' + esc(aiSt.label) + '</b>' +
      '<span id="set-ai-state-meta">' + esc(aiSt.meta) + "</span></div></div>" +
      '<div class="field"><span>' + setHelp("连接", "model", "选预设或手动填服务地址") + '</span><div class="ai-grid">' +
      '<div class="ai-presets" id="ai-presets" role="group" aria-label="模型预设">' + presetBtns + "</div>" +
      '<div class="ai-row"><label for="ai-base">' + setHelp("Base URL", "model", "服务地址，填到 /v1 为止") + '<i class="set-req">必填</i></label><input class="input" id="ai-base" value="' + esc(baseUrl) + '" spellcheck="false" autocomplete="off" inputmode="url" aria-required="true" aria-describedby="ai-base-hint" placeholder="https://api.deepseek.com/v1"></div>' +
      settingsFieldHint("ai-base-hint", "") +
      '<div class="ai-row"><label for="ai-model">' + setHelp("模型名", "model", "接口里的模型编号") + '<i class="set-req">必填</i></label><div class="ai-model-line"><input class="input" id="ai-model" value="' + esc(model) + '" spellcheck="false" autocomplete="off" aria-required="true" aria-describedby="ai-model-hint" placeholder="deepseek-chat"><button class="btn btn--line btn--sm" data-act="ai-models">获取模型</button></div></div>' +
      settingsFieldHint("ai-model-hint", "") +
      '<div id="ai-model-wrap"></div>' +
      '<div class="ai-row"><label for="ai-key">' + setHelp("API Key", "model", "密钥保存后只显示掩码，留空不修改") + '</label><input class="input" id="ai-key" type="password" placeholder="' + (S.ai.hasKey ? "已保存 " + esc(S.ai.maskedKey || "••••••") + "，留空不修改" : "粘贴密钥") + '" autocomplete="off" aria-describedby="ai-key-hint"></div>' +
      settingsFieldHint("ai-key-hint", "") +
      "</div></div>" +
      '<p class="ai-status" id="ai-status" aria-live="polite">' + esc(statusText) + "</p>" +
      '<div class="rowflex set-ai-actions">' +
      '<button class="btn btn--line btn--sm" data-act="ai-test">测试连接</button>' +
      '<button class="btn btn--ghost btn--sm" data-act="ai-clear"' + (S.ai.source === "user" ? "" : " disabled") + ">清除本账号配置</button></div>" +
      '<p class="set-hint set-ai-last" id="ai-last-test" data-state="' + esc(aiSt.state) + '" aria-live="polite">' + esc(aiSt.lastTest) + "</p>" +
      "</section>" +

      '<section class="set-sec" id="set-sec-behavior" data-set-sec="behavior" aria-labelledby="set-h-behavior">' +
      '<div class="set-sec__hd"><h4 id="set-h-behavior">' + setHelp("批改行为", "grading", "并行识别、并行批改与思考强度") + "</h4></div>" +
      '<div class="ai-row"><label for="ocr-conc">' + setHelp("并行识别", "upload", "同时识别多少张照片，取值 1 及以上") + '</label><input class="input" id="ocr-conc" type="number" min="1" step="1" value="' + S.ocrConc + '" aria-describedby="ocr-conc-hint ocr-conc-notes"></div>' +
      settingsFieldHint("ocr-conc-hint", "1 及以上。") +
      '<div class="set-notices" id="ocr-conc-notes" aria-live="polite"></div>' +
      '<div class="ai-row"><label for="grade-conc">' + setHelp("并行批改", "grading", "同时批改多少份，取值 1 及以上") + '</label><input class="input" id="grade-conc" type="number" min="1" step="1" value="' + S.gradeConc + '" aria-describedby="grade-conc-hint grade-conc-notes"></div>' +
      settingsFieldHint("grade-conc-hint", "1 及以上。") +
      '<div class="set-notices" id="grade-conc-notes" aria-live="polite"></div>' +
      '<div class="ai-row"><label for="ai-reasoning-ocr">' + setHelp("识别思考强度", "model", "识别照片时模型的思考强度") + "</label>" + reasoningSelect("ai-reasoning-ocr", (S.ai.reasoning && S.ai.reasoning.ocr) || "low") + "</div>" +
      settingsFieldHint("ai-reasoning-ocr-hint", "越高模型想得越久、越慢。识别通常选「低」。") +
      '<div class="ai-row"><label for="ai-reasoning-grade">' + setHelp("批改思考强度", "model", "批改作文时模型的思考强度") + "</label>" + reasoningSelect("ai-reasoning-grade", (S.ai.reasoning && S.ai.reasoning.grade) || "default") + "</div>" +
      settingsFieldHint("ai-reasoning-grade-hint", "改好后点弹窗右下角的「应用」或「保存」生效；拿不准就选「默认（不指定）」。") +
      '<p class="ai-status" id="ai-status-behavior" aria-live="polite"></p>' +
      "</section>" +

      '<section class="set-sec" id="set-sec-usage" data-set-sec="usage" aria-labelledby="set-h-usage">' +
      '<div class="set-sec__hd"><h4 id="set-h-usage">' + setHelp("用量与花费", "usage", "查看调用次数与花费估算") + "</h4></div>" +
      '<button class="btn btn--line btn--sm" data-act="open-usage">查看用量</button>' +
      "</section>" +

      '<section class="set-sec" id="set-sec-diagnostics" data-set-sec="diagnostics" aria-labelledby="set-h-diagnostics">' +
      '<div class="set-sec__hd"><h4 id="set-h-diagnostics">' + setHelp("诊断", "faq", "遇到问题时的排查与日志") + "</h4></div>" +
      '<div class="rowflex"><button class="btn btn--line btn--sm" data-act="export-logs">导出客户端日志</button><button class="btn btn--ghost btn--sm" data-act="clear-logs">清空</button></div>' +
      "</section>" +

      '<section class="set-sec" id="set-sec-data" data-set-sec="data" aria-labelledby="set-h-data">' +
      '<div class="set-sec__hd"><h4 id="set-h-data">' + setHelp("数据", "data", "备份、清除与重置") + "</h4></div>" +
      '<div class="rowflex">' + (S.demo ? '<button class="btn btn--line btn--sm" data-act="reset-demo">重置演示数据</button>' : "") + '<button class="btn btn--line btn--sm" data-act="clear-custom">清除上传的习作</button></div>' +
      "</section>" +

      "</div></div></div>" +
      '<div class="mfoot"><span class="hint">' + (S.local ? "本地预览（未连接服务端）" : "已登录 · " + esc(S.user ? S.user.username : "")) + '</span><span class="spacer"></span>' +
      '<button class="btn btn--ghost" data-act="settings-cancel">取消</button>' +
      '<button class="btn btn--line" data-act="settings-apply">应用</button>' +
      '<button class="btn btn--primary" data-act="settings-save">保存</button></div>',
      "modal--settings"
    );
    var jumpSettings = settingsBindNav(activeKey);
    settingsBindAIFields();
    settingsBindAccount();
    if (tipShouldShow && tipShouldShow("settings")) {
      toast(TIP_TEXT.settings, "提示", {
        type: "info",
        timeout: TIP_TIMEOUT,
        action: { label: "不再提示", act: function () { markTipSeen("settings"); } }
      });
    }
    if (section === "ai") setTimeout(function () { var el = $("#ai-key"); if (el) el.focus(); }, 80);
    // openModal 会自动聚焦第一个输入框，可能把锚定位置顶回去；深链打开时再校准一次。
    if (section && jumpSettings) setTimeout(function () { jumpSettings(activeKey, false); }, 160);
  }

  function addStudentModal() {
    var a = currentAssignment();
    if (!a) { toast("先新建一份作业", "", { type: "warn" }); return; }
    var classes = classesList();
    openModal(
      '<div class="mhead"><div><h3>添加学生</h3><p>加入名单后，图片识别到同名学生会自动匹配班级。</p></div>' +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody"><div class="ai-grid">' +
      '<div class="ai-row"><label>姓名</label><input class="input" id="as-name"></div>' +
      '<div class="ai-row"><label>学号</label><input class="input" id="as-no" placeholder="可留空"></div>' +
      '<div class="ai-row"><label>班级</label><div>' + ddHTML("as-class", normalizeClass((currentAssignment() || {}).cls), classDDItems(normalizeClass((currentAssignment() || {}).cls))) + '<input type="hidden" id="as-class-hidden" value="' + esc(normalizeClass((currentAssignment() || {}).cls)) + '"></div>' +
      '<datalist id="class-list">' + classes.map(function (c) { return '<option value="' + esc(c) + '">'; }).join("") + "</datalist></div>" +
      "</div></div>" +
      '<div class="mfoot"><span class="hint">按账号保存</span><span class="spacer"></span><button class="btn btn--ghost" data-close>取消</button>' +
      '<button class="btn btn--primary" data-act="create-student">添加</button></div>',
      "modal--wide"
    );
  }

    return { uploadModal: uploadModal, renderFileList: renderFileList, renderThumbs: renderThumbs, syncUploadFooter: syncUploadFooter, openOCRReview: openOCRReview, updateRosterNote: updateRosterNote, openBatchReview: openBatchReview, editSubMeta: editSubMeta, newAssignmentModal: newAssignmentModal, renderNewTopic: renderNewTopic, confirmNewAssignment: confirmNewAssignment, editAssignmentModal: editAssignmentModal, promptModal: promptModal, settingsModal: settingsModal, addStudentModal: addStudentModal };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.batch = { init: init };
})();
