"use strict";

/**
 * /api/pdf（handlePdf）回归测试（node:test，零依赖）。
 *
 * 背景：handlePdf 曾在 logEvent 里使用未声明的 `started`，导致渲染失败时
 * catch 分支抛 ReferenceError，客户端只能拿到通用的 500「服务器内部错误」，
 * 真实的 Chromium 报错被吞掉（成功路径的 pdf.ok 日志也写不出来）。
 *
 * 测试方式：
 * - 启动真实的 server.js 子进程，数据目录全部指向 os.tmpdir() 下的临时目录，
 *   不读写仓库 data/；
 * - 用 DESK_CHROME_PATH 指向一个假的 chromium（POSIX shell 脚本）注入成功/失败，
 *   不依赖机器上是否装了 Chromium，也不真的跑渲染；
 * - 断言成功时 200 + application/pdf + %PDF- 头，失败时是非通用的 500
 *   （带可诊断信息、不泄露绝对路径），并且服务端 stderr / 日志里不出现 ReferenceError。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

const REPO = path.join(__dirname, "..");
const SERVER = path.join(REPO, "server.js");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "desk-pdf-handler-"));
const CHROME_STUB = path.join(TMP, "fake-chrome.sh");
const PASSWORD = "pdf-handler-test-pass";
const IS_WIN = process.platform === "win32";
const SKIP = IS_WIN ? "假 Chromium 用 POSIX shell 脚本实现，Windows 上跳过" : false;

// 假 Chromium：正常模式把最小 PDF 写到 --print-to-pdf 指定的位置；
// DESK_PDF_STUB_MODE=fail 时报错退出，=empty 时静默退出（不产出文件）。
const STUB_SOURCE = `#!/bin/sh
out=""
for a in "$@"; do
  case "$a" in
    --print-to-pdf=*) out="\${a#--print-to-pdf=}" ;;
  esac
done
[ -n "$out" ] || { echo "fake chrome: missing --print-to-pdf" >&2; exit 3; }
mode="\${DESK_PDF_STUB_MODE:-ok}"
case "$mode" in
  fail) echo "fake chrome: simulated render failure" >&2; exit 1 ;;
  empty) exit 0 ;;
esac
cat > "$out" <<'PDF'
%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>
endobj
trailer
<< /Root 1 0 R >>
%%EOF
PDF
`;
fs.writeFileSync(CHROME_STUB, STUB_SOURCE, { mode: 0o755 });

const HTML = '<!doctype html><html><head><meta charset="utf-8"><title>PDF 测试</title></head><body>'
  + "<h1>PDF 测试</h1><p>" + "这是一段用于 PDF 渲染回归测试的正文，长度需要超过最小限制。".repeat(6) + "</p>"
  + "</body></html>";

const live = new Set();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function connectOnce(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.setTimeout(1000);
    socket.once("connect", () => { socket.destroy(); resolve(); });
    socket.once("timeout", () => { socket.destroy(); reject(new Error("connect timeout")); });
    socket.once("error", (err) => { socket.destroy(); reject(err); });
  });
}

/** 起一个 server.js 子进程；mode 传给假 Chromium。 */
async function startServer(mode) {
  const port = await freePort();
  const runDir = path.join(TMP, "run-" + port);
  fs.mkdirSync(runDir, { recursive: true });
  const env = Object.assign({}, process.env, {
    NODE_ENV: "development",
    PORT: String(port),
    HOST: "127.0.0.1",
    // 全部数据落到临时目录，测试不碰仓库 data/
    DESK_USERS_FILE: path.join(runDir, "users.json"),
    DESK_AI_FILE: path.join(runDir, "ai.json"),
    DESK_DATA_DIR: path.join(runDir, "desk"),
    DESK_ASSET_DIR: path.join(runDir, "assets"),
    DESK_LOG_DIR: path.join(runDir, "logs"),
    DESK_SECRET: "pdf-handler-test-secret",
    DESK_ADMIN_PASSWORD: PASSWORD,
    DESK_ADMIN_NAME: "PDF 测试",
    DESK_CHROME_PATH: CHROME_STUB,
    DESK_PDF_STUB_MODE: mode
  });
  // 不继承外部可能存在的真实模型配置/密钥
  delete env.LLM_API_KEY;
  delete env.LLM_BASE_URL;
  delete env.LLM_MODEL;
  const child = spawn(process.execPath, [SERVER], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
  const errChunks = [];
  child.stderr.on("data", (chunk) => errChunks.push(String(chunk)));
  child.stdout.resume();
  const server = {
    port,
    child,
    runDir,
    stderr: () => errChunks.join("")
  };
  live.add(server);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error("server 启动失败（exit " + child.exitCode + "）：" + server.stderr().slice(0, 500));
    }
    try {
      await connectOnce(port);
      return server;
    } catch (e) {
      await sleep(50);
    }
  }
  throw new Error("等待 server 启动超时：" + server.stderr().slice(0, 500));
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null) { live.delete(server); return; }
  server.child.kill("SIGTERM");
  const exited = once(server.child, "exit").catch(() => null);
  const timed = sleep(3000).then(() => null);
  await Promise.race([exited, timed]);
  if (server.child.exitCode === null) server.child.kill("SIGKILL");
  live.delete(server);
}

