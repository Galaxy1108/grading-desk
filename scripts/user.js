#!/usr/bin/env node
"use strict";

/**
 * 账号管理（无注册接口）
 *   node scripts/user.js add <用户名> [--name 显示名] [--password 密码]
 *   node scripts/user.js passwd <用户名>
 *   node scripts/user.js rename <旧用户名> <新用户名>
 *   node scripts/user.js remove <用户名>
 *   node scripts/user.js list
 */

const readline = require("readline");
const fs = require("fs");
const AUTH = require("../lib/auth");
const ACCOUNT = require("../lib/account");

let stdinLines = null;
function nextLine() {
  if (stdinLines === null) {
    try { stdinLines = fs.readFileSync(0, "utf8").split(/\r?\n/); } catch (e) { stdinLines = []; }
  }
  return (stdinLines.shift() || "").trim();
}

const args = process.argv.slice(2);
const cmd = args[0] || "help";

function opt(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function ask(q) {
  if (!process.stdin.isTTY) { process.stdout.write(q); return Promise.resolve(nextLine()); }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(q, (ans) => { rl.close(); resolve(ans); });
  });
}

function askHidden(q) {
  if (!process.stdin.isTTY) {
    process.stdout.write(q);
    return Promise.resolve(nextLine());
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let first = true;
    rl._writeToOutput = function (s) {
      if (first) { process.stdout.write(s); first = false; return; }
      if (s === "\n" || s === "\r\n") process.stdout.write("\n");
      else process.stdout.write("*");
    };
    rl.question(q, (ans) => { rl.close(); process.stdout.write("\n"); resolve(ans); });
  });
}

function validUser(u) {
  return /^[a-zA-Z0-9._-]{2,32}$/.test(u);
}

async function main() {
  const users = AUTH.loadUsers();

  if (cmd === "list") {
    const names = Object.keys(users);
    if (!names.length) { console.log("还没有账号。用 add 创建一个。"); return; }
    console.log("用户名\t显示名\t创建时间");
    names.forEach((u) => {
      console.log(u + "\t" + (users[u].name || u) + "\t" + (users[u].created || "—"));
    });
    return;
  }

  if (cmd === "add") {
    const username = args[1];
    if (!username || !validUser(username)) {
      console.error("用户名需为 2–32 位字母、数字、点、下划线或短横线。");
      process.exitCode = 1;
      return;
    }
    if (users[username]) {
      console.error("用户已存在：" + username);
      process.exitCode = 1;
      return;
    }
    let password = opt("--password");
    if (!password) {
      password = await askHidden("密码（至少 8 位）：");
      const again = await askHidden("再输一次：");
      if (password !== again) { console.error("两次输入不一致。"); process.exitCode = 1; return; }
    }
    if (!password || password.length < 8) {
      console.error("密码至少 8 位。");
      process.exitCode = 1;
      return;
    }
    AUTH.createUser(users, username, password, opt("--name") || username);
    AUTH.saveUsers(users);
    console.log("已创建账号：" + username + "（" + (opt("--name") || username) + "）");
    return;
  }

  if (cmd === "passwd") {
    const username = args[1];
    if (!users[username]) { console.error("没有这个账号。"); process.exitCode = 1; return; }
    const password = await askHidden("新密码（至少 8 位）：");
    const again = await askHidden("再输一次：");
    if (password !== again) { console.error("两次输入不一致。"); process.exitCode = 1; return; }
    if (!password || password.length < 8) { console.error("密码至少 8 位。"); process.exitCode = 1; return; }
    AUTH.createUser(users, username, password, users[username].name);
    AUTH.saveUsers(users);
    console.log("已更新密码：" + username);
    return;
  }

  if (cmd === "rename") {
    const from = args[1];
    const to = args[2];
    if (!from || !to) {
      console.error("用法：node scripts/user.js rename <旧用户名> <新用户名>");
      process.exitCode = 1;
      return;
    }
    // 管理员改名不校验密码；迁移逻辑与 POST /api/account/rename 完全相同。
    try {
      const out = await ACCOUNT.renameUser(from, to);
      console.log("已改名：" + out.oldUsername + " → " + out.username + "（迁移 " + out.steps + " 项数据）");
      console.log("提示：如果服务正在运行，请重启服务，让旧用户名的内存会话失效。");
    } catch (e) {
      console.error(e && e.message ? e.message : String(e));
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "remove") {
    const username = args[1];
    if (!users[username]) { console.error("没有这个账号。"); process.exitCode = 1; return; }
    const ok = (await ask("确认删除 " + username + "？输入 yes 继续：")).trim();
    if (ok !== "yes") { console.log("已取消。"); return; }
    delete users[username];
    AUTH.saveUsers(users);
    console.log("已删除：" + username);
    return;
  }

  console.log([
    "用法：",
    "  node scripts/user.js add <用户名> --name 林老师",
    "  node scripts/user.js passwd <用户名>",
    "  node scripts/user.js rename <旧用户名> <新用户名>",
    "  node scripts/user.js remove <用户名>",
    "  node scripts/user.js list"
  ].join("\n"));
}

main().catch((e) => { console.error(e); process.exit(1); });
