"use strict";

/**
 * response_format 降级 + 空白响应重试测试（node:test，零依赖）。
 *
 * 需求背景：
 *   1. 部分 OpenAI 兼容服务商（自建 / 中转 / 老版本 Ollama）不接受
 *      response_format: {type:"json_object"}，直接 4xx 拒收，整份批改白跑。
 *   2. 处理要「永久」：该账号的 jsonMode 落盘为 false，之后所有请求都不再带
 *      response_format，而不是每次调用都撞一遍 400 再重试。
 *   3. DeepSeek 官方（api.deepseek.com 及其子域，或 preset=deepseek）的 JSON Output
 *      是文档化能力，命中这类报错说明是别的问题 —— 绝不自动降级。
 *   4. 关掉 JSON 模式后「空白响应」也要能重试一次（jsonMode 关闭时不再有
 *      response_format 兜底，空白同样是瞬时故障）。
 *
 * 测试方式：零依赖 node:http 起本机 mock 模型 + 真实 server.js 子进程；
 * 所有数据目录指向 os.tmpdir()，不读写仓库 data/，不调用真实模型。
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

const REPO = path.join(__dirname, "..");
const SERVER = path.join(REPO, "server.js");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "desk-ai-json-fallback-"));
const UNIT_DIR = path.join(TMP, "unit");
const AI_FILE = path.join(UNIT_DIR, "ai.json");
fs.mkdirSync(UNIT_DIR, { recursive: true });

// 必须在 require lib/ai 之前注入：模块加载时固定 AI_FILE / ALLOW_PRIVATE / ENV。
process.env.DESK_SECRET = "ai-json-fallback-test-secret";
process.env.DESK_AI_FILE = AI_FILE;
process.env.DESK_ALLOW_PRIVATE_LLM = "1";
process.env.LLM_BASE_URL = "http://127.0.0.1:9/v1";
process.env.LLM_MODEL = "env-mock-model";

const AI = require("../lib/ai");

process.once("exit", () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { }
});

const GRADE_PAYLOAD = {
  assignment: { points: [] },
  student: { name: "张三" },
  paras: ["Hello world."],
  prompt: "这是一份用于测试的系统提示词，长度超过二十个字符。",
  images: []
};
const GRADE_OK = {
  scores: { content: 6, logic: 4, grammar: 5, vocab: 3, punct: 2 },
  summary: "整体不错"
};
const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/* ---------- 本机 mock 模型 ---------- */

function chatResponse(content, finishReason) {
  return {
    choices: [{
      message: { content: typeof content === "string" ? content : JSON.stringify(content) },
      finish_reason: finishReason || "stop"
    }],
    model: "mock-model",
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  };
}

/**
 * mode:
 *   ok          —— 一律 200 返回合法批改 JSON
 *   reject-json —— 请求带 response_format 时 400 拒收；不带时正常返回
 *   always-400  —— 无论带不带都 400（验证降级只发生一次）
 *   blank-once  —— 第一次返回空白 content（finish_reason=stop），之后正常
 */
function startMockModel(mode) {
  const state = { requests: [], mode: mode || "ok" };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch (e) { }
      state.requests.push({ body, auth: req.headers.authorization || "" });
      const hasJson = !!body.response_format;
      if (state.mode === "always-400" || (state.mode === "reject-json" && hasJson)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "response_format is not supported by this provider" } }));
        return;
      }
      if (state.mode === "blank-once" && state.requests.length === 1) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(chatResponse("   ")));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(chatResponse(GRADE_OK)));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      state.server = server;
      state.port = server.address().port;
      state.base = "http://127.0.0.1:" + state.port + "/v1";
      resolve(state);
    });
  });
}

function stopMock(mock) {
  return new Promise((resolve) => {
    if (!mock || !mock.server) return resolve();
    mock.server.close(() => resolve());
  });
}

/* ---------- 判定逻辑（纯函数） ---------- */

test("isDeepSeekOfficial：api.deepseek.com 及其子域判为官方，伪装域名不算", () => {
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "https://api.deepseek.com" }), true);
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "https://api.deepseek.com/v1" }), true);
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "https://cn.api.deepseek.com/v1" }), true);
  // 子串伪装 / 后缀伪装都不能算官方（否则会被静默关掉 JSON 模式）。
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "https://api.deepseek.com.evil.com/v1" }), false);
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "https://notapi.deepseek.com.cn/v1" }), false);
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "https://api.openai.com/v1" }), false);
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "https://opencode.ai/zen/go/v1" }), false);
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "http://127.0.0.1:11434/v1" }), false);
  // 预设为 deepseek 时即使 Base URL 被改到别处也按官方处理（保守，不降级）。
  assert.equal(AI.isDeepSeekOfficial({ preset: "deepseek", baseUrl: "http://127.0.0.1:9/v1" }), true);
  assert.equal(AI.isDeepSeekOfficial(null), false);
  assert.equal(AI.isDeepSeekOfficial({ baseUrl: "不是 URL" }), false);
});