async function login(port) {
  const res = await fetch("http://127.0.0.1:" + port + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "teacher", password: PASSWORD })
  });
  assert.equal(res.status, 200, "测试账号登录失败，status " + res.status);
  const all = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")];
  const cookie = String((all && all[0]) || "").split(";")[0];
  assert.match(cookie, /^desk_sid=/, "登录没有返回会话 cookie");
  return cookie;
}

async function postPdf(port, cookie, body, extraHeaders) {
  const res = await fetch("http://127.0.0.1:" + port + "/api/pdf", {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/json", Cookie: cookie }, extraHeaders || {}),
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, buf };
}

/** 等日志落盘（logEvent 是同步追加，这里只防跨进程读取时序）。 */
async function waitForLog(server, needle) {
  const file = path.join(server.runDir, "logs", "server.log");
  const deadline = Date.now() + 3000;
  let text = "";
  while (Date.now() < deadline) {
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { text = ""; }
    if (text.indexOf(needle) >= 0) return text;
    await sleep(50);
  }
  assert.fail("服务端日志里没有出现 " + needle + "（实际：" + text.slice(-500) + "）");
}

function logLine(text, event) {
  return String(text).split("\n").filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch (e) { return null; }
  }).filter((rec) => rec && rec.event === event).pop() || null;
}

