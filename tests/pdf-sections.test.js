"use strict";

/**
 * PDF 导出章节构成回归测试（node:test + node:vm，零依赖）。
 *
 * 背景：导出的 PDF 曾直接复用网页版 reportHTML() 的六段式报告（01 综合评价、
 * 02 五维评分、03 原文批注、04 下一步改法、05 值得积累、06 针对性练习）。
 * 产品现在要求 PDF 收紧为三块，且顺序固定：
 *
 *   分数与定档 → 01 五维评分 → 02 原文标注（批注 + 替换升级说明）
 *
 * 其中：
 *   - 分数与定档（总分 / 20、档位、档位区间、定档依据）必须是整份 PDF 的第一块，
 *     标题/姓名等元信息压在它下面一行，不能有内容排在它前面；
 *   - 五维评分表固定五行（维度 / 满分 / 得分 / 证据与结论说明），某一维得分缺失
 *     时按 0 分显示（不整块跳过）；
 *   - 02 原文标注的正文标记直接复用网页报告的 .mk / sup.an：被批注文字的高亮 /
 *     下划线 / 删除线、带细边框的小方块编号、颜色与上标位置全部照抄网页，不写第二套；
 *     下方批注列表允许用打印友好的栅格（编号徽章仍复用 sup.an 外观），
 *     不许出现新的标记样式（如 an-no 蓝框）；
 *   - 替换升级不再独立成节：条目并入 02 的批注列表末尾，编号接着批注往下编，
 *     类型为「词汇 · 升级 / 句式 · 升级」，正文形如「原文片段 → 改后表达」+「原因/释义：…」；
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

test("PDF：分数与定档是整份 PDF 的第一块，其后依次是五维评分 / 原文标注", () => {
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

  const order = ["总分", "五维评分", "原文标注"].map((k) => {
    const i = html.indexOf(k);
    assert.ok(i > 0, "应出现 " + k);
    return i;
  });
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i - 1] < order[i], "章节顺序应为 分数 → 五维评分 → 原文标注");
  }
  assert.ok(!html.includes("03</span>"), "PDF 不应再有第三节");
});

test("PDF：01 综合评价 / 05 值得积累 / 重点问题清单 三个标题都不再出现", () => {
  const html = render("student", [makeSub()]);

  assert.ok(!html.includes("综合评价"), "PDF 不应再包含 01 综合评价");
  assert.ok(!html.includes("值得积累"), "PDF 不应再包含 05 值得积累");
  assert.ok(!html.includes("替换升级"), "替换升级已并入原文标注，不应再有独立标题");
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

/* ---------- 02 原文标注（正文标记复用网页 .mk / sup.an，列表用打印栅格） ---------- */

test("PDF：正文标记与编号直接复用网页报告，不覆盖 sup.an", () => {
  const html = render("student", [makeSub()]);
  const sec = section(html, "02</span>原文标注");
  const css = readAsset("app.css");

  /* 与网页 reportQuote() 同构：.mk + sup.an。 */
  assert.match(sec, /<span class="mk m-del">possess<\/span><sup class="an an--del">1<\/sup>/);
  assert.match(sec, /<span class="mk m-del">to wonder beyond the barriers of space and seeking<\/span><sup class="an an--del">2<\/sup>/);
  assert.match(sec, /<ul class="rnotes pdf-notes"><li class="pdf-note"><sup class="an[^"]*pdf-note-no[^"]*">1<\/sup>/);

  /* 不再出现圈号字符 / an-no / 对网页 sup.an 的覆盖。 */
  assert.ok(!/[①②③④⑤⑥⑦⑧⑨⑩]/.test(sec), "PDF 不应再用圈号字符");
  assert.ok(!sec.includes("an-no"), "PDF 不应再用 an-no 标号");
  assert.ok(!css.includes(".pdf-report sup.an"), "PDF 不应覆盖网页的 sup.an 样式");
  assert.ok(!css.includes(".pdf-report .an-no"), "PDF 不应定义第二套标号样式");
});

