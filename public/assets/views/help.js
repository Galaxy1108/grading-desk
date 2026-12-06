/* ============================================================
   批阅台 · 帮助页（#/help 与 #/help/<slug>）
   左侧目录 + 右侧正文；纯前端搜索，无依赖。
   内容来自 public/assets/help.js 的 window.DESK_HELP.SECTIONS。
   挂到 window.DESK_MOD.help，由 app.js 末尾 initModules() 统一初始化。
   ============================================================ */
(function () {
  "use strict";

  function init(ctx) {
    var S = ctx.S, esc = ctx.esc;

    var HELP = (typeof window !== "undefined" && window.DESK_HELP) || { SECTIONS: [] };
    var SECTIONS = HELP.SECTIONS || [];
    var idx = {};
    SECTIONS.forEach(function (s) { idx[s.slug] = s; });
    var ACTIVE = "overview";

    function anchorAttr(id) { return id ? ' id="help-' + esc(id) + '"' : ""; }

    function blockHTML(b) {
      if (!b) return "";
      if (b.h) return "<h3" + anchorAttr(b.id) + ">" + esc(b.h) + "</h3>";
      if (b.p) return "<p" + anchorAttr(b.id) + ">" + esc(b.p) + "</p>";
      if (b.ol) {
        return '<ol class="help-steps"' + anchorAttr(b.id) + ">" + b.ol.map(function (x) {
          return "<li>" + esc(x) + "</li>";
        }).join("") + "</ol>";
      }
      if (b.ul) {
        return '<ul class="help-list"' + anchorAttr(b.id) + ">" + b.ul.map(function (x) {
          return "<li>" + esc(x) + "</li>";
        }).join("") + "</ul>";
      }
      if (b.dl) {
        return '<dl class="help-dl"' + anchorAttr(b.id) + ">" + b.dl.map(function (pair) {
          return "<div><dt>" + esc(pair[0]) + "</dt><dd>" + esc(pair[1]) + "</dd></div>";
        }).join("") + "</dl>";
      }
      return "";
    }

    function sectionHTML(sec, i) {
      return '<article class="help-sec" id="help-sec-' + esc(sec.slug) + '" data-help-slug="' +
        esc(sec.slug) + '" data-help-title="' + esc(sec.title) + '">' +
        '<div class="help-sec__count">' + (i + 1 < 10 ? "0" : "") + (i + 1) + " / " + SECTIONS.length + "</div>" +
        "<h2>" + esc(sec.title) + "</h2>" +
        '<p class="help-summary">' + esc(sec.summary) + "</p>" +
        (sec.blocks || []).map(blockHTML).join("") +
        "</article>";
    }

    function tocHTML(activeSlug) {
      return '<nav class="help-toc" id="help-toc" aria-label="帮助目录">' + SECTIONS.map(function (sec) {
        return '<a class="help-toc__item' + (sec.slug === activeSlug ? " on" : "") + '" href="#/help/' +
          esc(sec.slug) + '" data-help-toc="' + esc(sec.slug) + '">' + esc(sec.title) + "</a>";
      }).join("") + "</nav>";
    }

    function helpHTML(slug, anchor, backHash) {
      var activeSlug = idx[slug] ? slug : "overview";
      ACTIVE = activeSlug;
      var body = SECTIONS.map(sectionHTML).join("");
      /* #/help 停在页首，露出标题与搜索框；#/help/<slug> 才滚动定位。
         延迟到本轮渲染结束后再滚，避免浏览器的滚动恢复把位置改回去。 */
      focusWhenReady(slug ? activeSlug : "", anchor);
      return "" +
        '<div class="crumb"><a href="#/">工作台</a><span class="sep">/</span><span class="now">帮助</span></div>' +
        '<div class="help-head"><div><div class="eyebrow">使用说明</div><h1 class="assignment">帮助</h1>' +
        '<p class="help-lead">按主题查操作步骤。设置里点带问号的字段名，也会直接跳到这里。</p></div>' +
        '<a class="btn btn--line help-back" href="' + esc(backHash || "#/") + '">返回</a></div>' +
        '<div class="help-search">' +
        '<label class="help-search__box" for="help-search"><span class="help-search__k">搜索</span>' +
        '<input class="input" id="help-search" type="search" autocomplete="off" placeholder="输入关键词，如 导出、改分、等级分"></label>' +
        '<span class="help-search__note" id="help-search-note" aria-live="polite"></span></div>' +
        '<div class="help-empty" id="help-empty" hidden>没有找到匹配的章节。试试「导出」「改分」「等级分」。</div>' +
        '<div class="help-layout">' + tocHTML(activeSlug) +
        '<div class="help-body" id="help-body">' + body + "</div></div>";
    }

    /* ---------- 目录高亮 / 定位 ---------- */
    function tocItems() {
      return Array.prototype.slice.call(document.querySelectorAll("#view [data-help-toc]"));
    }

    function markActive(slug) {
      if (!slug) return;
      ACTIVE = slug;
      tocItems().forEach(function (a) {
        var on = a.getAttribute("data-help-toc") === slug;
        a.classList.toggle("on", on);
        if (on) a.setAttribute("aria-current", "true");
        else a.removeAttribute("aria-current");
      });
    }

    function scrollToTarget(slug, anchor) {
      if (!slug) return;
      var el = anchor ? document.getElementById("help-" + anchor) : null;
      if (!el) el = document.getElementById("help-sec-" + slug);
      if (!el) return;
      var top = el.getBoundingClientRect().top + window.pageYOffset - 74;
      window.scrollTo(0, Math.max(0, top));
      markActive(slug);
    }

    /* TOC 点击：不整页重绘，只滚动并在地址栏留下当前章节。 */
    document.addEventListener("click", function (e) {
      var link = e.target && e.target.closest ? e.target.closest("[data-help-toc]") : null;
      if (!link || !document.getElementById("help-toc")) return;
      e.preventDefault();
      var slug = link.getAttribute("data-help-toc");
      scrollToTarget(slug, "");
      if (S.route && S.route.name === "help") S.route.slug = slug;
      var target = "#/help/" + slug;
      if (location.hash !== target) {
        try { history.replaceState(null, "", target); } catch (err) { location.hash = target; }
      }
    });

    /* 滚动时高亮当前节：取视口上方最近的可见章节。 */
    var spying = false;
    window.addEventListener("scroll", function () {
      if (spying) return;
      spying = true;
      requestAnimationFrame(function () {
        spying = false;
        if (!document.getElementById("help-toc")) return;
        var secs = Array.prototype.slice.call(document.querySelectorAll("#view .help-sec"));
        if (!secs.length) return;
        var y = window.pageYOffset + 96;
        var cur = null;
        secs.forEach(function (sec) {
          if (sec.hidden) return;
          if (sec.getBoundingClientRect().top + window.pageYOffset <= y) cur = sec;
        });
        if (cur) markActive(cur.getAttribute("data-help-slug"));
      });
    }, { passive: true });

    /* ---------- 搜索：过滤标题与正文 ---------- */
    function filterHelp(q) {
      q = String(q || "").trim().toLowerCase();
      var secs = Array.prototype.slice.call(document.querySelectorAll("#view .help-sec"));
      var hit = 0, first = "";
      secs.forEach(function (sec) {
        var text = (sec.textContent || "").toLowerCase();
        var match = !q || text.indexOf(q) >= 0;
        sec.hidden = !match;
        if (match) {
          hit++;
          if (!first) first = sec.getAttribute("data-help-slug");
        }
        var toc = document.querySelector('#view [data-help-toc="' + sec.getAttribute("data-help-slug") + '"]');
        if (toc) toc.hidden = !match;
      });
      var note = document.getElementById("help-search-note");
      if (note) note.textContent = q ? (hit ? "找到 " + hit + " 节" : "没有匹配") : "";
      var empty = document.getElementById("help-empty");
      if (empty) empty.hidden = !q || hit > 0;
      if (q) {
        if (first) {
          markActive(first);
          scrollToTarget(first, "");
        }
      } else {
        markActive(ACTIVE || "overview");
      }
    }

    document.addEventListener("input", function (e) {
      if (e.target && e.target.id === "help-search") filterHelp(e.target.value);
    });

    /* 渲染完成后定位：有 slug 滚到该节，有锚点再细到块。 */
    function focusWhenReady(slug, anchor) {
      setTimeout(function () {
        if (!document.getElementById("help-toc")) return;
        if (!slug) {
          window.scrollTo(0, 0);
          markActive("overview");
          return;
        }
        scrollToTarget(slug, anchor || "");
      }, 0);
    }

    return { helpHTML: helpHTML, focusHelp: focusWhenReady };
  }

  window.DESK_MOD = window.DESK_MOD || {};
  window.DESK_MOD.help = { init: init };
})();