test("shouldDisableJsonMode：只对「带 response_format 的拒收 + 非官方」返回 true", () => {
  const unsupported = new Error("模型接口返回 400：response_format is not supported");
  unsupported.code = "JSON_MODE_UNSUPPORTED";
  // 非官方服务商 → 降级
  assert.equal(AI.shouldDisableJsonMode({ baseUrl: "https://opencode.ai/zen/go/v1" }, unsupported), true);
  assert.equal(AI.shouldDisableJsonMode({ baseUrl: "https://api.openai.com/v1" }, unsupported), true);
  assert.equal(AI.shouldDisableJsonMode({ baseUrl: "http://127.0.0.1:11434/v1" }, unsupported), true);
  // DeepSeek 官方 → 绝不降级（hostname 与 preset 两条路径都要挡住）
  assert.equal(AI.shouldDisableJsonMode({ baseUrl: "https://api.deepseek.com/v1" }, unsupported), false);
  assert.equal(AI.shouldDisableJsonMode({ preset: "deepseek", baseUrl: "http://127.0.0.1:9/v1" }, unsupported), false);
  // 其它错误（配额、超时、普通 4xx）不算 JSON 模式问题
  assert.equal(AI.shouldDisableJsonMode({ baseUrl: "https://api.openai.com/v1" }, new Error("模型接口返回 402：Insufficient Balance")), false);
  assert.equal(AI.shouldDisableJsonMode({ baseUrl: "https://api.openai.com/v1" }, null), false);
});

/* ---------- chat() 的错误归类 ---------- */

test("chat()：带 response_format 被拒时才打 JSON_MODE_UNSUPPORTED，关掉后同样的 400 不打", async () => {
  const mock = await startMockModel("always-400");
  try {
    const cfg = { baseUrl: mock.base, model: "mock-model", preset: "custom", jsonMode: true };
    await assert.rejects(
      AI.chat(cfg, [{ role: "user", content: "hi" }], { json: true }),
      (e) => e.code === "JSON_MODE_UNSUPPORTED" && /response_format/.test(e.message)
    );
    // 同一个 400，但本次没有带 response_format：不再是「JSON 模式问题」，
    // 也就不会触发降级路径（这是「只降级一次」的底层保证）。
    await assert.rejects(
      AI.chat(Object.assign({}, cfg, { jsonMode: false }), [{ role: "user", content: "hi" }], { json: true }),
      (e) => !e.code
    );
    assert.equal(mock.requests.length, 2);
    assert.ok(mock.requests[0].body.response_format);
    assert.ok(!("response_format" in mock.requests[1].body));
  } finally {
    await stopMock(mock);
  }
});

test("grade()：jsonMode 关闭时「模型没有返回内容」也重试一次并成功", async () => {
  const mock = await startMockModel("blank-once");
  try {
    const cfg = {
      baseUrl: mock.base, model: "mock-model", preset: "custom", jsonMode: false,
      reasoning: { ocr: "low", grade: "default" }
    };
    const out = await AI.grade(cfg, GRADE_PAYLOAD, "");
    assert.equal(out.result.scores.content, 6);
    assert.equal(mock.requests.length, 2, "空白内容应重试一次");
    for (const r of mock.requests) {
      assert.ok(!("response_format" in r.body), "jsonMode 关闭后不能带 response_format");
    }
  } finally {
    await stopMock(mock);
  }
});

/* ---------- 服务端：真实 handler 的降级与持久化 ---------- */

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const ADMIN_PASSWORD = "json-fallback-test-pass";

