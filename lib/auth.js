"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/** 账号文件路径；显式传入（测试注入）优先于 DESK_USERS_FILE。 */
function usersPath(file) {
  return file || process.env.DESK_USERS_FILE || path.join(__dirname, "..", "data", "users.json");
}

function loadUsers(file) {
  try {
    return JSON.parse(fs.readFileSync(usersPath(file), "utf8"));
  } catch (e) {
    return {};
  }
}

function saveUsers(users, file) {
  const p = usersPath(file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(users, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, p);
}

function hashPassword(password, saltHex) {
  const salt = Buffer.from(saltHex, "hex");
  return crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
}

function createUser(users, username, password, name) {
  const salt = crypto.randomBytes(16).toString("hex");
  users[username] = {
    name: name || username,
    salt,
    hash: hashPassword(password, salt),
    created: new Date().toISOString()
  };
  return users[username];
}

/** 与 scripts/user.js 一致：密码至少 8 位（不额外增加字符要求）。 */
const MIN_PASSWORD_LENGTH = 8;

function validPassword(password) {
  return typeof password === "string" && password.length >= MIN_PASSWORD_LENGTH;
}

function verify(user, password) {
  if (!user || !user.salt || !user.hash) return false;
  try {
    const actual = Buffer.from(hashPassword(password, user.salt), "hex");
    const expected = Buffer.from(user.hash, "hex");
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch (e) {
    return false;
  }
}

/* ---------- users.json 写入串行锁 ----------
 * users.json 是全局文件，账号记录分散在同一个 JSON 里；两个请求同时
 * loadUsers() → 改自己那条 → saveUsers() 会互相覆盖（丢账号）。
 * 这里用一个进程内 Promise 链把「读—改—写」串起来，写入仍是 saveUsers
 * 的 tmp + rename 原子方式。锁只覆盖本进程；多进程（命令行 + 服务）同时
 * 写仍以最后写入者为准，属于管理员操作的已知限制。
 */
let usersLockTail = Promise.resolve();

function withUsersLock(fn) {
  const run = usersLockTail.then(fn, fn);
  usersLockTail = run.catch(() => { });
  return run;
}

function authError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * 修改某个账号的密码：新 salt + hashPassword，原子写回 users.json。
 * @param {string} username
 * @param {string} newPassword 至少 8 位（与创建账号规则一致）
 * @param {object} [options] { usersFile } 覆盖账号文件路径（测试用）
 * @returns {Promise<{username:string, name:string}>}
 * @throws code: INVALID_PASSWORD / USER_NOT_FOUND
 */
async function setPassword(username, newPassword, options) {
  const opts = options || {};
  const name = String(username === undefined || username === null ? "" : username);
  const password = newPassword === undefined || newPassword === null ? "" : String(newPassword);
  return withUsersLock(() => {
    if (!name) throw authError("USER_NOT_FOUND", "没有这个账号");
    if (!validPassword(password)) {
      throw authError("INVALID_PASSWORD", "密码至少 " + MIN_PASSWORD_LENGTH + " 位");
    }
    const users = loadUsers(opts.usersFile);
    if (!users || typeof users !== "object" || Array.isArray(users)) {
      throw authError("IO_ERROR", "账号文件格式不正确");
    }
    const record = users[name];
    if (!record) throw authError("USER_NOT_FOUND", "没有这个账号：" + name);
    const salt = crypto.randomBytes(16).toString("hex");
    // 保留显示名与创建时间，只替换 salt/hash。
    users[name] = Object.assign({}, record, { salt, hash: hashPassword(password, salt) });
    saveUsers(users, opts.usersFile);
    return { username: name, name: users[name].name || name };
  });
}

/* ---------- 内存会话表 ---------- */

/** 会话清扫间隔：默认 10 分钟。 */
const SESSION_SWEEP_MS = 10 * 60 * 1000;
const DEFAULT_SESSION_TTL_MS = 72 * 3600 * 1000;

/**
 * 内存会话表。过期判定、注销、定期清扫与计数都集中在这里：
 * - 服务端用 `createSessionStore({ ttlMs: SESSION_MS })` 创建，并调用 `start()`
 *   启动 unref 定时器（不会阻止进程退出）；
 * - 测试可以注入 `now` / `newId`，用 `start(intervalMs)` 走短间隔，
 *   不需要真的等 10 分钟（见 tests/session-cleanup.test.js）。
 *
 * 过期语义与历史实现一致：`exp < now` 才算过期（刚好到期的那一刻仍有效），
 * 读取到过期会话时顺手删除，返回 null；`count()` 只统计未过期会话且不修改表。
 */
function createSessionStore(options) {
  const opts = options || {};
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : DEFAULT_SESSION_TTL_MS;
  const nowFn = typeof opts.now === "function" ? opts.now : Date.now;
  const newId = typeof opts.newId === "function"
    ? opts.newId
    : () => crypto.randomBytes(32).toString("base64url");
  const map = new Map();
  let timer = null;

  function create(username) {
    const sid = String(newId());
    map.set(sid, { username, exp: nowFn() + ttlMs });
    return sid;
  }

  function get(sid) {
    if (!sid) return null;
    const session = map.get(sid);
    if (!session) return null;
    if (session.exp < nowFn()) {
      map.delete(sid);
      return null;
    }
    return session;
  }

  function remove(sid) {
    if (!sid) return false;
    return map.delete(sid);
  }

  /**
   * 让某账号的其它会话失效，保留 keepSid（当前请求使用的会话）。
   * 用于修改密码：当前窗口继续可用，其他设备/窗口下次请求重新登录。
   * @returns {number} 删除的会话数
   */
  function removeOthers(username, keepSid) {
    let removed = 0;
    for (const [sid, session] of map) {
      if (session && session.username === username && sid !== keepSid) {
        map.delete(sid);
        removed++;
      }
    }
    return removed;
  }

  /** 删除所有过期会话，返回删除数量。`at` 便于测试注入时间。 */
  function prune(at) {
    const t = typeof at === "number" ? at : nowFn();
    let removed = 0;
    for (const [sid, session] of map) {
      if (!session || session.exp < t) {
        map.delete(sid);
        removed++;
      }
    }
    return removed;
  }

  /** 未过期会话数量（注销与清扫后的真实在线数），只读。 */
  function count() {
    const t = nowFn();
    let n = 0;
    for (const session of map.values()) if (session && session.exp >= t) n++;
    return n;
  }

  function start(intervalMs) {
    stop();
    const every = Number(intervalMs) > 0 ? Number(intervalMs) : SESSION_SWEEP_MS;
    timer = setInterval(() => prune(), every);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { sessions: map, create, get, remove, removeOthers, prune, count, start, stop, ttlMs };
}

module.exports = {
  usersPath,
  loadUsers,
  saveUsers,
  createUser,
  verify,
  hashPassword,
  MIN_PASSWORD_LENGTH,
  validPassword,
  withUsersLock,
  setPassword,
  SESSION_SWEEP_MS,
  createSessionStore
};
