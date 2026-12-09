"use strict";

/**
 * 「上传数量上限」契约测试。
 *
 * 覆盖：
 * 1. 图片 / 文本文件都不再有 30 张、6 份的硬上限（源码里不再计算 room、不再截断）；
 * 2. 超过 50 张/份的软提示存在，且判定是纯函数：
 *    49 / 50 不提示、51 提示；已经提示过就不再提示；
 * 3. 图片与文本共用同一阈值，文案分别给「张」与「份」；
 * 4. help.js 已改成「没有硬上限，建议分批」，不再出现旧上限文案；
 * 5. index.html 的 upload-limits.js 先于 app.js 加载，版本号统一为 20261209q。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const UPLOAD = require("../public/assets/upload-limits");
const ROOT = path.join(__dirname, "..");

function readAsset(name) {
  return fs.readFileSync(path.join(ROOT, "public/assets", name), "utf8");
}

test("软提示阈值：49 / 50 不提示，51 提示", function () {
  assert.equal(UPLOAD.BULK_WARN_AT, 50);
  assert.equal(UPLOAD.shouldWarnBulk(49), false);
  assert.equal(UPLOAD.shouldWarnBulk(50), false);
  assert.equal(UPLOAD.shouldWarnBulk(51), true);
  assert.equal(UPLOAD.shouldWarnBulk(60), true);
  assert.equal(UPLOAD.shouldWarnBulk(0), false);
  assert.equal(UPLOAD.shouldWarnBulk("60"), true);
  assert.equal(UPLOAD.shouldWarnBulk(undefined), false);
  assert.equal(UPLOAD.shouldWarnBulk("abc"), false);
});

test("只提示一次：alreadyWarned 为真时不再提示", function () {
  assert.equal(UPLOAD.shouldWarnBulk(60, false), true);
  assert.equal(UPLOAD.shouldWarnBulk(60, true), false);
  assert.equal(UPLOAD.shouldWarnBulk(51, 1), false);
  assert.equal(UPLOAD.shouldWarnBulk(50, false), false);
});

test("文案：图片说「张」，文本文件说「份」，阈值都写明 50", function () {
  assert.equal(UPLOAD.messageFor("image"), "一次上传超过 50 张，识别和页面会明显变慢，建议分批");
  assert.equal(UPLOAD.messageFor("text"), "一次上传超过 50 份，加入和页面会明显变慢，建议分批");
  assert.equal(UPLOAD.messageFor("unknown"), UPLOAD.MSG.image);
  assert.ok(UPLOAD.MSG.image.includes("50"));
  assert.ok(UPLOAD.MSG.text.includes("50"));
});

test("浏览器侧：window.DESK_UPLOAD_LIMITS 导出同一份规则", function () {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readAsset("upload-limits.js"), sandbox);
  const B = sandbox.DESK_UPLOAD_LIMITS;
  assert.ok(B);
  assert.equal(B.shouldWarnBulk(50), false);
  assert.equal(B.shouldWarnBulk(51), true);
  assert.equal(B.shouldWarnBulk(80, true), false);
  assert.equal(B.messageFor("text").includes("50 份"), true);
});

test("app.js：图片与文本都不再截断，只保留软提示", function () {
  const app = readAsset("app.js");
  assert.ok(!app.includes("30 - S.upImages.length"), "不应再计算图片可用张数");
  assert.ok(!app.includes("6 - S.upFiles.length"), "不应再计算文本可用份数");
  assert.ok(!app.includes("一次最多 30 张"), "不应再出现 30 张上限文案");
  assert.ok(!app.includes("一次最多 6 份"), "不应再出现 6 份上限文案");
  assert.ok(!app.includes("files = files.slice(0, room)"), "不应再截断图片");
  assert.ok(!app.includes(".slice(0, 6 - S.upFiles.length)"), "不应再截断文本文件");

  /* readImages 保留原有格式/大小校验路径（compressImage 三档压缩），只是不再限数量。 */
  assert.ok(app.includes("compressImage(files[i], 1600)"));
  assert.ok(app.includes("compressImage(files[i], 1200)"));
  assert.ok(app.includes("compressImage(files[i], 640)"));

  assert.ok(app.includes('warnBulkUpload("image", S.upImages.length + files.length)'));
  assert.ok(app.includes('warnBulkUpload("text", S.upFiles.length + files.length)'));
  /* 同一次上传只提示一次：先查 alreadyWarned，再置位。 */
  assert.ok(app.includes("shouldWarnBulk(total, !!S.bulkWarned[kind])"));
  assert.ok(app.includes("S.bulkWarned[kind] = true"));
  assert.ok(app.includes('toast(UPLOAD_LIMITS.messageFor(kind), "", { type: "warn" })'));

  /* 图片处理里只剩「读取失败」这一种 error toast，不再有截取提示。 */
  assert.equal((app.match(/一次上传超过 50 张/g) || []).length, 0, "文案在 upload-limits.js，不在 app.js 重复");
});

test("导入弹窗每次打开都重置「已提示」标记", function () {
  const batch = readAsset("views/batch.js");
  assert.ok(batch.includes("S.bulkWarned = {}"));
});

test("help.js：上限文案已更新，旧文案不再出现", function () {
  const HELP = require("../public/assets/help");
  const upload = HELP.SECTIONS.filter(function (s) { return s.slug === "upload"; })[0];
  assert.ok(upload);
  const text = JSON.stringify(upload);
  assert.ok(!text.includes("一次最多 30 张"));
  assert.ok(!text.includes("一次最多 6 份"));
  assert.ok(text.includes("数量没有硬上限"));
  assert.ok(text.includes("张数很多时建议分批，识别和页面会变慢"));
  assert.ok(text.includes("文本文件可以一次选多份，没有硬上限"));
  assert.ok(text.includes("粘贴文本要先填学生姓名"));
});

test("index.html：版本号统一为 20261209q，upload-limits.js 先于 app.js 加载", function () {
  const html = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  assert.ok(!html.includes("?v=20261209p"));
  assert.ok(html.includes("?v=20261209q"));
  const versions = html.match(/assets\/[\w/-]+\.js\?v=([\w-]+)/g) || [];
  const bad = versions.filter(function (s) { return !s.endsWith("?v=20261209q"); });
  assert.deepEqual(bad, [], "所有脚本应使用同一版本号");

  const uploadAt = html.indexOf("assets/upload-limits.js");
  const appAt = html.indexOf("assets/app.js");
  assert.ok(uploadAt > 0, "index.html 必须加载 upload-limits.js");
  assert.ok(uploadAt < appAt, "upload-limits.js 必须在 app.js 之前加载");
});
