"use strict";

/**
 * 「识别 / 批改思考强度」测试（node:test，零依赖）。
 *
 * 覆盖：
 * 1. lib/ai.js 配置层：默认值、白名单回落、未传字段保留旧值、save→get 往返、
 *    publicInfo 带 reasoning 且不泄露密钥；
 * 2. 模型调用层：ocr() / grade() 请求体里的 reasoning_effort，default 不发送，
 *    账号未配置时识别回退 LLM_OCR_REASONING，截断重试按 low 且日志写明原因；
 * 3. 服务端：POST/GET /api/ai-config 透传并回读 reasoning，非法值回落默认；
 *    用本机 mock 模型服务验证 /api/ocr 与 /api/grade 真正到达模型端的取值。
 *
 * 所有数据目录注入 os.tmpdir() 下的临时目录，不读写仓库 data/。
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "desk-ai-reasoning-"));
const UNIT_DIR = path.join(TMP, "unit");
const AI_FILE = path.join(UNIT_DIR, "ai.json");
fs.mkdirSync(UNIT_DIR, { recursive: true });

// 必须在 require lib/ai 之前注入：模块在加载时固定 AI_FILE / ALLOW_PRIVATE / ENV。
process.env.DESK_SECRET = "ai-reasoning-test-secret";
process.env.DESK_AI_FILE = AI_FILE;
process.env.DESK_ALLOW_PRIVATE_LLM = "1";
process.env.LLM_BASE_URL = "http://127.0.0.1:9/v1";
process.env.LLM_MODEL = "env-mock-model";

const AI = require("../lib/ai");

process.once("exit", () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { }
});

function writeAI(store) {
  fs.mkdirSync(path.dirname(AI_FILE), { recursive: true });
  fs.writeFileSync(AI_FILE, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
}

/* ---------- 模型调用层：用假的 fetch 截获请求体 ---------- */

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

function stubFetch(sequence) {
  const calls = [];
  const real = global.fetch;
  global.fetch = async function (url, opts) {
    const body = JSON.parse(opts.body);
    calls.push(body);
    const item = sequence[Math.min(calls.length - 1, sequence.length - 1)];
    const payload = typeof item === "function" ? item(body, calls.length) : item;
    return {
      ok: true,
      status: 200,
      text: async function () { return JSON.stringify(payload); }
    };
  };
  return {
    calls,
    restore: function () { global.fetch = real; }
  };
}

const OCR_OK = chatResponse({ name: "张三", paras: ["Hello world."] });
const GRADE_OK = chatResponse({
  scores: { content: 6, logic: 4, grammar: 5, vocab: 3, punct: 2 },
  summary: "整体不错"
});
const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const GRADE_PAYLOAD = {
  assignment: { points: [] },
  student: { name: "张三" },
  paras: ["Hello world."],
  prompt: "这是一份用于测试的系统提示词，长度超过二十个字符。",
  images: []
};

function cfgWith(reasoning, extra) {
  return Object.assign({
    baseUrl: "http://127.0.0.1:9/v1",
    model: "mock-model",
    preset: "custom",
    jsonMode: true,
    reasoning: reasoning
  }, extra || {});
}

/* ---------- 配置层 ---------- */

test("配置默认值：没有 reasoning 字段的老配置读成 识别 low / 批改 default", () => {
  writeAI({});
  AI.saveUserConfig("alice", {
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    preset: "deepseek",
    apiKey: "sk-test-1234"
  });
  const cfg = AI.getUserConfig("alice");
  assert.deepEqual(cfg.reasoning, { ocr: "low", grade: "default" });
  assert.deepEqual(cfg.reasoningExplicit, { ocr: false, grade: false });

  const pub = AI.publicInfo("alice");
  assert.deepEqual(pub.reasoning, { ocr: "low", grade: "default" });
  assert.deepEqual(pub.reasoningLevels, ["default", "low", "medium", "high"]);
  assert.ok(!("apiKey" in pub), "publicInfo 不能返回明文密钥");
  assert.ok(!("keyEnc" in pub), "publicInfo 不能返回密文");
  assert.ok(!JSON.stringify(pub).includes("sk-test-1234"), "publicInfo 不能包含密钥");
  assert.equal(pub.maskedKey, "••••1234");
});

