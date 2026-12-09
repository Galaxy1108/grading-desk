"use strict";

/**
 * PDF 的 spawn 重试判定测试（node:test，零依赖）。
 *
 * 背景：handlePdf 里原本写的是
 *     const transientSpawn = e && e.code === "EPERM" && !Number.isFinite(e.errno);
 * 但 Node 的 spawn 错误 errno 是有限负数（实测 EACCES 为 errno=-13、syscall="spawn …"，
 * EPERM 为 errno=-1），所以 `!Number.isFinite(e.errno)` 永远为 false，
 * 重试分支与 SPAWN_DENIED 友好提示都是死代码。
 *
 * 修复：判定改成按 syscall 判断，并抽到 lib/spawn.js（纯函数，便于单测）：
 *   (code === "EPERM" || code === "EACCES") && /^spawn/.test(syscall)
 *
 * 覆盖：
 *   - 真实形态的 spawn EPERM / EACCES（errno 为有限负数）判为 true
 *   - 非 spawn 阶段（read 等）、其它 errno（ENOENT）、空值判为 false
 *   - server.js 确实用上了这个判定，且不再有 !Number.isFinite(e.errno) 那种死代码
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { isSpawnDeniedError } = require("../lib/spawn");

const REPO = path.join(__dirname, "..");

/* ---------- 判定函数 ---------- */

test("spawn 判定：EPERM + errno=-1 + syscall=spawn 判为 true（真实形态）", () => {
  // 实测 Windows 受限沙箱里的对象形态：errno 是有限负数，不是「未设置」。
  assert.equal(isSpawnDeniedError({ code: "EPERM", errno: -1, syscall: "spawn /x" }), true);
});

test("spawn 判定：EACCES + errno=-13 + syscall=spawn … 判为 true（实测 Linux 形态）", () => {
  const err = new Error("spawn /usr/bin/chromium EACCES");
  err.code = "EACCES";
  err.errno = -13;
  err.syscall = "spawn /usr/bin/chromium";
  assert.equal(isSpawnDeniedError(err), true);
});

test("spawn 判定：syscall 不是 spawn 阶段时判为 false", () => {
  assert.equal(isSpawnDeniedError({ code: "EPERM", syscall: "read" }), false);
  assert.equal(isSpawnDeniedError({ code: "EACCES", errno: -13, syscall: "open" }), false);
});

test("spawn 判定：其它错误码 / 空值判为 false，不会误伤浏览器自己退出", () => {
  assert.equal(isSpawnDeniedError({ code: "ENOENT", errno: -2, syscall: "spawn /x" }), false);
  assert.equal(isSpawnDeniedError({ code: 1, syscall: "spawn /x" }), false);      // 退出码 1
  assert.equal(isSpawnDeniedError({ signal: "SIGKILL" }), false);
  assert.equal(isSpawnDeniedError(null), false);
  assert.equal(isSpawnDeniedError(undefined), false);
});

test("spawn 判定：spawnSync 也属于 spawn 阶段", () => {
  assert.equal(isSpawnDeniedError({ code: "EPERM", errno: -1, syscall: "spawnSync" }), true);
});

/* ---------- 接线检查：server.js 用的是同一份判定 ---------- */

test("server.js：handlePdf 用 isSpawnDeniedError 判定，没有把 errno 当条件", () => {
  const src = fs.readFileSync(path.join(REPO, "server.js"), "utf8");
  assert.match(src, /const transientSpawn\s*=\s*isSpawnDeniedError\(e\);/);
  // 老写法的关键片段不能出现在任何赋值里（注释里提到不算）。
  assert.ok(!/transientSpawn\s*=[^\n]*Number\.isFinite/.test(src), "不该再用 errno 判定");
  assert.ok(!/transientSpawn\s*=[^\n]*e\.errno/.test(src), "不该再用 errno 判定");
  // 重试与友好提示都基于同一个变量。
  assert.match(src, /if \(transientSpawn && attempt < 3\)/);
  assert.match(src, /err\.code = "SPAWN_DENIED";/);
});
