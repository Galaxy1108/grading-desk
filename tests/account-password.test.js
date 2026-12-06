"use strict";

/**
 * POST /api/account/password（设置 → 账号 → 修改密码）测试（node:test，零依赖）。
 *
 * 覆盖：
 * - 成功改密后新密码可登录、旧密码不可登录；
 * - 当前密码错误返回 403，密码不变；
 * - 新密码不合规返回 400；
 * - 其它会话失效、当前会话保留（HTTP 双 cookie + 会话表 removeOthers 单元测试）；
 * - 并发修改两个账号的密码时 users.json 不丢账号；
 * - 每账号每小时 5 次的限流返回 429；
 * - account.password 日志只记用户名与耗时，不含密码。
 *
 * 数据路径全部通过 DESK_* 环境变量注入 os.tmpdir() 下的临时目录，
 * 并启动真实的 server.js 子进程（临时端口）；测试结束停进程、删临时目录，
 * 不读写仓库 data/ 下的任何真实文件。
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "desk-account-password-"));
const USERS_FILE = path.join(TMP, "users.json");

// lib/auth.js 的 usersPath() 在调用时读取该变量；先写好测试账号再启动子进程。
process.env.DESK_USERS_FILE = USERS_FILE;

const AUTH = require("../lib/auth");

const PASSWORD = "start-pass-123";      // 所有测试账号的初始密码（>= 8）
const NEW_PASSWORD = "changed-pass-456"; // teacher 改后的密码
const ALICE_PASSWORD = "alice-new-pass-1";
const BOB_PASSWORD = "bob-new-pass-12";
const RATE_PASSWORD = "rate-limit-pass-1";

const users = {};
AUTH.createUser(users, "teacher", PASSWORD, "Teacher");
AUTH.createUser(users, "alice", PASSWORD, "Alice");
AUTH.createUser(users, "bob", PASSWORD, "Bob");
AUTH.createUser(users, "ratelimit", PASSWORD, "Rate Limit");
AUTH.saveUsers(users);

const live = new Set();

process.once("exit", () => {
  live.forEach((server) => {
    try { server.child.kill("SIGKILL"); } catch (e) { }
  });
  fs.rmSync(TMP, { recursive: true, force: true });
});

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

async function startServer() {
  const port = await freePort();
  const runDir = path.join(TMP, "run-" + port);
  fs.mkdirSync(runDir, { recursive: true });
  const env = Object.assign({}, process.env, {
    NODE_ENV: "development",
    PORT: String(port),
    HOST: "127.0.0.1",
    DESK_USERS_FILE: USERS_FILE,
    DESK_AI_FILE: path.join(runDir, "ai.json"),
    DESK_DATA_DIR: path.join(runDir, "desk"),
    DESK_ASSET_DIR: path.join(runDir, "assets"),
    DESK_LOG_DIR: path.join(runDir, "logs"),
    DESK_SECRET: "account-password-test-secret"
  });
  // 不继承外部可能存在的真实模型配置/密钥。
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
    logFile: path.join(runDir, "logs", "server.log"),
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

function cookieFrom(res) {
  const all = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")];
  return String((all && all[0]) || "").split(";")[0];
}

async function login(port, username, password) {
  const res = await fetch("http://127.0.0.1:" + port + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, cookie: res.status === 200 ? cookieFrom(res) : "", body };
}

async function me(port, cookie) {
  const res = await fetch("http://127.0.0.1:" + port + "/api/me", { headers: { Cookie: cookie } });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function postPassword(port, cookie, payload) {
  const res = await fetch("http://127.0.0.1:" + port + "/api/account/password", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(payload)
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, headers: res.headers };
}

function readUsers() {
  return JSON.parse(fs.readFileSync(USERS_FILE, "utf8"));
}

/* ---------- 主体 ---------- */