test("publicInfo：未配置账号也返回默认思考强度与可选取值", () => {
  writeAI({});
  const pub = AI.publicInfo("nobody");
  assert.equal(pub.configured, true); // 测试进程里存在 LLM_BASE_URL / LLM_MODEL
  assert.deepEqual(pub.reasoning, { ocr: "low", grade: "default" });
  assert.deepEqual(pub.reasoningLevels, ["default", "low", "medium", "high"]);
});

test("白名单回落：非法值按默认补齐，读坏记录不抛错", () => {
  writeAI({});
  AI.saveUserConfig("bob", {
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    reasoning: { ocr: "turbo", grade: 42 }
  });
  assert.deepEqual(AI.getUserConfig("bob").reasoning, { ocr: "low", grade: "default" });

  writeAI({
    bob: {
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
      reasoning: { ocr: "HIGH", grade: "maximum" }
    }
  });
  const cfg = AI.getUserConfig("bob");
  assert.deepEqual(cfg.reasoning, { ocr: "high", grade: "default" });
  assert.deepEqual(cfg.reasoningExplicit, { ocr: true, grade: true });

  writeAI({
    bob: {
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
      reasoning: "high"
    }
  });
  assert.deepEqual(AI.getUserConfig("bob").reasoning, { ocr: "low", grade: "default" });
});

test("未传 reasoning 时保留旧值，只改模型地址不清空思考强度", () => {
  writeAI({});
  AI.saveUserConfig("carol", {
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    reasoning: { ocr: "high", grade: "medium" }
  });
  AI.saveUserConfig("carol", {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini"
  });
  const cfg = AI.getUserConfig("carol");
  assert.equal(cfg.baseUrl, "https://api.openai.com/v1");
  assert.deepEqual(cfg.reasoning, { ocr: "high", grade: "medium" });

  // 只传其中一项：另一项保留旧值；传了但非法的值回落该项默认值。
  AI.saveUserConfig("carol", { baseUrl: cfg.baseUrl, model: cfg.model, reasoning: { ocr: "bogus" } });
  assert.deepEqual(AI.getUserConfig("carol").reasoning, { ocr: "low", grade: "medium" });
});

test("save→get 往返：白名单取值原样保存，publicInfo 同步", () => {
  writeAI({});
  for (const reasoning of [
    { ocr: "default", grade: "default" },
    { ocr: "low", grade: "high" },
    { ocr: "medium", grade: "medium" },
    { ocr: "high", grade: "low" }
  ]) {
    AI.saveUserConfig("dave", {
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
      reasoning: reasoning
    });
    assert.deepEqual(AI.getUserConfig("dave").reasoning, reasoning);
    assert.deepEqual(AI.publicInfo("dave").reasoning, reasoning);
  }
});

/* ---------- ocr() / grade() 的请求体 ---------- */

test("ocr()：账号配置 high 时请求体带 reasoning_effort=high", async () => {
  const stub = stubFetch([OCR_OK]);
  try {
    const out = await AI.ocr(cfgWith({ ocr: "high", grade: "default" }, { reasoningExplicit: { ocr: true, grade: true } }), [TINY_PNG], "");
    assert.deepEqual(out.paras, ["Hello world."]);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].reasoning_effort, "high");
  } finally {
    stub.restore();
  }
});

test("ocr()：账号配置 default 时不发送 reasoning_effort", async () => {
  const stub = stubFetch([OCR_OK]);
  try {
    await AI.ocr(cfgWith({ ocr: "default", grade: "default" }, { reasoningExplicit: { ocr: true, grade: true } }), [TINY_PNG], "");
    assert.ok(!("reasoning_effort" in stub.calls[0]));
  } finally {
    stub.restore();
  }
});

