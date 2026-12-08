"use strict";

/**
 * PDF 导出章节构成回归测试（node:test + node:vm，零依赖）。
 *
 * 背景：导出的 PDF 曾直接复用网页版 reportHTML() 的六段式报告（01 综合评价、
 * 02 五维评分、03 原文批注、04 下一步改法、05 值得积累、06 针对性练习）。
 * 产品现在要求 PDF 收紧为四块，且顺序固定：
 *
 *   分数与定档 → 五维评分表 → 03 原文标注（含详细编号说明） → 替换升级
 *
 * 其中：
 *   - 分数与定档（总分 / 20、档位、档位区间、定档依据）必须是整份 PDF 的第一块，
 *     标题/姓名等元信息压在它下面一行，不能有内容排在它前面；
 *   - 五维评分表固定五行（维度 / 满分 / 得分 / 证据与结论说明），某一维得分缺失
 *     时按 0 分显示（不整块跳过）；
 *   - 03 原文标注 = 带圈号的原文 + 每条编号的详细说明（类型 · 问题 · 改为 · 原因）；
 *     原「重点问题清单」表并进编号说明，类型 / 改为 / 原因一条都不能丢；
 *   - 替换升级独立成节放在最后，条目带「词汇·升级 / 句式·升级」类型；
 *   - 01 综合评价整块删除；05 值得积累整块删除；PDF 不再输出页脚信息条
 *     （品牌名 / token 用量 / 估算花费 / 免责说明）；
 *   - 班级 PDF 的封面与统计保持原样；网页版 reportHTML() 必须保持原样。
 *
 * 测试方式：node:vm 按 rubric.js → data.js → engine.js 的顺序加载浏览器资源，
 * 用自构造的提交渲染 PDF HTML，不读写 data/。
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

function setAssignment(win) {
  win.Engine.setAssignment({
    id: "t-pdf-1",
    title: "The Dream",
    cls: "九年级（1）班",
    term: "2026 春",
    points: []
  });
}

function render(kind, subs) {
  const win = loadEngine();
  setAssignment(win);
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
      usage: { input: 2314, output: 8641, cost: 0.0043 },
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

function bodyRows(html, cls) {
  const m = html.match(new RegExp('<table class="tbl [^"]*' + cls + '[^"]*">[\\s\\S]*?<tbody>([\\s\\S]*?)</tbody>'));
  if (!m) return null;
  return Array.from(m[1].matchAll(/<tr>[\s\S]*?<\/tr>/g)).map((r) => r[0]);
}

function tableHTML(html, cls) {
  const m = html.match(new RegExp('<table class="tbl [^"]*' + cls + '[^"]*">[\\s\\S]*?</table>'));
  return m ? m[0] : "";
}

function section(html, heading) {
  const start = html.indexOf(heading);
  assert.ok(start > 0, "应找到小节：" + heading);
  return html.slice(start, html.indexOf("</section>", start));
}

/* ---------- 结构顺序 ---------- */

test("PDF：分数与定档是整份 PDF 的第一块，其后依次是五维评分 / 原文标注 / 替换升级", () => {
  const html = render("student", [makeSub()]);

  /* 报告一打开就是分数块：前面没有任何封面/标题，元信息压在分数下面。 */
  assert.match(
    html,
    /^<div class="pdf-root"><article class="report pdf-report"><div class="pdf-score pdf-score--first">/
  );

  assert.match(html, /<span class="pdf-score-k">总分<\/span><b>17 \/ 20<\/b>/);
  assert.match(html, /class="band band--5">五档</);
  assert.match(html, /17–20 分/);
  assert.match(html, /定档依据：/);

  const order = ["总分", "五维评分", "原文标注", "替换升级"].map((k) => {
    const i = html.indexOf(k);
    assert.ok(i > 0, "应出现 " + k);
    return i;
  });
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i - 1] < order[i], "章节顺序应为 分数 → 五维评分 → 原文标注 → 替换升级");
  }
});

test("PDF：01 综合评价 / 05 值得积累 / 重点问题清单 三个标题都不再出现", () => {
  const html = render("student", [makeSub()]);

  assert.ok(!html.includes("综合评价"), "PDF 不应再包含 01 综合评价");
  assert.ok(!html.includes("值得积累"), "PDF 不应再包含 05 值得积累");
  assert.ok(!html.includes("重点问题清单"), "问题清单已并进编号说明，不应再有独立标题");
  assert.ok(!html.includes("原文亮点"), "PDF 不应再包含原文亮点");
  assert.ok(!html.includes("话题词块"), "PDF 不应再包含话题词块");
  assert.ok(!html.includes("字迹与卷面"), "PDF 不应再包含字迹与卷面");
  assert.ok(!html.includes("提分杠杆"), "PDF 不应再包含提分杠杆");
  assert.ok(!html.includes("教研摘要"), "PDF 不应再包含教研摘要");
  assert.ok(!html.includes("针对性练习"), "PDF 不应再包含针对性练习");
});