test("POST /api/account/password：改密、会话、限流与并发写 users.json", async (t) => {
  const server = await startServer();
  try {
    await t.test("成功后新密码可登录、旧密码不可登录，当前会话保留", async () => {
      const first = await login(server.port, "teacher", PASSWORD);
      assert.equal(first.status, 200, "初始登录失败：" + JSON.stringify(first.body));
      const second = await login(server.port, "teacher", PASSWORD);
      assert.equal(second.status, 200);
      assert.notEqual(first.cookie, second.cookie, "两次登录应拿到不同 sid");

      const changed = await postPassword(server.port, first.cookie, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD
      });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.equal(changed.body.ok, true);
      assert.ok(changed.body.sessionsDropped >= 1, "至少失效一个其它会话");

      // 当前会话（发请求的这个 cookie）继续可用；另一个 cookie 已失效。
      assert.equal((await me(server.port, first.cookie)).status, 200);
      assert.equal((await me(server.port, second.cookie)).status, 401);

      // 旧密码登录 401，新密码登录 200。
      assert.equal((await login(server.port, "teacher", PASSWORD)).status, 401);
      const relogin = await login(server.port, "teacher", NEW_PASSWORD);
      assert.equal(relogin.status, 200);

      const stored = readUsers();
      assert.equal(AUTH.verify(stored.teacher, NEW_PASSWORD), true);
      assert.equal(AUTH.verify(stored.teacher, PASSWORD), false);
      assert.equal(stored.teacher.name, "Teacher", "显示名应保留");
    });

    await t.test("会话表 removeOthers：只删同账号的其它 sid，不动当前会话与别人", () => {
      let seq = 0;
      const store = AUTH.createSessionStore({
        ttlMs: 1000,
        now: () => 0,
        newId: () => "sid-" + (++seq)
      });
      const keep = store.create("teacher");
      const other = store.create("teacher");
      const stranger = store.create("alice");
      assert.equal(store.removeOthers("teacher", keep), 1);
      assert.deepEqual(store.get(keep), { username: "teacher", exp: 1000 });
      assert.equal(store.get(other), null);
      assert.deepEqual(store.get(stranger), { username: "alice", exp: 1000 });
      assert.equal(store.removeOthers("teacher", keep), 0);
      assert.equal(store.removeOthers("nobody", keep), 0);
      // 没有 keepSid 时等价于「删掉该账号全部会话」。
      const one = store.create("alice");
      assert.equal(store.removeOthers("alice", undefined), 2);
      assert.equal(store.get(one), null);
    });

    await t.test("当前密码错误返回 403，密码不变", async () => {
      const session = await login(server.port, "alice", PASSWORD);
      assert.equal(session.status, 200);
      const bad = await postPassword(server.port, session.cookie, {
        currentPassword: "definitely-wrong",
        newPassword: ALICE_PASSWORD
      });
      assert.equal(bad.status, 403);
      assert.equal(bad.body.message, "当前密码不正确");
      assert.equal((await login(server.port, "alice", PASSWORD)).status, 200, "失败不应改动密码");
    });

    await t.test("新密码不合规 / 缺少字段返回 400，密码不变", async () => {
      const session = await login(server.port, "alice", PASSWORD);
      assert.equal(session.status, 200);
      const short = await postPassword(server.port, session.cookie, {
        currentPassword: PASSWORD,
        newPassword: "short"
      });
      assert.equal(short.status, 400);
      assert.match(short.body.message || "", /8/);

      const empty = await postPassword(server.port, session.cookie, {
        currentPassword: PASSWORD,
        newPassword: ""
      });
      assert.equal(empty.status, 400);

      const noCurrent = await postPassword(server.port, session.cookie, {
        newPassword: "long-enough-pass"
      });
      assert.equal(noCurrent.status, 400);

      assert.equal((await login(server.port, "alice", PASSWORD)).status, 200, "失败不应改动密码");
    });

    await t.test("并发修改两个账号的密码：users.json 不丢账号", async () => {
      const a = await login(server.port, "alice", PASSWORD);
      const b = await login(server.port, "bob", PASSWORD);
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);

      const results = await Promise.all([
        postPassword(server.port, a.cookie, { currentPassword: PASSWORD, newPassword: ALICE_PASSWORD }),
        postPassword(server.port, b.cookie, { currentPassword: PASSWORD, newPassword: BOB_PASSWORD })
      ]);
      results.forEach((r) => assert.equal(r.status, 200, JSON.stringify(r.body)));

      const stored = readUsers();
      ["teacher", "alice", "bob", "ratelimit"].forEach((name) => {
        assert.ok(stored[name], "账号 " + name + " 不应在并发写入中丢失");
      });
      assert.equal(AUTH.verify(stored.alice, ALICE_PASSWORD), true);
      assert.equal(AUTH.verify(stored.alice, PASSWORD), false);
      assert.equal(AUTH.verify(stored.bob, BOB_PASSWORD), true);
      assert.equal(AUTH.verify(stored.bob, PASSWORD), false);
      assert.equal((await login(server.port, "alice", ALICE_PASSWORD)).status, 200);
      assert.equal((await login(server.port, "bob", BOB_PASSWORD)).status, 200);
    });

    await t.test("每账号每小时 5 次：第 6 次返回 429", async () => {
      const session = await login(server.port, "ratelimit", PASSWORD);
      assert.equal(session.status, 200);
      for (let i = 0; i < 5; i++) {
        const res = await postPassword(server.port, session.cookie, {
          currentPassword: "wrong-" + i,
          newPassword: RATE_PASSWORD
        });
        assert.equal(res.status, 403, "第 " + (i + 1) + " 次应是密码错误而不是限流");
      }
      const limited = await postPassword(server.port, session.cookie, {
        currentPassword: PASSWORD,
        newPassword: RATE_PASSWORD
      });
      assert.equal(limited.status, 429);
      assert.ok(Number(limited.headers.get("retry-after")) > 0, "429 应带 Retry-After");
    });

    await t.test("account.password 日志只记用户名与耗时，不含密码", async () => {
      const log = fs.readFileSync(server.logFile, "utf8");
      const lines = log.split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const events = lines.filter((row) => row.event === "account.password");
      assert.ok(events.length >= 2, "每次成功改密都应写 account.password 日志");
      const names = new Set(events.map((row) => row.user));
      ["teacher", "alice", "bob"].forEach((name) => assert.ok(names.has(name), "缺少 " + name + " 的日志"));
      events.forEach((event) => {
        assert.ok(Number(event.durationMs) >= 0);
        assert.equal(Object.prototype.hasOwnProperty.call(event, "password"), false);
        assert.equal(Object.prototype.hasOwnProperty.call(event, "newPassword"), false);
      });
      assert.equal(log.includes(NEW_PASSWORD), false, "日志不能包含新密码");
      assert.equal(log.includes(PASSWORD), false, "日志不能包含旧密码");
      assert.equal(log.includes("currentPassword"), false);
    });
  } finally {
    await stopServer(server);
  }
});
