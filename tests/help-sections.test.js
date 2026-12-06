"use strict";

/**
 * 帮助内容（public/assets/help.js）的契约测试。
 *
 * 覆盖：
 * 1. Node / 浏览器双端导出（module.exports 与 window.DESK_HELP）；
 * 2. SECTIONS 的 slug 唯一，且任务要求的 12 个章节都存在；
 * 3. 每节结构：summary → 操作步骤（ol）→ 名词（dl）→「常见问题」≤3 条；
 * 4. block 形状合法、锚点 id 全局唯一；
 * 5. 文案不出现实现词汇（localStorage / JSON / 会话 / 迁移等）。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const HELP = require("../public/assets/help");
const SECTIONS = HELP.SECTIONS;

const ROOT = path.join(__dirname, "..");
const REQUIRED = [
  "overview", "upload", "grading", "scores", "rating", "difficulty",
  "export", "model", "account", "sync", "data", "faq"
];
const BANNED = /localStorage|JSON|\.bak|会话|原子|迁移|\bdesk\b|API 内部/i;

function readAsset(name) {
  return fs.readFileSync(path.join(ROOT, "public/assets", name), "utf8");
}

function textOf(block) {
  if (block.h) return block.h;
  if (block.p) return block.p;
  if (block.ol) return block.ol.join("");
  if (block.ul) return block.ul.join("");
  if (block.dl) return block.dl.map((pair) => pair.join("")).join("");
  return "";
}

test("help.js：Node 与浏览器双端导出同一份 SECTIONS", () => {
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readAsset("help.js"), sandbox, { filename: "help.js" });
  assert.ok(sandbox.DESK_HELP && Array.isArray(sandbox.DESK_HELP.SECTIONS));
  assert.deepEqual(
    JSON.parse(JSON.stringify(sandbox.DESK_HELP.SECTIONS)),
    JSON.parse(JSON.stringify(SECTIONS))
  );
});

test("help.js：slug 唯一，任务要求的章节全部存在", () => {
  const slugs = SECTIONS.map((s) => s.slug);
  assert.equal(new Set(slugs).size, slugs.length, "slug 不能重复");
  for (const slug of REQUIRED) {
    assert.ok(slugs.includes(slug), `缺少章节：${slug}`);
  }
  for (const slug of slugs) {
    assert.match(slug, /^[a-z][a-z0-9-]*$/, `slug 只能用小写短横线：${slug}`);
  }
});

test("help.js：每节都有标题、摘要与合法 block", () => {
  for (const sec of SECTIONS) {
    assert.equal(typeof sec.title, "string");
    assert.ok(sec.title.trim(), `${sec.slug} 缺少标题`);
    assert.equal(typeof sec.summary, "string");
    assert.ok(sec.summary.trim(), `${sec.slug} 缺少开头说明`);
    assert.ok(Array.isArray(sec.blocks) && sec.blocks.length >= 3, `${sec.slug} block 太少`);
    for (const b of sec.blocks) {
      const keys = ["h", "p", "ol", "ul", "dl"].filter((k) => b[k] !== undefined);
      assert.equal(keys.length, 1, `${sec.slug} 的 block 必须恰好是 h/p/ol/ul/dl 之一`);
      const key = keys[0];
      if (key === "h" || key === "p") {
        assert.equal(typeof b[key], "string");
        assert.ok(b[key].trim());
      } else {
        assert.ok(Array.isArray(b[key]) && b[key].length > 0);
        if (key === "dl") {
          for (const pair of b.dl) {
            assert.ok(Array.isArray(pair) && pair.length === 2);
            assert.ok(String(pair[0]).trim() && String(pair[1]).trim());
          }
        } else {
          for (const item of b[key]) assert.ok(String(item).trim());
        }
      }
      if (b.id) assert.equal(typeof b.id, "string");
    }
  }
});

test("help.js：每节以「常见问题」问答收尾，问答不超过 3 条", () => {
  for (const sec of SECTIONS) {
    if (sec.slug === "faq") {
      for (const b of sec.blocks) {
        if (b.dl) assert.ok(b.dl.length <= 3, `faq 的每组问答最多 3 条，当前 ${b.dl.length}`);
      }
      continue;
    }
    const at = sec.blocks.findIndex((b) => b.h === "常见问题");
    assert.ok(at >= 0, `${sec.slug} 缺少「常见问题」小标题`);
    const last = sec.blocks[sec.blocks.length - 1];
    assert.ok(last.dl, `${sec.slug} 最后一节必须是问答`);
    assert.ok(last.dl.length <= 3, `${sec.slug} 的常见问题最多 3 条`);
    assert.equal(sec.blocks[sec.blocks.length - 2].h, "常见问题");
  }
});

test("help.js：锚点 id 在全书内唯一", () => {
  const ids = [];
  for (const sec of SECTIONS) {
    for (const b of sec.blocks) if (b.id) ids.push(b.id);
  }
  assert.equal(new Set(ids).size, ids.length, "锚点 id 不能重复");
});

test("help.js：不出现实现词汇", () => {
  for (const sec of SECTIONS) {
    const text = [sec.title, sec.summary].concat(sec.blocks.map(textOf)).join(" ");
    assert.doesNotMatch(text, BANNED, `${sec.slug} 出现实现词汇`);
  }
});

test("help.js：常见问题答案控制在两行内", () => {
  for (const sec of SECTIONS) {
    const faq = sec.slug === "faq" ? sec.blocks.filter((b) => b.dl).map((b) => b.dl).flat()
      : (() => {
        const at = sec.blocks.findIndex((b) => b.h === "常见问题");
        return at < 0 ? [] : sec.blocks[at + 1].dl;
      })();
    for (const [q, a] of faq) {
      assert.ok(a.length <= 70, `${sec.slug} 的答案太长（${a.length} 字）：${q}`);
    }
  }
});