async function startServer(mockPort) {
  const port = await freePort();
  const runDir = path.join(TMP, "run-" + port);
  fs.mkdirSync(runDir, { recursive: true });
  const env = Object.assign({}, process.env, {
    NODE_ENV: "development",
    PORT: String(port),
    HOST: "127.0.0.1",
    DESK_USERS_FILE: path.join(runDir, "users.json"),
    DESK_AI_FILE: path.join(runDir, "ai.json"),
    DESK_DATA_DIR: path.join(runDir, "desk"),
    DESK_ASSET_DIR: path.join(runDir, "assets"),
    DESK_LOG_DIR: path.join(runDir, "logs"),
    DESK_SECRET: "json-fallback-server-secret",
    DESK_ADMIN_PASSWORD: ADMIN_PASSWORD,
    DESK_ADMIN_NAME: "JSON 降级测试",
    DESK_ALLOW_PRIVATE_LLM: "1",
    DESK_JOB_RETENTION_DAYS: "0",
    LLM_BASE_URL: "http://127.0.0.1:" + mockPort + "/v1",
    LLM_MODEL: "mock-env-model",
    LLM_API_KEY: "mock-env-key"
  });
  const child = spawn(process.execPath, [SERVER], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
  const errChunks = [];
  child.stderr.on("data", (chunk) => errChunks.push(String(chunk)));
  child.stdout.resume();
  const server = { port, child, runDir, stderr: () => errChunks.join("") };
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
  if (!server || server.child.exitCode !== null) return;
  server.child.kill("SIGTERM");
  const exited = once(server.child, "exit").catch(() => null);
  await Promise.race([exited, sleep(3000)]);
  if (server.child.exitCode === null) server.child.kill("SIGKILL");
}

async function login(port) {
  const res = await fetch("http://127.0.0.1:" + port + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "teacher", password: ADMIN_PASSWORD })
  });
  assert.equal(res.status, 200, "测试账号登录失败，status " + res.status);
  const all = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")];
  return String((all && all[0]) || "").split(";")[0];
}

async function postJSON(port, cookie, url, body) {
  const res = await fetch("http://127.0.0.1:" + port + url, {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/json" }, cookie ? { Cookie: cookie } : {}),
    body: JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}

async function getJSON(port, cookie, url) {
  const res = await fetch("http://127.0.0.1:" + port + url, {
    headers: cookie ? { Cookie: cookie } : {}
  });
  return { status: res.status, body: await res.json() };
}

test("服务端：非官方服务商拒收 response_format → 落盘 jsonMode=false 并重试一次成功", async () => {
  const mock = await startMockModel("reject-json");
  let server = null;
  try {
    server = await startServer(mock.port);
    const cookie = await login(server.port);

    const saved = await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: mock.base,
      model: "mock-model",
      apiKey: "sk-mock-key",
      preset: "custom"
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.jsonMode, true, "初始应为 JSON 模式开启");

    mock.requests.length = 0;
    const grade = await postJSON(server.port, cookie, "/api/grade", GRADE_PAYLOAD);
    assert.equal(grade.status, 200, JSON.stringify(grade.body));
    assert.equal(grade.body.result.scores.content, 6);
    assert.equal(grade.body.jsonModeDisabled, true, "响应要告诉前端已降级");
    assert.equal(mock.requests.length, 2, "第一次带 response_format 被拒 → 降级后重试一次");
    assert.ok(mock.requests[0].body.response_format, "首次请求必须带 response_format");
    assert.ok(!("response_format" in mock.requests[1].body), "重试请求不能再带 response_format");
    assert.equal(mock.requests[1].auth, "Bearer sk-mock-key", "降级不能把密钥弄丢");

    // 落盘检查：jsonMode=false，且 keyEnc 仍在（saveUserConfig 用旧 keyEnc 兜底）。
    const store = JSON.parse(fs.readFileSync(path.join(server.runDir, "ai.json"), "utf8"));
    const rec = store.teacher;
    assert.equal(rec.jsonMode, false, "降级必须持久化到 ai.json");
    assert.ok(rec.keyEnc && rec.keyEnc.length > 20, "API Key 不能被降级清空");

    // 后续请求：直接不带 response_format（永久降级），只发一次请求。
    mock.requests.length = 0;
    const again = await postJSON(server.port, cookie, "/api/grade", GRADE_PAYLOAD);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(mock.requests.length, 1, "永久降级后不应再出现「先被拒再重试」");
    assert.ok(!("response_format" in mock.requests[0].body));
    assert.ok(!again.body.jsonModeDisabled, "第二次不该再走降级路径");

    // 回读配置：新窗口/新进程读到的是同一份「已关闭」状态。
    const cfgNow = await getJSON(server.port, cookie, "/api/ai-config");
    assert.equal(cfgNow.body.jsonMode, false);
    assert.equal(cfgNow.body.hasKey, true);

    // 只改模型名（同一个 Base URL）不能把已关闭的 JSON 模式悄悄改回 true。
    const resave = await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: mock.base, model: "mock-model-2", preset: "custom"
    });
    assert.equal(resave.status, 200);
    assert.equal(resave.body.jsonMode, false);

    // 换服务商（Base URL 变化）才重新尝试 JSON 模式。
    const switched = await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: mock.base + "/", model: "mock-model-2", preset: "custom"
    });
    assert.equal(switched.body.jsonMode, true);
  } finally {
    await stopServer(server);
    await stopMock(mock);
  }
});

