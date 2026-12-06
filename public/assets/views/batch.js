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
      toast("第 " + (pos + 1) + " 行还没有正文，补上后再确认");
      if (row.classList.contains("is-collapsed")) setRowExpanded(row, true);
      var details = $(".batch-details", row);
      if (details) details.open = true;
      var el = $("[data-b-text]", row);
      if (el) { try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); } }
      return;
    }
    markRowConfirmed(row, true);
    var next = list[pos + 1];
    if (!next) { toast("已确认第 " + (pos + 1) + " 行 · 已是最后一行"); return; }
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

  function openBatchReview() {
    var a = currentAssignment();
    var done = S.upImages.map(function (im, i) { return { im: im, i: i }; })
      .filter(function (x) { return x.im.status === "done"; });
    var unmatchedCount = 0;
    var rows = done.map(function (x, n) {
      var im = x.im, ocr = im.ocr || {};
      var known = rosterMatch(ocr.name, ocr.no, a.cls);
      var name = String(ocr.name || "").trim();
      var no = String(ocr.no || "").trim();
      var cls = (known && known.class) || a.cls || "未分班";
      var body = (ocr.paras || []).join("\n\n");
      var chars = body.replace(/\s+/g, "").length;
      if (!known) unmatchedCount++;
      var tag = known ? "" : '<span class="tag tag--warn batch-tag">' + (name ? "名单里没有" : "姓名未识别") + "</span>";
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
        ? "名单内 · " + (known.class || "未分班")
        : (name ? "名单外，确认后可加入" : "留空会保存为未命名，不计入等级分");
      var stateTag = '<span class="batch-state" data-b-state hidden>已确认</span>';
      var rowCls = "batch-row " + (known ? "batch-row--matched is-collapsed" : "batch-row--unmatched");
      return '<div class="' + rowCls + '" data-idx="' + x.i + '" data-expanded="' + (known ? "0" : "1") +
        '" tabindex="-1" role="group" aria-label="' + esc("第 " + (n + 1) + " 份 · " + (name || "未识别姓名")) + '">' +
        '<button type="button" class="batch-thumb" data-act="view-image" data-src="' + esc(im.url) + '"><img src="' + esc(im.thumb || im.url) + '" alt=""></button>' +
        '<div class="batch-fields">' +
        '<div class="batch-collapsed" data-b-collapsed' + (known ? "" : " hidden") + ">" +
        '<button type="button" class="batch-summary" data-b-toggle aria-expanded="' + (known ? "false" : "true") + '">' +
        '<span class="batch-summary__name">' + esc(name || "未命名") + '</span><span class="batch-summary__sep">·</span>' +
        tag + '<span class="batch-summary__meta">' + esc(bits.join(" · ")) + "</span>" + stateTag +
        '<span class="batch-summary__fold">展开</span></button></div>' +
        '<div class="batch-expanded" data-b-expanded' + (known ? " hidden" : "") + ">" +
        '<div class="batch-line">' +
        '<input class="input" data-b-name value="' + esc(ocr.name || "") + '" placeholder="姓名（空=未命名）">' +
        '<input class="input" data-b-no value="' + esc(ocr.no || "") + '" placeholder="学号">' +
        ddHTML("b-class-" + x.i, cls, classDDItems(cls)) + '<input type="hidden" id="b-cls-' + x.i + '" data-b-class value="' + esc(cls) + '">' +
        '<button type="button" class="batch-fold" data-b-toggle aria-expanded="true" title="收起这一行">收起</button>' +
        "</div>" +
        '<div class="batch-note">' + stateTag + tag +
        '<span class="batch-note__text">' + esc(noteText) + "</span>" +
        (known ? "" : '<label class="check check--inline"><input type="checkbox" data-b-add checked> 加入名单</label>') + "</div>" +
        '<details class="batch-details"><summary><span>正文</span><em>' + chars + ' 字 · 可修改</em></summary>' +
        '<div class="batch-text-wrap"><textarea class="batch-text" data-b-text aria-label="识别正文">' + esc(body) + "</textarea></div></details>" +
        "</div></div></div>";
    }).join("");
    openModal(
      '<div class="mhead"><div><h3>核对识别结果 · ' + done.length + " 份</h3><p>每张图片是一篇作文。姓名、学号、班级、正文都能改；确认后逐份加入，不自动批改。</p></div>" +
      '<button class="iconbtn" data-close>' + ICON.close + "</button></div>" +
      '<div class="mbody"><div class="batch-review">' + rows + "</div></div>" +
      '<div class="mfoot"><span class="hint">识别完成 ' + done.length + " 份" + (unmatchedCount ? " · " + unmatchedCount + " 份不在名单" : "") +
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
      '<div class="ai-row"><label>班级</label>' + ddHTML("sub-class", sub.cls || a.cls, classDDItems(sub.cls || a.cls)) + '<input type="hidden" id="sub-cls" value="' + esc(sub.cls || a.cls) + '"></div>' +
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

    return { uploadModal: uploadModal, renderFileList: renderFileList, renderThumbs: renderThumbs, syncUploadFooter: syncUploadFooter, openOCRReview: openOCRReview, updateRosterNote: updateRosterNote, openBatchReview: openBatchReview, editSubMeta: editSubMeta, newAssignmentModal: newAssignmentModal, renderNewTopic: renderNewTopic, confirmNewAssignment: confirmNewAssignment, editAssignmentModal: editAssignmentModal, promptModal: promptModal, settingsModal: settingsModal, addStudentModal: addStudentModal };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.batch = { init: init };
})();