test("ocr()：老配置没有该项时回退 LLM_OCR_REASONING，环境变量为 none 时不发送", async () => {
  const legacy = cfgWith(undefined, { reasoningExplicit: { ocr: false, grade: false } });
  const previous = process.env.LLM_OCR_REASONING;
  const stub = stubFetch([OCR_OK, OCR_OK]);
  try {
    process.env.LLM_OCR_REASONING = "high";
    await AI.ocr(legacy, [TINY_PNG], "");
    assert.equal(stub.calls[0].reasoning_effort, "high");

    process.env.LLM_OCR_REASONING = "none";
    await AI.ocr(legacy, [TINY_PNG], "");
    assert.ok(!("reasoning_effort" in stub.calls[1]));
  } finally {
    stub.restore();
    if (previous === undefined) delete process.env.LLM_OCR_REASONING;
    else process.env.LLM_OCR_REASONING = previous;
  }
});

test("grade()：medium 透传；default 不发送", async () => {
  const stub = stubFetch([GRADE_OK, GRADE_OK]);
  try {
    await AI.grade(cfgWith({ ocr: "low", grade: "medium" }), GRADE_PAYLOAD, "");
    assert.equal(stub.calls[0].reasoning_effort, "medium");
    await AI.grade(cfgWith({ ocr: "low", grade: "default" }), GRADE_PAYLOAD, "");
    assert.ok(!("reasoning_effort" in stub.calls[1]));
  } finally {
    stub.restore();
  }
});

test("grade()：用户设 high 时输出截断仍按 low 重试一次，日志写明原因", async () => {
  const truncated = chatResponse("", "length");
  const stub = stubFetch([truncated, GRADE_OK]);
  const logs = [];
  const realError = console.error;
  console.error = function () { logs.push(Array.prototype.join.call(arguments, " ")); };
  try {
    const out = await AI.grade(cfgWith({ ocr: "low", grade: "high" }, { preset: "opencode-go" }), GRADE_PAYLOAD, "");
    assert.equal(out.result.scores.content, 6);
    assert.equal(stub.calls.length, 2);
    assert.equal(stub.calls[0].reasoning_effort, "high");
    assert.equal(stub.calls[1].reasoning_effort, "low");
    assert.match(logs.join("\n"), /high/);
    assert.match(logs.join("\n"), /low/);
  } finally {
    console.error = realError;
    stub.restore();
  }
});

/* ---------- 服务端 + 本机 mock 模型 ---------- */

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

function startMockModel() {
  const state = { requests: [], rejectReasoning: false };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch (e) { }
      state.requests.push(body);
      if (state.rejectReasoning && body.reasoning_effort) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "unsupported parameter: reasoning_effort" } }));
        return;
      }
      // 批改请求有 system message，识别请求只有一条 user message。
      const isOcr = !(Array.isArray(body.messages) && body.messages.some((m) => m.role === "system"));
      const content = isOcr
        ? { name: "张三", paras: ["Hello world."] }
        : { scores: { content: 6, logic: 4, grammar: 5, vocab: 3, punct: 2 }, summary: "整体不错" };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(chatResponse(content)));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ state, server, port: server.address().port });
    });
  });
}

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
    DESK_SECRET: "ai-reasoning-server-secret",
    DESK_ADMIN_PASSWORD: "reasoning-test-pass",
    DESK_ADMIN_NAME: "思考强度测试",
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
    body: JSON.stringify({ username: "teacher", password: "reasoning-test-pass" })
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

/* 排查时用 AI_REASONING_DEBUG=1 打印到达 mock 的请求体摘要，正常测试不输出。 */
function debugBodies(label, requests) {
  if (process.env.AI_REASONING_DEBUG !== "1") return;
  console.log("[mock] " + label + " " + JSON.stringify(requests.map(function (b) {
    return {
      model: b.model,
      reasoning_effort: b.reasoning_effort,
      hasReasoningEffort: Object.prototype.hasOwnProperty.call(b, "reasoning_effort")
    };
  })));
}

