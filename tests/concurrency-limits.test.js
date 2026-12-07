"use strict";

/**
 * 并行批改并发规则的契约测试（public/assets/limits.js）。
 *
 * 覆盖：
 * 1. 阈值边界：20 不警告、21 警告、100 不额外、101 警告、2500 不报错、2501 报错；
 * 2. DeepSeek 官方 API 判定：api.deepseek.com、其子域、其他域名、preset 为 deepseek；
 * 3. 规则叠加与错误优先（2500 以上且官方只报错，不重复堆叠警告）；
 * 4. 内部安全上限：worker 数不超过 2500，超出的份排队；
 * 5. 浏览器端导出（window.DESK_LIMITS）可用，且 index.html 在 app.js 之前加载它。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const LIMITS = require("../public/assets/limits");

const ROOT = path.join(__dirname, "..");
const PROVIDER = "https://opencode.ai/zen/go/v1";
const OFFICIAL = "https://api.deepseek.com";
const MSG = LIMITS.MSG;

function state(value, baseUrl, preset) {
  return LIMITS.gradeConcState({ value, baseUrl, preset });
}
function texts(st) {
  return st.notices.map(function (n) { return n.text; });
}

test("阈值 20：等于 20 不警告，21 提示服务商并发限制", function () {
  var at20 = state(20, PROVIDER, "custom");
  assert.equal(at20.level, "ok");
  assert.equal(at20.notices.length, 0);

  var at21 = state(21, PROVIDER, "custom");
  assert.equal(at21.level, "warn");
  assert.equal(at21.notices.length, 1);
  assert.equal(at21.notices[0].level, "warn");
  assert.equal(at21.notices[0].text, "这样的设置可能会触发某些模型提供商的并发限制。");
});

test("阈值 20 只针对非官方地址：官方 API 21 不提示", function () {
  var st = state(21, OFFICIAL, "deepseek");
  assert.equal(st.level, "ok");
  assert.equal(st.notices.length, 0);
});

test("阈值 100：等于 100 不额外提示，101 追加「巨大并发」警告", function () {
  var at100 = state(100, PROVIDER, "custom");
  assert.equal(at100.level, "warn");
  assert.equal(at100.notices.length, 1);
  assert.equal(at100.notices[0].text, MSG.provider);
  assert.ok(!texts(at100).includes(MSG.huge));

  var deepseek100 = state(100, OFFICIAL, "deepseek");
  assert.equal(deepseek100.level, "ok");
  assert.equal(deepseek100.notices.length, 0);

  var at101 = state(101, PROVIDER, "custom");
  assert.equal(at101.notices.length, 2);
  assert.ok(texts(at101).includes(MSG.provider));
  assert.ok(texts(at101).includes(MSG.huge));

  var deepseek101 = state(101, OFFICIAL, "deepseek");
  assert.equal(deepseek101.notices.length, 1);
  assert.equal(deepseek101.notices[0].text, MSG.huge);
});

test("阈值 2500：等于 2500 不报错，2501 且官方报错并阻止保存", function () {
  var at2500 = state(2500, OFFICIAL, "deepseek");
  assert.equal(at2500.level, "warn");
  assert.equal(at2500.blocked, false);
  assert.ok(!texts(at2500).includes(MSG.official));
  assert.ok(texts(at2500).includes(MSG.huge));

  var at2501 = state(2501, OFFICIAL, "deepseek");
  assert.equal(at2501.level, "error");
  assert.equal(at2501.blocked, true);
  assert.equal(at2501.notices.length, 1);
  assert.equal(at2501.notices[0].level, "error");
  assert.equal(at2501.notices[0].text, "超过了官方模型并发数限制。");
});

test("2501 但非官方地址：只保留警告，不阻止保存", function () {
  var st = state(2501, PROVIDER, "custom");
  assert.equal(st.level, "warn");
  assert.equal(st.blocked, false);
  assert.ok(texts(st).includes(MSG.provider));
  assert.ok(texts(st).includes(MSG.huge));
  assert.ok(!texts(st).includes(MSG.official));
});

test("DeepSeek 官方判定：主机名 api.deepseek.com 及其子域", function () {
  assert.equal(LIMITS.isDeepSeekOfficial("https://api.deepseek.com", "custom"), true);
  assert.equal(LIMITS.isDeepSeekOfficial("https://api.deepseek.com/v1", "custom"), true);
  assert.equal(LIMITS.isDeepSeekOfficial("https://api.deepseek.com:443/v1/", "custom"), true);
  assert.equal(LIMITS.isDeepSeekOfficial("https://API.DEEPSEEK.COM/v1", "custom"), true);
  assert.equal(LIMITS.isDeepSeekOfficial("https://eu.api.deepseek.com/v1", "custom"), true);
  assert.equal(LIMITS.isDeepSeekOfficial("https://api.deepseek.com.cn/v1", "custom"), false);
  assert.equal(LIMITS.isDeepSeekOfficial("https://notapi.deepseek.com/v1", "custom"), false);
  assert.equal(LIMITS.isDeepSeekOfficial("https://api.deepseek.com.example.com", "custom"), false);
  assert.equal(LIMITS.isDeepSeekOfficial("https://openrouter.ai/api/v1", "custom"), false);
  assert.equal(LIMITS.isDeepSeekOfficial("http://127.0.0.1:11434/v1", "custom"), false);
  assert.equal(LIMITS.isDeepSeekOfficial("", "custom"), false);
  assert.equal(LIMITS.isDeepSeekOfficial("", ""), false);
});

test("DeepSeek 官方判定：preset 为 deepseek 时即使地址不同也算官方", function () {
  assert.equal(LIMITS.isDeepSeekOfficial("https://openrouter.ai/api/v1", "deepseek"), true);
  assert.equal(LIMITS.isDeepSeekOfficial("", "deepseek"), true);
  assert.equal(LIMITS.isDeepSeekOfficial(PROVIDER, "opencode-go"), false);
  assert.equal(state(3000, PROVIDER, "deepseek").blocked, true);
});

test("内部安全上限：worker 数最多 2500，低于 1 视为 1", function () {
  assert.equal(LIMITS.SAFETY_MAX, 2500);
  assert.equal(LIMITS.workerCount(3000), 2500);
  assert.equal(LIMITS.workerCount(2500), 2500);
  assert.equal(LIMITS.workerCount(150), 150);
  assert.equal(LIMITS.workerCount("80"), 80);
  assert.equal(LIMITS.workerCount(0), 1);
  assert.equal(LIMITS.workerCount(-5), 1);
  assert.equal(LIMITS.workerCount("abc"), 1);
});

test("文案与设置页、帮助文档保持一致", function () {
  assert.equal(MSG.provider, "这样的设置可能会触发某些模型提供商的并发限制。");
  assert.equal(MSG.huge, "你真的需要如此巨大的并发数吗？由于未经过测试，在此并发数下的批改可能不稳定。");
  assert.equal(MSG.official, "超过了官方模型并发数限制。");

  var HELP = require("../public/assets/help");
  var grading = HELP.SECTIONS.filter(function (s) { return s.slug === "grading"; })[0];
  assert.ok(grading);
  var gradingText = JSON.stringify(grading);
  assert.ok(gradingText.includes("并行批改没有硬性上限"));
  assert.ok(gradingText.includes("可填 1 及以上"));
  assert.ok(!gradingText.includes("1–20"));
});

test("浏览器侧：window.DESK_LIMITS 可导出同一份规则，且先于 app.js 加载", function () {
  var code = fs.readFileSync(path.join(ROOT, "public/assets/limits.js"), "utf8");
  var sandbox = {};
  sandbox.globalThis = sandbox;
  sandbox.URL = URL;
  vm.runInNewContext(code, sandbox);
  var B = sandbox.DESK_LIMITS;
  assert.ok(B);
  assert.equal(B.gradeConcState({ value: 2501, baseUrl: OFFICIAL, preset: "deepseek" }).blocked, true);
  assert.equal(B.gradeConcState({ value: 150, baseUrl: PROVIDER, preset: "custom" }).notices.length, 2);
  assert.equal(B.workerCount(9999), 2500);

  var html = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  var limitsAt = html.indexOf("assets/limits.js");
  var appAt = html.indexOf("assets/app.js");
  var batchAt = html.indexOf("assets/views/batch.js");
  assert.ok(limitsAt > 0 && appAt > 0 && batchAt > 0);
  assert.ok(limitsAt < appAt, "limits.js 必须在 app.js 之前加载");
  assert.ok(limitsAt < batchAt, "limits.js 必须在 views/batch.js 之前加载");
  /* 版本号只取 app.js 的当前值，避免每次 cache-busting 都要改测试。 */
  var version = (html.match(/assets\/app\.js\?v=([\w-]+)/) || [])[1];
  assert.ok(version, "app.js 必须带 ?v= 版本号");
  assert.ok(html.includes("assets/limits.js?v=" + version), "limits.js 应使用与 app.js 相同的版本号");
  assert.ok(!html.includes("?v=20261209e"));
});
