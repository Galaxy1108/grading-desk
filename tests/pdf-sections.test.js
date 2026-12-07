"use strict";

/**
 * PDF 导出章节构成回归测试（node:test + node:vm，零依赖）。
 *
 * 背景：导出的 PDF 曾复用网页版 reportHTML() 的六段式报告，把 01 综合评价、
 * 02 五维评分明细、04 下一步改法、06 针对性练习和班级封面里的教研摘要全部
 * 打进 PDF。产品要求 PDF 收紧为：
 *
 *   分数头 → 01 综合评价 → 03 原文标注 → 04 重点问题清单（问题 + 替换升级合并表）
 *   → 05 值得积累（只保留原文亮点 / 话题词块）
 *
 * 其中「重点问题清单」把原来的替换升级条目并进同一张表，编号连续重排；
 * 网页版 reportHTML() 必须保持原样。
 *
 * 测试方式：node:vm 按 rubric.js → data.js → engine.js 的顺序加载浏览器资源，
 * 用自构造的提交（含同题多条 issue、多条 upgrades）渲染 PDF HTML，不读写 data/。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");

function readAsset(name) {
  return fs.readFileSync(path.join(ROOT, "public/assets", name), "utf8");
}

/* 在 Node 里模拟浏览器加载顺序；window.DESK 由 data.js 提供 rubric / bands。 */
function loadEngine() {
  const sandbox = { console: console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readAsset("rubric.js"), sandbox, { filename: "rubric.js" });
  vm.runInContext(readAsset("data.js"), sandbox, { filename: "data.js" });
  vm.runInContext(readAsset("engine.js"), sandbox, { filename: "engine.js" });
  return sandbox;
}

function render(kind, subs) {
  const win = loadEngine();
  win.Engine.setAssignment({
    id: "t-pdf-1",
    title: "The Dream",
    cls: "九年级（1）班",
    term: "2026 春",
    points: []
  });
  return win.Engine.pdfHTML(kind, subs);
}

/* 一段带两条批注的原文：possess / to wonder … and seeking。 */
const ANNOTATED_PARAS = [
  [
    "This is why I ",
    {
      t: "possess",
      k: "del",
      ty: "词汇·拼写",
      note: "主语是第三人称单数，动词要用单三形式。",
      fix: "possesses"
    },
    " a dream about space — a dream ",
    {
      t: "to wonder beyond the barriers of space and seeking",
      k: "del",
      ty: "语法·非谓语一致",
      note: "and 连接的两个成分应保持同一形式。",
      fix: "to wonder beyond the barriers of space and to seek"
    },
    " a brand new world."
  ]
];

function makeSub(overrides) {
  return Object.assign(
    {
      name: "戴欣怡",
      no: "008",
      status: "done",
      submitted: "2026-03-28 13:27",
      scores: { content: 6, logic: 3, grammar: 4, vocab: 2, punct: 2 }, // 17 → 五档
      essay: { title: "The Dream", paras: ANNOTATED_PARAS },
      summary: "全文围绕梦想展开，结构清楚，个别拼写与非谓语形式需要修正。",
      handwriting: "书写工整，卷面整洁。",
      lever: "把并列不定式写完整，再补一个贴切搭配。",
      task: [{ state: "done", evidence: "写清梦想与原因。" }],
      evidence: {
        content: "三点都覆盖。",
        logic: "衔接自然。",
        grammar: "个别非谓语不一致。",
        vocab: "搭配偏朴素。",
        punct: "标点规范。"
      },
      fixes: { now: ["补全并列不定式。"], then: ["积累梦想主题词块。"] },
      merge: [],
      issues: [
        {
          orig: "possess",
          ty: "词汇·拼写",
          fix: "possesses",
          why: "主语 This is why I 后的谓语要与 I 一致。"
        },
        {
          orig: "to wonder beyond the barriers of space and seeking",
          ty: "语法·非谓语一致",
          fix: "to wonder beyond the barriers of space and to seek",
          why: "and 并列的成分形式要一致。"
        }
      ],
      upgrades: [
        { from: "brand new world", to: "uncharted world", zh: "未知的世界" },
        { from: "a dream to wonder", to: "a dream of exploring", zh: "探索的梦想" }
      ],
      strengths: [
        { en: "beyond the barriers of space", why: "介词短语作后置定语，画面感强。", use: "写探索与突破" }
      ],
      chunks: [
        { en: "beyond the barriers", zh: "越过障碍", ex: "We should look beyond the barriers." }
      ]
    },
    overrides || {}
  );
}