test("PDF：页脚信息条整行去掉（品牌 / token / 花费 / 免责说明）", () => {
  const html = render("student", [makeSub()]);

  assert.ok(!html.includes('class="rfoot"'), "PDF 不应再输出页脚");
  assert.ok(!html.includes("Grading Desk"), "PDF 不应再输出品牌名");
  assert.ok(!html.includes("本次"), "PDF 不应再输出 token 用量");
  assert.ok(!html.includes("估算 $"), "PDF 不应再输出估算花费");
  assert.ok(!html.includes("不代表官方阅卷结果"), "PDF 不应再输出免责说明");
});

/* ---------- 五维评分表 ---------- */

test("PDF：五维评分表有五行，列头含「满分」「得分」，一行一个维度", () => {
  const html = render("student", [makeSub()]);
  const tbl = tableHTML(html, "pdf-dims-tbl");
  assert.ok(tbl, "应渲染五维评分表");

  assert.match(html, /<h4><span class="n">01<\/span>五维评分<\/h4>/);
  assert.match(tbl, /<th>维度<\/th><th class="num">满分<\/th><th class="num">得分<\/th><th>证据与结论说明<\/th>/);

  const rows = bodyRows(html, "pdf-dims-tbl");
  assert.equal(rows.length, 5, "五维评分表应恰好五行");

  const dims = [
    ["内容与任务完成度", "6", "6"],
    ["逻辑与结构", "4", "3"],
    ["语法准确", "5", "4"],
    ["词汇与表达", "3", "2"],
    ["标点清晰规范", "2", "2"]
  ];
  rows.forEach((row, i) => {
    const cells = Array.from(row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)).map((m) => m[1]);
    assert.equal(cells.length, 4, "每行应为 维度 / 满分 / 得分 / 说明 四列");
    assert.equal(cells[0], dims[i][0], "维度名应与 rubric 一致");
    assert.equal(cells[1], dims[i][1], "满分列应与 rubric 一致");
    assert.ok(cells[2].includes(dims[i][2]), "得分列应为 " + dims[i][2]);
    assert.ok(cells[3].trim().length > 0, "证据与结论说明不应为空");
  });

  assert.match(rows[0], /三点都覆盖。/);
  assert.match(rows[4], /标点规范。/);
});

test("PDF：五维分数缺失时表格仍五行并按 0 分显示，说明缺失时回退结论句", () => {
  const html = render("student", [makeSub({ scores: { content: 6 }, evidence: {} })]);
  const rows = bodyRows(html, "pdf-dims-tbl");
  assert.equal(rows.length, 5, "缺分数也要保持五行");

  const cells = rows.map((row) => Array.from(row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)).map((m) => m[1]));
  assert.ok(cells[0][2].includes("6"));
  ["1", "2", "3", "4"].forEach((i) => assert.ok(cells[Number(i)][2].includes("0"), "缺失维度按 0 分显示"));
  cells.forEach((c) => assert.ok(c[3].trim().length > 0, "证据缺失时应回退一句结论，不留空单元格"));
});

/* ---------- 03 原文标注（含详细编号说明） ---------- */