test("服务端与 mock 模型：配置透传、reasoning_effort 到达模型、default 不发送、unsupported 自动重试", async (t) => {
  const mock = await startMockModel();
  let server = null;
  try {
    server = await startServer(mock.port);
    const cookie = await login(server.port);
    const base = "http://127.0.0.1:" + mock.port + "/v1";

    const saved = await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: base,
      model: "mock-model",
      apiKey: "sk-mock-key",
      preset: "custom",
      reasoning: { ocr: "high", grade: "medium" }
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.reasoning, { ocr: "high", grade: "medium" });
    assert.deepEqual(saved.body.reasoningLevels, ["default", "low", "medium", "high"]);
    assert.ok(!JSON.stringify(saved.body).includes("sk-mock-key"), "配置响应不能包含密钥");

    const readBack = await getJSON(server.port, cookie, "/api/ai-config");
    assert.equal(readBack.status, 200);
    assert.deepEqual(readBack.body.reasoning, { ocr: "high", grade: "medium" });

    mock.state.requests.length = 0;
    const ocr = await postJSON(server.port, cookie, "/api/ocr", { images: [TINY_PNG] });
    assert.equal(ocr.status, 200, JSON.stringify(ocr.body));
    assert.equal(mock.state.requests.length, 1);
    assert.equal(mock.state.requests[0].reasoning_effort, "high");
    debugBodies("ocr(high)", mock.state.requests);

    mock.state.requests.length = 0;
    const grade = await postJSON(server.port, cookie, "/api/grade", GRADE_PAYLOAD);
    assert.equal(grade.status, 200, JSON.stringify(grade.body));
    assert.equal(mock.state.requests.length, 1);
    assert.equal(mock.state.requests[0].reasoning_effort, "medium");
    debugBodies("grade(medium)", mock.state.requests);

    // default：请求体里完全不出现该字段。
    await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: base,
      model: "mock-model",
      preset: "custom",
      reasoning: { ocr: "default", grade: "default" }
    });
    mock.state.requests.length = 0;
    await postJSON(server.port, cookie, "/api/ocr", { images: [TINY_PNG] });
    await postJSON(server.port, cookie, "/api/grade", GRADE_PAYLOAD);
    assert.equal(mock.state.requests.length, 2);
    for (const body of mock.state.requests) {
      assert.ok(!("reasoning_effort" in body), "default 不应发送 reasoning_effort");
    }
    debugBodies("default", mock.state.requests);

    // 非法值在服务端回落默认值并返回 200（与 saveUserConfig 的规则一致）。
    const fallback = await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: base,
      model: "mock-model",
      preset: "custom",
      reasoning: { ocr: "turbo", grade: 99 }
    });
    assert.equal(fallback.status, 200);
    assert.deepEqual(fallback.body.reasoning, { ocr: "low", grade: "default" });

    // 模型不认识 reasoning_effort（400 + unsupported）时，识别去掉参数重试成功。
    await postJSON(server.port, cookie, "/api/ai-config", {
      baseUrl: base,
      model: "mock-model",
      preset: "custom",
      reasoning: { ocr: "high", grade: "medium" }
    });
    mock.state.rejectReasoning = true;
    mock.state.requests.length = 0;
    const retried = await postJSON(server.port, cookie, "/api/ocr", { images: [TINY_PNG] });
    mock.state.rejectReasoning = false;
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(mock.state.requests.length, 2, "第一次带 reasoning_effort，第二次应去掉");
    assert.equal(mock.state.requests[0].reasoning_effort, "high");
    assert.ok(!("reasoning_effort" in mock.state.requests[1]));
    debugBodies("ocr(unsupported-retry)", mock.state.requests);
  } finally {
    if (mock) mock.server.close();
    await stopServer(server);
  }
});
