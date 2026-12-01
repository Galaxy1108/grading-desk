#!/usr/bin/env node
"use strict";

/**
 * 零依赖冒烟检查（需要服务已启动）
 *   BASE_URL=http://127.0.0.1:8781 SMOKE_USER=teacher SMOKE_PASS=desk-demo node scripts/smoke.js
 *   node scripts/smoke.js --grade      # 同时发起一次真实批改（会消耗模型额度）
 */

const BASE = (process.env.BASE_URL || process.env.SMOKE_BASE || "http://127.0.0.1:8781").replace(/\/+$/, "");
const USER = process.env.SMOKE_USER || "teacher";
const PASS = process.env.SMOKE_PASS || "desk-demo";
const DO_GRADE = process.argv.indexOf("--grade") >= 0;

let cookie = "";
let failed = 0;

function log(ok, name, extra) {
  console.log((ok ? "  ok  " : " FAIL ") + name + (extra ? " — " + extra : ""));
  if (!ok) failed++;
}

async function main() {
  console.log("批阅台冒烟检查 · " + BASE);

  let res = await fetch(BASE + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: USER, password: PASS })
  });
  const loginBody = await res.text();
  log(res.status === 200, "登录", res.status + (res.status === 200 ? "" : " " + loginBody.slice(0, 120)));
  if (res.status !== 200) process.exit(1);
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie()[0] : res.headers.get("set-cookie");
  cookie = String(sc || "").split(";")[0];

  const auth = { headers: { Cookie: cookie } };
  res = await fetch(BASE + "/api/me", auth);
  const me = await res.json().catch(() => ({}));
  log(res.status === 200 && !!me.user, "会话 /api/me", me.user && me.user.username);

  res = await fetch(BASE + "/api/roster", auth);
  const roster = await res.json().catch(() => ({}));
  log(res.status === 200 && Array.isArray(roster.students), "学生名单 /api/roster", (roster.students || []).length + " 人");

  res = await fetch(BASE + "/api/ai-config", auth);
  const ai = await res.json().catch(() => ({}));
  log(res.status === 200, "模型配置 /api/ai-config", ai.configured ? ai.model : "未配置");

  res = await fetch(BASE + "/", auth);
  const html = await res.text();
  log(res.status === 200 && html.indexOf("批阅台") >= 0, "应用首页");

  res = await fetch(BASE + "/login", { redirect: "manual" });
  log(res.status === 200, "登录页");

  res = await fetch(BASE + "/", { redirect: "manual" });
  log(res.status === 302 || res.status === 401, "未登录被拦截", "status " + res.status);

  if (DO_GRADE) {
    if (!ai.configured) {
      log(false, "批改（模型未配置，跳过）");
    } else {
      const started = Date.now();
      res = await fetch(BASE + "/api/grade", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          assignment: { title: "Smoke test", points: ["a", "b", "c"], cls: "测试班" },
          student: { name: "测试", no: "001" },
          paras: ["The person I admire is my father. He is a worker.", "I want to be a person like him."],
          prompt: "你是一位有二十年教龄的初中英语教师，按中考英语作文评分标准批改学生习作。内容 6 分，逻辑 4 分，语法 5 分，词汇 3 分，标点 2 分。"
        })
      });
      const body = await res.json().catch(() => ({}));
      log(res.status === 200 && body.result, "真实批改", res.status + " · " + Math.round((Date.now() - started) / 1000) + "s");
    }
  }

  console.log(failed ? "\n有 " + failed + " 项失败" : "\n全部通过");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
