"use strict";

/**
 * lib/auth.js 会话表（createSessionStore）与 server.js 接线测试（node:test，零依赖）。
 *
 * 纯内存 + 假时钟，不读写仓库 data/ 下任何文件，也不需要启动 HTTP 服务。
 * 覆盖：创建/读取、过期判定、注销、定期清扫（unref 定时器）、只读计数、
 * 默认 TTL 与自定义 TTL，以及 server.js 确实在用共享会话表并启动清扫器。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const AUTH = require("../lib/auth");

const SERVER_SOURCE = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

/** 每个测试都拿到独立的表与独立的自增 id，互不影响。 */
function makeStore(options) {
  let clock = 0;
  let seq = 0;
  const store = AUTH.createSessionStore(Object.assign({
    ttlMs: 1000,
    now: () => clock,
    newId: () => "sid-" + (++seq)
  }, options || {}));
  return {
    store,
    advance(ms) { clock += ms; },
    setClock(value) { clock = value; },
    now() { return clock; }
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ---------- 基本行为 ---------- */

test("create / get：能读回同一个会话，count 只统计在线会话", () => {
  const { store } = makeStore();
  const sid = store.create("teacher");
  assert.equal(sid, "sid-1");
  assert.deepEqual(store.get(sid), { username: "teacher", exp: 1000 });
  assert.equal(store.count(), 1);
  assert.equal(store.get("not-exist"), null);
  assert.equal(store.get(undefined), null);
});

test("同一账号开多个会话时按会话计数，不按用户去重", () => {
  const { store } = makeStore();
  store.create("teacher");
  store.create("teacher");
  store.create("other");
  assert.equal(store.count(), 3);
  assert.equal(store.sessions.size, 3);
});

test("get：过期会话返回 null 并顺手删除", () => {
  const { store, advance } = makeStore();
  const sid = store.create("teacher");
  advance(1000); // exp == now，边界仍有效（与历史实现一致）
  assert.equal(store.get(sid).username, "teacher");
  advance(1);
  assert.equal(store.get(sid), null);
  assert.equal(store.sessions.size, 0);
});

test("prune：只删除过期会话，返回删除数量，未过期的保留", () => {
  const { store, advance } = makeStore();
  store.create("old");
  advance(600);
  store.create("fresh");
  advance(500); // old 已过期（exp=1000 < 1100），fresh 未过期（exp=1600）
  assert.equal(store.prune(), 1);
  assert.equal(store.count(), 1);
  assert.equal(store.sessions.size, 1);
  assert.equal(store.prune(), 0); // 再扫一次没有可删的
});

test("prune(at)：可以显式传入时间，便于测试与批量清理", () => {
  const { store } = makeStore();
  store.create("teacher");
  assert.equal(store.prune(999), 0);
  assert.equal(store.prune(1001), 1);
});

test("count：只读，不会删除过期会话", () => {
  const { store, advance } = makeStore();
  store.create("teacher");
  advance(5000);
  assert.equal(store.count(), 0);
  assert.equal(store.sessions.size, 1); // 计数不做清理，交给 prune/get
  assert.equal(store.prune(), 1);
  assert.equal(store.sessions.size, 0);
});

test("remove：注销（登出）立即删除会话", () => {
  const { store } = makeStore();
  const sid = store.create("teacher");
  assert.equal(store.remove(sid), true);
  assert.equal(store.get(sid), null);
  assert.equal(store.count(), 0);
  assert.equal(store.remove("not-exist"), false);
  assert.equal(store.remove(undefined), false);
});

test("自定义 newId / ttlMs 生效；默认 TTL 为 72 小时", () => {
  const { store } = makeStore({ newId: () => "fixed", ttlMs: 5000 });
  assert.equal(store.create("teacher"), "fixed");
  assert.equal(store.get("fixed").exp, 5000);
  assert.equal(store.ttlMs, 5000);
  assert.equal(AUTH.createSessionStore().ttlMs, 72 * 3600 * 1000);
  assert.equal(AUTH.SESSION_SWEEP_MS, 10 * 60 * 1000);
});

test("非法/缺失的 ttlMs 回落到默认值，不会产生永不过期的会话", () => {
  const noOpts = AUTH.createSessionStore();
  assert.equal(noOpts.ttlMs, 72 * 3600 * 1000);
  const bad = AUTH.createSessionStore({ ttlMs: -1, newId: () => "x" });
  assert.equal(bad.ttlMs, 72 * 3600 * 1000);
});

/* ---------- 定期清扫（真实定时器） ---------- */

test("start：短间隔定时器会自动清掉过期会话", async () => {
  const store = AUTH.createSessionStore({ ttlMs: 30 });
  try {
    store.create("teacher");
    assert.equal(store.count(), 1);
    store.start(20);
    await sleep(120);
    assert.equal(store.sessions.size, 0);
    assert.equal(store.count(), 0);
  } finally {
    store.stop();
  }
});

test("stop：停掉定时器后不再清扫（登出/测试收尾用）", async () => {
  const store = AUTH.createSessionStore({ ttlMs: 30 });
  try {
    store.create("teacher");
    store.start(20);
    store.stop();
    await sleep(80);
    assert.equal(store.sessions.size, 1); // 没有定时器就不会被删
  } finally {
    store.stop();
  }
});

test("重复 start 不会叠加多个清扫器", async () => {
  const store = AUTH.createSessionStore({ ttlMs: 30 });
  try {
    store.create("teacher");
    store.start(20);
    store.start(20);
    await sleep(100);
    assert.equal(store.sessions.size, 0);
  } finally {
    store.stop();
  }
});

/* ---------- server.js 接线（防止重构时把清扫器或健康检查弄丢） ---------- */

test("server.js 使用共享会话表，并启动 unref 清扫器与 /healthz", () => {
  assert.match(SERVER_SOURCE, /AUTH\.createSessionStore\(\{\s*ttlMs:\s*SESSION_MS\s*\}\)/);
  assert.match(SERVER_SOURCE, /SESSION_STORE\.start\(SESSION_SWEEP_MS\)/);
  assert.match(SERVER_SOURCE, /SESSION_STORE\.count\(\)/);
  assert.match(SERVER_SOURCE, /pathname === "\/healthz"/);
  assert.match(SERVER_SOURCE, /DESK_JOB_RETENTION_DAYS/);
  assert.match(SERVER_SOURCE, /sweepJobs\(/);
});