process.once("exit", () => {
  for (const server of live) {
    try { server.child.kill("SIGKILL"); } catch (e) { }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
});

/* ---------- 成功路径 ---------- */

test("渲染成功：200 + application/pdf + %PDF- 头，并写入 pdf.ok 日志", { skip: SKIP }, async () => {
  const server = await startServer("ok");
  try {
    const cookie = await login(server.port);
    const { res, buf } = await postPdf(server.port, cookie, { html: HTML, name: "测试报告" });

    assert.equal(res.status, 200);
    assert.match(String(res.headers.get("content-type") || ""), /^application\/pdf/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(String(res.headers.get("content-disposition") || ""), /^attachment; filename="report\.pdf"; filename\*=UTF-8''/);
    assert.ok(buf.length > 0, "PDF 响应体为空");
    assert.equal(buf.subarray(0, 5).toString("latin1"), "%PDF-");

    // started 修好后成功分支才能写出 pdf.ok（修复前这里会抛 ReferenceError）
    const log = await waitForLog(server, '"event":"pdf.ok"');
    const rec = logLine(log, "pdf.ok");
    assert.ok(rec, "pdf.ok 日志记录缺失");
    assert.equal(rec.user, "teacher");
    assert.ok(Number.isFinite(rec.durationMs) && rec.durationMs >= 0, "pdf.ok 缺少 durationMs");
    assert.equal(rec.bytes, buf.length);

    assert.equal(/ReferenceError/.test(server.stderr()), false, "服务端 stderr 出现了 ReferenceError：" + server.stderr());
  } finally {
    await stopServer(server);
  }
});

/* ---------- 失败路径 ---------- */

test("渲染失败：返回可诊断的 500（不是通用错误），且不抛 ReferenceError", { skip: SKIP }, async () => {
  const server = await startServer("fail");
  try {
    const cookie = await login(server.port);
    const { res, buf } = await postPdf(server.port, cookie, { html: HTML, name: "失败报告" });
    const body = JSON.parse(buf.toString("utf8"));

    assert.equal(res.status, 500);
    assert.equal(typeof body.message, "string");
    // 通用错误是「服务器内部错误」；修复后应带渲染器真实原因
    assert.notEqual(body.message, "服务器内部错误");
    assert.match(body.message, /^PDF 生成失败：/);
    assert.match(body.message, /simulated render failure/);
    // 不泄露服务端绝对路径（临时目录、仓库路径、假 chromium 的路径）
    assert.equal(body.message.indexOf(TMP), -1, "响应里泄露了测试临时目录：" + body.message);
    assert.equal(/\/tmp\//.test(body.message), false, "响应里泄露了绝对路径：" + body.message);
    assert.equal(body.message.indexOf(REPO), -1, "响应里泄露了仓库路径：" + body.message);

    // 修复前 catch 里的 logEvent 会抛 ReferenceError，日志写不出来、stderr 会打出堆栈
    const log = await waitForLog(server, '"event":"pdf.error"');
    const rec = logLine(log, "pdf.error");
    assert.ok(rec, "pdf.error 日志记录缺失");
    assert.ok(Number.isFinite(rec.durationMs) && rec.durationMs >= 0, "pdf.error 缺少 durationMs");
    assert.equal(/ReferenceError/.test(server.stderr()), false, "服务端 stderr 出现了 ReferenceError：" + server.stderr());
  } finally {
    await stopServer(server);
  }
});

test("渲染器没有产出文件：仍返回带原因的 500，而不是通用错误", { skip: SKIP }, async () => {
  const server = await startServer("empty");
  try {
    const cookie = await login(server.port);
    const { res, buf } = await postPdf(server.port, cookie, { html: HTML });
    const body = JSON.parse(buf.toString("utf8"));

    assert.equal(res.status, 500);
    assert.match(body.message, /^PDF 生成失败：/);
    assert.match(body.message, /Chromium 没有生成 PDF/);
    assert.equal(/ReferenceError/.test(server.stderr()), false, "服务端 stderr 出现了 ReferenceError：" + server.stderr());
  } finally {
    await stopServer(server);
  }
});

/* ---------- 入口校验 ---------- */

test("入口校验：未登录 401 / 非 POST 405 / 跨站 403 / 坏 JSON 400", { skip: SKIP }, async () => {
  const server = await startServer("ok");
  try {
    const cookie = await login(server.port);
    const base = "http://127.0.0.1:" + server.port + "/api/pdf";

    let res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ html: HTML }) });
    assert.equal(res.status, 401);

    res = await fetch(base, { method: "GET", headers: { Cookie: cookie } });
    assert.equal(res.status, 405);

    res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, Origin: "http://evil.example" }, body: JSON.stringify({ html: HTML }) });
    assert.equal(res.status, 403);

    res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{not json" });
    assert.equal(res.status, 400);

    // 以上都没有触达渲染器：不应有 pdf.ok / pdf.error
    const file = path.join(server.runDir, "logs", "server.log");
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { }
    assert.equal(text.indexOf('"event":"pdf.'), -1, "入口校验请求不应进入渲染分支：" + text);
  } finally {
    await stopServer(server);
  }
});