test("PDF：正文标记数量 / 类名与网页报告一致", () => {
  const win = loadEngine();
  setAssignment(win);
  const web = win.Engine.reportHTML(makeSub());
  const pdf = win.Engine.pdfHTML("student", [makeSub()]);

  const quoteBits = (html) => ({
    mk: (html.match(/class="mk m-/g) || []).length,
    /* 只数正文里的编号（网页 reportQuote 的 sup.an），不含列表徽章 pdf-note-no。 */
    sup: (html.match(/<sup class="an(?: an--(?:del|q))?">/g) || []).length,
    rnotes: (html.match(/<ul class="rnotes/g) || []).length
  });
  assert.deepEqual(quoteBits(pdf), quoteBits(web), "PDF 与网页报告的正文标记完全同源");

  /* 列表编号徽章复用同一个 sup.an 类，仅追加定位用的 pdf-note-no。 */
  assert.match(pdf, /<sup class="an an--del pdf-note-no">1<\/sup>/);
  assert.match(pdf, /<sup class="an pdf-note-no">3<\/sup>/);
});

test("PDF：原文编号与批注列表编号一一对应，升级条目接着批注编号", () => {
  const html = render("student", [makeSub()]);
  const sec = section(html, "02</span>原文标注");

  const marked = Array.from(sec.matchAll(/<sup class="an(?: an--(?:del|q))?">(\d+)<\/sup>/g)).map((m) => m[1]);
  const notes = Array.from(sec.matchAll(/<li class="pdf-note"><sup class="an[^"]*pdf-note-no[^"]*">(\d+)<\/sup>/g)).map((m) => m[1]);

  assert.deepEqual(marked, ["1", "2"], "原文里应有两处带编号的标注");
  assert.deepEqual(notes, ["1", "2", "3", "4"], "前两条对应批注，升级条目接着编号");
});

test("PDF：编号说明包含 类型 / 说明 / 改为，原问题清单信息不丢", () => {
  const html = render("student", [makeSub()]);
  const sec = section(html, "02</span>原文标注");

  assert.match(sec, /<span class="pdf-note-ty">词汇 · 拼写<\/span>/);
  assert.match(sec, /主语是第三人称单数/);
  assert.match(sec, /改为：<b>possesses<\/b>/);
  assert.match(sec, /<span class="pdf-note-ty">语法 · 非谓语一致<\/span>/);
  assert.match(sec, /to wonder beyond the barriers of space and to seek/);

  /* 批注说明与原问题清单的 why 合并后都要在，不能因为合并而丢。 */
  assert.match(sec, /主语是第三人称单数，动词要用单三形式。/);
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
  assert.match(sec, /<sup class="an pdf-note-no pdf-note-no--plain">·<\/sup><span class="pdf-note-ty">词汇 · 搭配<\/span>/);
  assert.match(sec, /brand new world/);
  assert.match(sec, /uncharted world/);
  assert.match(sec, /用更具体的词替换。/);
  assert.ok(!html.includes("重点问题清单"), "补充条目也不应另起问题清单小节");
});

/* ---------- 替换升级 ---------- */

test("PDF：替换升级并入原文标注列表末尾，编号接着批注往下编，含「词汇 · 升级 / 句式 · 升级」", () => {
  const html = render("student", [makeSub()]);
  const sec = section(html, "02</span>原文标注");

  assert.ok(!html.includes("替换升级"), "升级条目不应再独立成节");
  assert.ok(!html.includes("03</span>"));

  const items = Array.from(
    sec.matchAll(/<li class="pdf-note"><sup class="an[^"]*">(\d+)<\/sup><span class="pdf-note-ty">([^<]*)<\/span><div class="pdf-note-main">([\s\S]*?)<\/div><\/li>/g)
  ).map((m) => ({ no: m[1], ty: m[2], body: m[3] }));

  assert.equal(items.length, 4, "两条批注 + 两条升级，共四条编号说明");
  assert.deepEqual(items.map((x) => x.no), ["1", "2", "3", "4"]);

  const up = items.slice(2);
  assert.ok(up[0].ty.includes("词汇 · 升级"), "单词/短语应标词汇 · 升级");
  assert.ok(up[1].ty.includes("句式 · 升级"), "较长结构应标句式 · 升级");

  /* 与网页升级条目同款写法：原文删除线 → 改后加粗 + 弱化释义。 */
  assert.ok(up.some((x) => x.body.includes('<s class="muted">brand new world</s> → <b>uncharted world</b>')));
  assert.ok(up.some((x) => x.body.includes('<s class="muted">a dream to wonder</s> → <b>a dream of exploring</b>')));
  assert.ok(up.some((x) => x.body.includes("原因/释义：未知的世界")));
  assert.ok(up.some((x) => x.body.includes("原因/释义：探索的梦想")));

  /* 升级条目排在全部批注之后，不在中间插队。 */
  assert.ok(sec.indexOf("possess") < sec.indexOf("brand new world"));
  assert.ok(sec.indexOf("brand new world") < sec.indexOf("</ul>"));

  /* 原文标注是最后一节。 */
  assert.ok(html.indexOf("02</span>原文标注") < html.indexOf("</article>"));
});

test("PDF：没有 upgrades 时原文标注列表只保留批注，不输出空标题/空条目", () => {
  const html = render("student", [makeSub({ upgrades: [] })]);
  const sec = section(html, "02</span>原文标注");

  assert.ok(!html.includes("替换升级"), "无 upgrades 时不应出现空标题");
  assert.match(html, /02<\/span>原文标注/, "原文标注不受影响");
  const notes = Array.from(sec.matchAll(/<li class="pdf-note"><sup class="an[^"]*">\d+<\/sup>/g));
  assert.equal(notes.length, 2, "只有两条批注条目");
});

/* ---------- 班级 PDF ---------- */

test("班级 PDF：封面保留名单摘要，正文每份都是「分数头 → 五维评分 → 原文标注（含升级）」", () => {
  const html = render("class", [makeSub(), makeSub({ name: "李雷", no: "009", status: "done" })]);

  assert.match(html, /全班作文批改报告/);
  assert.match(html, /名单/);
  assert.match(html, /戴欣怡/);

  assert.equal((html.match(/五维评分/g) || []).length, 2, "两名学生各有一张五维评分表");
  assert.equal((html.match(/原文标注/g) || []).length, 2);
  assert.ok(!html.includes("替换升级"), "班级 PDF 也不应再有独立的替换升级节");
  assert.equal((html.match(/词汇 · 升级/g) || []).length, 2, "每份作文的升级条目都在原文标注区");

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