test("服务端：降级后仍然失败只正常报错，不会反复降级 / 无限重试", async () => {
  const mock = await startMockModel("always-400");
  let server = null;
  try {
    server = await startServer(mock.port);
    const cookie = await login(server.port);
    const saved = await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: mock.base, model: "mock-model", apiKey: "sk-mock-key", preset: "custom"
    });
    assert.equal(saved.status, 200);

    mock.requests.length = 0;
    const first = await postJSON(server.port, cookie, "/api/grade", GRADE_PAYLOAD);
    assert.equal(first.status, 502);
    assert.equal(mock.requests.length, 2, "只降级重试一次，不无限重试");
    assert.ok(!("response_format" in mock.requests[1].body));
    assert.match(String(first.body.message), /response_format/, "服务商原始报错要原样透出");

    // 第二次调用：配置已是 false，只发一次请求，不再走降级路径。
    mock.requests.length = 0;
    const second = await postJSON(server.port, cookie, "/api/grade", GRADE_PAYLOAD);
    assert.equal(second.status, 502);
    assert.equal(mock.requests.length, 1);
    assert.ok(!("response_format" in mock.requests[0].body));
    const store = JSON.parse(fs.readFileSync(path.join(server.runDir, "ai.json"), "utf8"));
    assert.equal(store.teacher.jsonMode, false);
  } finally {
    await stopServer(server);
    await stopMock(mock);
  }
});

test("服务端：DeepSeek 官方 preset 遇到同样 400 不降级、不重试，配置保持 jsonMode=true", async () => {
  const mock = await startMockModel("reject-json");
  let server = null;
  try {
    server = await startServer(mock.port);
    const cookie = await login(server.port);
    const saved = await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: mock.base, model: "mock-model", apiKey: "sk-mock-key", preset: "deepseek"
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.jsonMode, true);

    mock.requests.length = 0;
    const grade = await postJSON(server.port, cookie, "/api/grade", GRADE_PAYLOAD);
    assert.equal(grade.status, 502);
    assert.equal(mock.requests.length, 1, "官方服务商不能自动重试");
    assert.ok(mock.requests[0].body.response_format, "官方请求仍应带 response_format");
    assert.match(String(grade.body.message), /response_format/, "错误要原样返回给用户");
    assert.ok(!grade.body.jsonModeDisabled);

    const cfgNow = await getJSON(server.port, cookie, "/api/ai-config");
    assert.equal(cfgNow.body.jsonMode, true, "DeepSeek 官方绝不自动关闭 JSON 模式");
    const store = JSON.parse(fs.readFileSync(path.join(server.runDir, "ai.json"), "utf8"));
    assert.equal(store.teacher.jsonMode, true);
  } finally {
    await stopServer(server);
    await stopMock(mock);
  }
});

test("服务端：正常服务商（OpenAI 兼容成功路径）不会多发请求，也不带降级标记", async () => {
  const mock = await startMockModel("ok");
  let server = null;
  try {
    server = await startServer(mock.port);
    const cookie = await login(server.port);
    await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: mock.base, model: "mock-model", apiKey: "sk-mock-key", preset: "openai"
    });

    mock.requests.length = 0;
    const grade = await postJSON(server.port, cookie, "/api/grade", GRADE_PAYLOAD);
    assert.equal(grade.status, 200, JSON.stringify(grade.body));
    assert.equal(mock.requests.length, 1, "正常路径只发一次请求");
    assert.ok(mock.requests[0].body.response_format, "正常路径继续用 JSON 模式");
    assert.ok(!grade.body.jsonModeDisabled);

    // 识别走的也是同一套降级逻辑：正常时同样只发一次。
    mock.requests.length = 0;
    const ocr = await postJSON(server.port, cookie, "/api/ocr", { images: [TINY_PNG] });
    assert.equal(ocr.status, 200, JSON.stringify(ocr.body));
    assert.equal(mock.requests.length, 1);

    // 题目解析 / 提示词初稿同样接上了这套兜底，正常时各只发一次。
    mock.requests.length = 0;
    const topic = await postJSON(server.port, cookie, "/api/parse-topic", { images: [TINY_PNG] });
    assert.equal(topic.status, 200, JSON.stringify(topic.body));
    assert.equal(mock.requests.length, 1);
    const draft = await postJSON(server.port, cookie, "/api/prompt-draft", {
      assignment: { title: "My Weekend", requirement: "写一篇关于周末的短文，不少于 80 词。" }
    });
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    assert.equal(mock.requests.length, 2);
    for (const r of mock.requests) assert.ok(r.body.response_format);
  } finally {
    await stopServer(server);
    await stopMock(mock);
  }
});