function tableBody(html) {
  const m = html.match(/<table class="tbl pdf-list-tbl">[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/);
  return m ? m[1] : "";
}

/* ---------- 章节构成 ---------- */

test("PDF：保留分数头 / 01 综合评价 / 03 原文标注 / 重点问题清单 / 05 值得积累", () => {
  const html = render("student", [makeSub()]);

  assert.match(html, /总分/);
  assert.match(html, /17 \/ 20/);
  assert.match(html, /五档/);
  assert.match(html, /定档依据：/);

  assert.match(html, /01<\/span>综合评价/);
  assert.match(html, /03<\/span>原文标注/);
  assert.match(html, /04<\/span>重点问题清单/);
  assert.match(html, /05<\/span>值得积累/);

  /* 原文标注保留圈号与每条编号说明（类型 / 原因 / 改为）。 */
  assert.match(html, /①/);
  assert.match(html, /词汇·拼写/);
  assert.match(html, /改为：possesses/);
  assert.match(html, /主语是第三人称单数/);
});

test("PDF：不再出现 02 五维评分 / 04 句式升级 / 06 教研摘要", () => {
  const html = render("student", [makeSub()]);

  assert.ok(!html.includes("五维评分"), "PDF 不应再包含五维评分");
  assert.ok(!html.includes("句式升级"), "PDF 不应再包含句式升级");
  assert.ok(!html.includes("教研摘要"), "PDF 不应再包含教研摘要");
  assert.ok(!html.includes("针对性练习"), "PDF 不应再包含针对性练习");
});

test("PDF：05 值得积累只保留原文亮点与话题词块，不再出现替换升级小节", () => {
  const html = render("student", [makeSub()]);
  const start = html.indexOf('05</span>值得积累');
  assert.ok(start > 0, "应找到 05 值得积累");
  const section = html.slice(start, html.indexOf("</section>", start));

  assert.match(section, /原文亮点/);
  assert.match(section, /话题词块/);
  assert.ok(!section.includes("替换升级"), "05 内不应再有替换升级小节");
  assert.ok(!section.includes("brand new world"), "替换条目应只在合并表里出现");
});

/* ---------- 合并表 ---------- */

test("PDF：重点问题清单把 issues 与 upgrades 合成一张表，编号连续重排", () => {
  const html = render("student", [makeSub()]);
  const body = tableBody(html);
  assert.ok(body, "应渲染合并表");

  const nums = Array.from(body.matchAll(/<td class="num">(\d+)<\/td>/g)).map((m) => m[1]);
  assert.deepEqual(nums, ["1", "2", "3", "4"], "编号应按合并后的行连续重排");

  /* issues 在前，替换升级条目在后。 */
  const possessAt = body.indexOf("possess");
  const upgradeAt = body.indexOf("brand new world");
  assert.ok(possessAt >= 0 && upgradeAt > possessAt, "issues 应排在替换条目之前");

  /* 替换条目沿用原条目性质：单词/短语 → 词汇·升级，较长结构 → 句式·升级。 */
  assert.ok(body.includes("词汇·拼写"));
  assert.ok(body.includes("语法·非谓语一致"));
  assert.ok(body.includes("词汇·升级"));
  assert.ok(body.includes("句式·升级"));

  /* 替换后的表达与中文释义进「改为 / 原因」两列。 */
  assert.ok(body.includes("uncharted world"));
  assert.ok(body.includes("未知的世界"));
  assert.ok(body.includes("a dream of exploring"));
  assert.ok(body.includes("探索的梦想"));
  assert.ok(!body.includes("替换升级"), "合并表不应再出现替换升级标题");
});

test("PDF：问题清单与替换升级不再作为两个独立标题出现", () => {
  const html = render("student", [makeSub()]);
  const headings = Array.from(html.matchAll(/<h4[^>]*>([\s\S]*?)<\/h4>/g)).map((m) => m[1]);

  assert.equal(headings.filter((h) => h.includes("重点问题清单")).length, 1);
  assert.equal(headings.filter((h) => h.includes("替换升级")).length, 0);
  assert.equal(headings.filter((h) => h.includes("五维评分")).length, 0);
  assert.equal(headings.filter((h) => h.includes("教研摘要")).length, 0);
});

/* ---------- 缺失数据 ---------- */

test("PDF：没有 issues / upgrades 时不输出空的重点问题清单", () => {
  const html = render(
    "student",
    [makeSub({ issues: [], upgrades: [], summary: "只有总评。" })]
  );

  assert.match(html, /01<\/span>综合评价/);
  assert.ok(!html.includes("重点问题清单"), "无 issues 时不应出现空标题");
  assert.ok(!tableBody(html), "无 issues 时不应渲染空表格");
});

test("PDF：没有值得积累数据时整段跳过，不输出空标题", () => {
  const html = render(
    "student",
    [makeSub({ strengths: [], chunks: [], upgrades: [] })]
  );

  assert.ok(!html.includes("值得积累"), "无亮点/词块时不应出现空标题");
  assert.ok(html.includes("重点问题清单"), "其它有数据的小节不受影响");
});

/* ---------- 班级 PDF ---------- */

test("班级 PDF：封面保留名单摘要，去掉教研摘要，正文仍是精简章节", () => {
  const html = render("class", [makeSub(), makeSub({ name: "李雷", no: "009", status: "done" })]);

  assert.match(html, /全班作文批改报告/);
  assert.match(html, /名单/);
  assert.match(html, /戴欣怡/);
  assert.match(html, /重点问题清单/);
  assert.match(html, /原文标注/);
  assert.match(html, /值得积累/);

  assert.ok(!html.includes("教研摘要"), "班级 PDF 封面也不应再出现教研摘要");
  assert.ok(!html.includes("五维评分"));
});

test("pdfCoverHTML：班级封面只留名单摘要，不再输出教研摘要", () => {
  const win = loadEngine();
  win.Engine.setAssignment({
    id: "t-pdf-1",
    title: "The Dream",
    cls: "九年级（1）班",
    term: "2026 春",
    points: []
  });
  const html = win.Engine.pdfCoverHTML([makeSub()]);

  assert.match(html, /全班作文批改报告/);
  assert.match(html, /名单/);
  assert.ok(!html.includes("教研摘要"));
});

/* ---------- 网页版保持原样 ---------- */

test("网页版报告仍保留六段式：综合评价 / 五维评分 / 替换升级 / 针对性练习", () => {
  const win = loadEngine();
  win.Engine.setAssignment({
    id: "t-pdf-1",
    title: "The Dream",
    cls: "九年级（1）班",
    term: "2026 春",
    points: []
  });
  const html = win.Engine.reportHTML(makeSub());

  assert.match(html, /综合评价/);
  assert.match(html, /五维评分/);
  assert.match(html, /替换升级/);
  assert.match(html, /针对性练习/);
});
