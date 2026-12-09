"use strict";

/**
 * 截断重试的降级动作测试（node:test，零依赖，假 fetch，不打真实模型）。
 *
 * 背景：修复前的 grade() 只在 OpenCode Go 上把「思考强度降到 low」，
 * 其它预设（DeepSeek / OpenAI / 自定义）截断后只降温重发；推理型模型截断的主因
 * 正是 reasoning token 先吃满预算，只降温几乎无效。ocr() 同样丢过这次降级。
 *
 * 现在的规则（两条路径一致）：
 *   - TRUNCATED      → reasoningEffort:"low" + 降温（grade 0.1 / ocr 0.05），所有预设都降；
 *   - EMPTY_JSON 等  → 纯降温重发（不塞 reasoning_effort，免得服务商不认这个参数）。
 */

const test = require("node:test");
const assert = require("node:assert/strict");

// 必须在 require lib/ai 之前注入：lib 加载时固定 ALLOW_PRIVATE（本用例的 baseUrl 是 127.0.0.1）。
process.env.DESK_ALLOW_PRIVATE_LLM = "1";

const AI = require("../lib/ai");

const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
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
    calls.push(JSON.parse(opts.body));
    const item = sequence[Math.min(calls.length - 1, sequence.length - 1)];
    const payload = typeof item === "function" ? item(calls.length) : item;
    return {
      ok: true,
      status: 200,
      text: async function () { return JSON.stringify(payload); }
    };
  };
  return { calls, restore: function () { global.fetch = real; } };
}

function cfgWith(extra) {
  return Object.assign({
    baseUrl: "http://127.0.0.1:9/v1",
    model: "mock-model",
    preset: "custom",
    jsonMode: true,
    reasoning: { ocr: "low", grade: "high" }
  }, extra || {});
}

function captureErrorLogs() {
  const logs = [];
  const real = console.error;
  console.error = function () { logs.push(Array.prototype.join.call(arguments, " ")); };
  return {
    logs,
    restore: function () { console.error = real; }
  };
}

const TRUNCATED = chatResponse("", "length");
const OCR_OK = chatResponse({ name: "张三", paras: ["Hello world."] });

for (const preset of ["custom", "deepseek", "openai"]) {
  test("grade()：预设 " + preset + " 截断时也降 low 思考强度 + 降温重试", async () => {
    const stub = stubFetch([TRUNCATED, chatResponse(GRADE_OK)]);
    const log = captureErrorLogs();
    try {
      const out = await AI.grade(cfgWith({ preset: preset }), GRADE_PAYLOAD, "");
      assert.equal(out.result.scores.content, 6);
      assert.equal(stub.calls.length, 2);
      assert.equal(stub.calls[0].reasoning_effort, "high");
      assert.equal(stub.calls[1].reasoning_effort, "low", "截断必须降思考强度，不能只降温");
      assert.equal(stub.calls[1].temperature, 0.1);
      assert.match(log.logs.join("\n"), /low/, "日志要写明降到了 low");
    } finally {
      log.restore();
      stub.restore();
    }
  });
}

test("grade()：空 JSON（非截断）只纯降温重发，不乱塞 reasoning_effort", async () => {
  const stub = stubFetch([chatResponse("   "), chatResponse(GRADE_OK)]);
  try {
    const out = await AI.grade(cfgWith({ preset: "custom" }), GRADE_PAYLOAD, "");
    assert.equal(out.result.scores.content, 6);
    assert.equal(stub.calls.length, 2);
    assert.equal(stub.calls[1].temperature, 0.1);
    assert.ok(!("reasoning_effort" in stub.calls[1]), "空白 JSON 不是截断，不需要降思考强度");
  } finally {
    stub.restore();
  }
});

test("ocr()：截断时降 low 思考强度 + temperature 0.05 重试", async () => {
  const stub = stubFetch([TRUNCATED, OCR_OK]);
  try {
    const out = await AI.ocr(cfgWith({ preset: "custom", reasoningExplicit: { ocr: true, grade: true } }), [TINY_PNG], "");
    assert.deepEqual(out.paras, ["Hello world."]);
    assert.equal(stub.calls.length, 2);
    assert.equal(stub.calls[1].reasoning_effort, "low");
    assert.equal(stub.calls[1].temperature, 0.05);
  } finally {
    stub.restore();
  }
});

test("ocr()：空 JSON（非截断）只纯降温重发", async () => {
  const stub = stubFetch([chatResponse("   "), OCR_OK]);
  try {
    await AI.ocr(cfgWith({ reasoningExplicit: { ocr: true, grade: true } }), [TINY_PNG], "");
    assert.equal(stub.calls.length, 2);
    assert.equal(stub.calls[1].temperature, 0.05);
    assert.ok(!("reasoning_effort" in stub.calls[1]));
  } finally {
    stub.restore();
  }
});