test("PDF：02 原文标注的圈号与编号说明一一对应", () => {
  const html = render("student", [makeSub()]);
  const sec = section(html, "02</span>原文标注");

  const marked = Array.from(sec.matchAll(/<span class="an-no[^"]*">([①②③④⑤⑥⑦⑧⑨⑩])<\/span>/g)).map((m) => m[1]);
  const notes = Array.from(sec.matchAll(/<li class="pdf-note"><span class="no">([①②③④⑤⑥⑦⑧⑨⑩])<\/span>/g)).map(
    (m) => m[1]
  );

  assert.deepEqual(marked, ["①", "②"], "原文里应有两处带圈号的标注");
  assert.deepEqual(notes, marked, "编号说明应与原文圈号一一对应、数量一致");
});

test("PDF：编号说明包含 类型 · 问题 · 改为 · 原因，原问题清单信息不丢", () => {
  const html = render("student", [makeSub()]);
  const sec = section(html, "02</span>原文标注");

  /* 类型 / 问题（原文片段）/ 改为。 */
  assert.match(sec, /<b>词汇·拼写<\/b><span class="pdf-note-from">possess<\/span>/);
  assert.match(sec, /<span class="pdf-note-fix">possesses<\/span>/);
  assert.match(sec, /<b>语法·非谓语一致<\/b>/);
  assert.match(sec, /to wonder beyond the barriers of space and to seek/);

  /* 原因：批注说明与原问题清单的 why 都要在，不能因为合并而丢。 */
  assert.match(sec, /原因：主语是第三人称单数，动词要用单三形式。/);
  assert.match(sec, /主语 This is why I 后的谓语要与 I 一致。/);
  assert.match(sec, /and 连接的两个成分应保持同一形式。/);
  assert.match(sec, /and 并列的成分形式要一致。/);
});

test("PDF：issues 中没在原文标号的条目进「清单补充」，信息不丢", () => {
  const html = render(
    "student",
    [
      makeSub({
        issues: [
          makeSub().issues[0],
          { orig: "brand new world", ty: "词汇·搭配", fix: "uncharted world", why: "用更具体的词替换。" }
        ]
      })
    ]
  );
  const sec = section(html, "02</span>原文标注");

  assert.match(sec, /清单补充（原文未标号）/);
  assert.match(sec, /词汇·搭配 · brand new world/);
  assert.match(sec, /→ uncharted world/);
  assert.match(sec, /原因：用更具体的词替换。/);
  assert.ok(!html.includes("重点问题清单"), "补充条目也不应另起问题清单小节");
});

/* ---------- 替换升级 ---------- */

test("PDF：替换升级独立成节（在最后），含「·升级」类型且保留原文 / 改后 / 释义", () => {
  const html = render("student", [makeSub()]);
  const sec = section(html, "03</span>替换升级");

  assert.match(sec, /原文片段/);
  assert.match(sec, /类型/);
  assert.match(sec, /改后表达/);
  assert.match(sec, /中文释义/);

  const rows = bodyRows(html, "pdf-upg-tbl");
  assert.equal(rows.length, 2, "两条 upgrades 应各占一行");

  assert.match(sec, /词汇·升级/, "单词/短语应标词汇·升级");
  assert.match(sec, /句式·升级/, "较长结构应标句式·升级");
  assert.ok(sec.includes("brand new world"));
  assert.ok(sec.includes("uncharted world"));
  assert.ok(sec.includes("未知的世界"));
  assert.ok(sec.includes("a dream of exploring"));
  assert.ok(sec.includes("探索的梦想"));

  /* 替换升级排在全文最后一块。 */
  assert.ok(html.indexOf("02</span>原文标注") < html.indexOf("03</span>替换升级"));
  assert.ok(html.indexOf("03</span>替换升级") < html.indexOf("</article>"));
});

test("PDF：没有 upgrades 时不输出空的替换升级", () => {
  const html = render("student", [makeSub({ upgrades: [] })]);

  assert.ok(!html.includes("替换升级"), "无 upgrades 时不应出现空标题");
  assert.ok(!tableHTML(html, "pdf-upg-tbl"), "无 upgrades 时不应渲染空表格");
  assert.match(html, /02<\/span>原文标注/, "原文标注不受影响");
});

/* ---------- 班级 PDF ---------- */

test("班级 PDF：封面保留名单摘要，正文每份都是「分数头 → 五维评分 → 原文标注 → 替换升级」", () => {
  const html = render("class", [makeSub(), makeSub({ name: "李雷", no: "009", status: "done" })]);

  assert.match(html, /全班作文批改报告/);
  assert.match(html, /名单/);
  assert.match(html, /戴欣怡/);

  assert.equal((html.match(/五维评分/g) || []).length, 2, "两名学生各有一张五维评分表");
  assert.equal((html.match(/原文标注/g) || []).length, 2);
  assert.equal((html.match(/替换升级/g) || []).length, 2);

  assert.ok(!html.includes("综合评价"), "班级 PDF 也不应再出现综合评价");
  assert.ok(!html.includes("值得积累"), "班级 PDF 也不应再出现值得积累");
  assert.ok(!html.includes("教研摘要"), "班级 PDF 封面也不应再出现教研摘要");
  assert.ok(!html.includes('class="rfoot"'), "班级 PDF 也不应输出页脚");
});

test("pdfCoverHTML：班级封面只留名单摘要，不再输出教研摘要", () => {
  const win = loadEngine();
  setAssignment(win);
  const html = win.Engine.pdfCoverHTML([makeSub()]);

  assert.match(html, /全班作文批改报告/);
  assert.match(html, /名单/);
  assert.ok(!html.includes("教研摘要"));
});

/* ---------- 网页版保持原样 ---------- */

test("网页版报告仍保留六段式：综合评价 / 五维评分 / 替换升级 / 针对性练习 / 值得积累", () => {
  const win = loadEngine();
  setAssignment(win);
  const html = win.Engine.reportHTML(makeSub());

  assert.match(html, /01<\/span>综合评价/);
  assert.match(html, /02<\/span>五维评分/);
  assert.match(html, /03<\/span>原文批注/);
  assert.match(html, /05<\/span>值得积累/);
  assert.match(html, /替换升级/);
  assert.match(html, /06<\/span>针对性练习/);
  assert.match(html, /class="rfoot"/, "网页版报告的页脚保持不变");
  assert.match(html, /不代表官方阅卷结果/);
});
