"use strict";

/**
 * 批阅台 · 服务端
 * - 会话登录（账号由管理员创建，无注册接口）
 * - 静态文件与访问控制
 * - AI 批改代理（Base URL / 模型 / 密钥由用户或环境变量配置）
 *
 * 零依赖，Node 18+。
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { URL, pathToFileURL } = require("url");
const { execFile } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);
const DESK = require("./lib/desk");
const { isSpawnDeniedError } = require("./lib/spawn");

/* ---------- 数据保留策略（只记录，不主动删除用户数据） ----------
 * - data/logs/server.log：超过 5MB 轮转为 server.log.1（只保留 1 份历史），当前主文件永不删除。
 * - data/desk/<用户名>.json.bak：每次保存前复制上一版，只保留 1 份；主文件由 lib/desk.js 原子写入，这里不碰。
 * - data/jobs/<用户名>/*.json：批改任务结果，按 DESK_JOB_RETENTION_DAYS（默认 7 天）清理，见 sweepJobs()。
 * - data/assets/<用户名>/：扫描件属于用户数据，不自动删除；请用 scripts/backup.js 定期归档。
 */

const JOBS_DIR = path.join(__dirname, "data", "jobs");
const ACTIVE_JOBS = new Set();
function activeKey(username, jobId) { return String(username) + ":" + String(jobId); }
function jobPath(username, jobId) {
  const safe = String(username || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(JOBS_DIR, safe, String(jobId) + ".json");
}
function writeJob(username, jobId, data) {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(jobId || ""))) return;
  try {
    const file = jobPath(username, jobId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  } catch (e) { logEvent("job.write.error", { user: username, jobId, message: e.message }); }
}

/**
 * 清理过期的批改任务结果：data/jobs/<用户>/*.json。
 * 只删除 jobs 目录内 mtime 超过保留期的 .json 文件；不碰 desk/、assets/、users.json，
 * 也不删除目录本身（账号目录留空即可）。保留期 <= 0 时完全跳过。
 * 启动时扫一次，之后每 24 小时扫一次（timer unref，不阻止进程退出）。
 * 返回值只含计数，不记录文件名，避免日志里出现用户名路径。
 */
function sweepJobs(retentionDays, at) {
  const days = retentionDays === undefined ? JOB_RETENTION_DAYS : Number(retentionDays);
  if (!Number.isFinite(days) || days <= 0) return { removed: 0, skipped: true };
  const cutoff = (typeof at === "number" ? at : Date.now()) - days * 24 * 3600 * 1000;
  let removed = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(JOBS_DIR, { withFileTypes: true });
  } catch (e) {
    return { removed: 0, skipped: false }; // 还没有 jobs 目录
  }
  entries.forEach((entry) => {
    if (!entry.isDirectory()) return;
    const dir = path.join(JOBS_DIR, entry.name);
    let files = [];
    try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    files.forEach((file) => {
      if (!file.isFile() || !/\.json$/i.test(file.name)) return;
      const target = path.join(dir, file.name);
      try {
        if (fs.statSync(target).mtimeMs < cutoff) {
          fs.unlinkSync(target);
          removed++;
        }
      } catch (e) { /* 单个文件删不掉不影响其他文件 */ }
    });
  });
  if (removed) logEvent("jobs.sweep", { removed, retentionDays: days });
  return { removed, skipped: false };
}

/* 读取仓库根目录的 .env（可选，零依赖） */
try {
  const text = fs.readFileSync(path.join(__dirname, ".env"), "utf8");
  text.split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) {
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      process.env[m[1]] = v;
    }
  });
} catch (e) { }

/* 服务端日志目录用 DESK_LOG_DIR 覆盖（缺省 data/logs）。
 * 放在 .env 加载之后读取，这样写在 .env 里也能生效。 */
const LOG_DIR = process.env.DESK_LOG_DIR || path.join(__dirname, "data", "logs");
const LOG_FILE = path.join(LOG_DIR, "server.log");
function logEvent(event, data) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    try {
      if (fs.statSync(LOG_FILE).size > 5 * 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + ".1");
    } catch (e) { }
    fs.appendFileSync(LOG_FILE, JSON.stringify(Object.assign({ ts: new Date().toISOString(), event }, data || {})) + "\n", { mode: 0o600 });
  } catch (e) { }
}

const AUTH = require("./lib/auth");
const AI = require("./lib/ai");
const ROSTER = require("./lib/roster");
const ACCOUNT = require("./lib/account");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 8781);
const HOST = process.env.HOST || "127.0.0.1";
const IS_PROD = process.env.NODE_ENV === "production";
const TRUST_PROXY = process.env.DESK_TRUST_PROXY === "1";
const SECURE = process.env.DESK_SECURE === "0" ? false : (process.env.DESK_SECURE === "1" || IS_PROD);
const SESSION_MS = Math.max(1, Number(process.env.DESK_SESSION_HOURS || 72)) * 3600 * 1000;
const GRADE_LIMIT = Math.max(1, Number(process.env.DESK_GRADE_LIMIT || 120));
const LOGIN_LIMIT = Math.max(1, Number(process.env.DESK_LOGIN_LIMIT || 10));
// 批阅台读取配额：state 是重量级全量读，rev 只是元数据，分开计数。
// 都可用环境变量调整，便于部署时按窗口数放宽。
const DESK_READ_LIMIT = Math.max(1, Number(process.env.DESK_DESK_READ_LIMIT || 3600));
const DESK_REV_LIMIT = Math.max(1, Number(process.env.DESK_REV_LIMIT || 12000));
// 批改任务结果保留天数（data/jobs/<用户名>/*.json）；在 .env 加载之后读取，<= 0 表示永久保留。
const JOB_RETENTION_DAYS = (() => {
  const raw = process.env.DESK_JOB_RETENTION_DAYS;
  if (raw === undefined || String(raw).trim() === "") return 7;
  const days = Number(raw);
  return Number.isFinite(days) ? days : 7;
})();
const COOKIE = "desk_sid";
const PKG = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")); } catch (e) { return {}; }
})();
const VERSION = String(PKG.version || "0.0.0");

const SESSION_STORE = AUTH.createSessionStore({ ttlMs: SESSION_MS });
const SESSION_SWEEP_MS = AUTH.SESSION_SWEEP_MS;
const attempts = new Map();
const quotas = new Map();
const ocSessions = new Map();

/* ---------- helpers ---------- */
function now() { return Date.now(); }

function clientIp(req) {
  if (TRUST_PROXY) {
    const xff = req.headers["x-forwarded-for"];
    if (xff) return String(xff).split(",")[0].trim();
  }
  return req.socket.remoteAddress || "unknown";
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || "").split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
  res.setHeader("Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; " +
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if (SECURE) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
}

function json(res, code, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body)
  }, extra || {}));
  res.end(body);
}

function redirect(res, to) {
  res.writeHead(302, { Location: to, "Cache-Control": "no-store" });
  res.end();
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // 非浏览器客户端；SameSite 仍生效
  try {
    const host = TRUST_PROXY && req.headers["x-forwarded-host"] ? req.headers["x-forwarded-host"] : req.headers.host;
    return new URL(origin).host === host;
  } catch (e) {
    return false;
  }
}

/* ---------- GET /healthz（不需要登录） ----------
 * 给反向代理 / systemd / 容器探活用：不走会话校验，也不做同源检查（GET 无副作用）。
 * 只返回布尔值、进程运行时长、版本号和会话计数，不回显用户名、文件路径、模型配置或密钥。
 * data/ 不可写（或探测异常）时返回 503，方便负载均衡摘掉写不了盘的实例。
 */
let healthProbe = null; // { at, writable }，探测结果缓存 5 秒

function dataDirWritable() {
  const dir = path.join(ROOT, "data");
  const probe = path.join(dir, ".healthz-" + process.pid + "-" + crypto.randomBytes(4).toString("hex") + ".tmp");
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, "ok", { mode: 0o600 });
    fs.unlinkSync(probe);
    return true;
  } catch (e) {
    try { fs.unlinkSync(probe); } catch (e2) { }
    return false;
  }
}

function dataDirWritableCached() {
  const t = now();
  if (healthProbe && t - healthProbe.at < 5000) return healthProbe.writable;
  const writable = dataDirWritable();
  healthProbe = { at: t, writable };
  return writable;
}

function healthzBody() {
  let sessionCount = 0;
  try { sessionCount = SESSION_STORE.count(); } catch (e) { }
  const writable = dataDirWritableCached();
  return {
    ok: writable,
    uptime: Math.round(process.uptime()),
    version: VERSION,
    sessions: sessionCount,
    dataDirWritable: writable
  };
}

function handleHealthz(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return json(res, 405, { message: "Method Not Allowed" }, { Allow: "GET, HEAD" });
  }
  let body;
  try {
    body = healthzBody();
  } catch (e) {
    body = { ok: false, uptime: Math.round(process.uptime()), version: VERSION, sessions: 0, dataDirWritable: false };
  }
  const code = body.ok ? 200 : 503;
  if (req.method === "HEAD") {
    res.writeHead(code, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    res.end();
    return;
  }
  json(res, code, body);
}

function cookieFor(sid, maxAgeSec) {
  return COOKIE + "=" + encodeURIComponent(sid) +
    "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + maxAgeSec + (SECURE ? "; Secure" : "");
}

function createSession(username) {
  return SESSION_STORE.create(username);
}

function currentSession(req) {
  return SESSION_STORE.get(parseCookies(req)[COOKIE]);
}

function opencodeSession(username) {
  if (!ocSessions.has(username)) {
    ocSessions.set(username, "grading-desk-" + crypto.randomBytes(12).toString("hex"));
  }
  return ocSessions.get(username);
}

/* ---------- 账号改名：重复 / 不重名判定与内存键迁移 ---------- */

/**
 * 该账号是否有进行中的批改（只统计带 jobId 的任务，客户端每次批改都会带）。
 * 这类任务在完成时按「旧用户名」拼路径写 data/jobs/...，改名会让结果写到不存在的旧目录，
 * 所以有任务在跑时直接拒绝改名（409），让用户等批改完成后再改。
 */
function userHasActiveJob(username) {
  const prefix = String(username) + ":";
  for (const key of ACTIVE_JOBS) {
    if (String(key).indexOf(prefix) === 0) return true;
  }
  return false;
}

/** 改名成功后让旧用户名下的所有会话失效（含当前请求用的这个 sid）。 */
function dropUserSessions(username) {
  let removed = 0;
  for (const entry of SESSION_STORE.sessions) {
    const sid = entry[0];
    const session = entry[1];
    if (session && session.username === username) {
      SESSION_STORE.sessions.delete(sid);
      removed++;
    }
  }
  return removed;
}

/**
 * 内存里按用户名做键的表同步改名：
 * - quotas 的键形如 "grade:<用户名>"（登录限流的 "login:<ip>" 不受影响）；
 * - ocSessions 保持同一个值，改名后 x-opencode-session 对该账号仍然稳定。
 */
function migrateUserScopedKeys(from, to) {
  const suffix = ":" + String(from);
  const moves = [];
  for (const key of quotas.keys()) {
    if (key.length > suffix.length && key.slice(-suffix.length) === suffix) {
      moves.push([key, key.slice(0, key.length - String(from).length) + String(to)]);
    }
  }
  moves.forEach((pair) => {
    const rec = quotas.get(pair[0]);
    quotas.delete(pair[0]);
    if (rec !== undefined && !quotas.has(pair[1])) quotas.set(pair[1], rec);
  });
  if (ocSessions.has(from)) {
    const value = ocSessions.get(from);
    ocSessions.delete(from);
    if (!ocSessions.has(to)) ocSessions.set(to, value);
  }
  return moves.length;
}

function validImages(list, max) {
  if (!Array.isArray(list) || !list.length || list.length > (max || 6)) return false;
  return list.every(function (u) {
    return typeof u === "string" &&
      /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(u) &&
      u.length <= 12 * 1024 * 1024;
  });
}

function bump(map, key, limit, windowMs) {
  const rec = map.get(key);
  if (!rec || rec.reset < now()) {
    map.set(key, { n: 1, reset: now() + windowMs });
    return true;
  }
  rec.n++;
  return rec.n <= limit;
}

/** 配额窗口剩余秒数，用于 429 的 Retry-After（客户端据此退避而不是盲重试）。 */
function retryAfterSeconds(map, key) {
  const rec = map.get(key);
  if (!rec) return 60;
  return Math.max(1, Math.ceil((rec.reset - now()) / 1000));
}

/* ---------- 静态文件 ---------- */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

const PUBLIC_PATHS = new Set(["/login", "/login.html", "/assets/login.css", "/assets/login.js"]);

function serveFile(req, res, pathname) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  if (rel === "/login") rel = "/login.html";
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); res.end("Forbidden"); return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404); res.end("Not Found"); return; }
    const ext = path.extname(filePath).toLowerCase();
    const isHtml = ext === ".html";
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      // HTML 每次都不缓存；JS/CSS 允许缓存但每次回源校验（no-cache），
      // 避免部署后最长 120 秒内仍用旧脚本（旧逻辑可能不认识新设置项）。
      "Cache-Control": isHtml ? "no-store" : "no-cache",
      "X-Content-Type-Options": "nosniff"
    };
    if (req.method === "HEAD") { res.writeHead(200, headers); res.end(); return; }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ---------- API ---------- */
async function handleLogin(req, res) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  const ip = clientIp(req);
  if (!bump(attempts, "login:" + ip, LOGIN_LIMIT, 10 * 60 * 1000)) {
    return json(res, 429, { message: "尝试次数过多，请 10 分钟后再试" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 8 * 1024));
  } catch (e) {
    return json(res, 400, { message: "请求格式不正确" });
  }
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!username || !password) return json(res, 400, { message: "请输入用户名和密码" });

  const users = AUTH.loadUsers();
  const user = users[username];
  if (!user || !AUTH.verify(user, password)) {
    return json(res, 401, { message: "用户名或密码错误" });
  }
  attempts.delete("login:" + ip);
  const sid = createSession(username);
  json(res, 200, { user: { username, name: user.name || username } }, {
    "Set-Cookie": cookieFor(sid, Math.floor(SESSION_MS / 1000))
  });
}

function handleLogout(req, res) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  const sid = parseCookies(req)[COOKIE];
  if (sid) SESSION_STORE.remove(sid);
  json(res, 200, { ok: true }, { "Set-Cookie": cookieFor("", 0) });
}

/* ---------- POST /api/account/rename：登录用户自助改用户名 ----------
 * 与其它写接口一致：POST + sameOrigin + 限流 + 会话校验；另外校验当前密码。
 * 数据迁移在 lib/account.js 里原子完成（失败回滚），这里只负责：
 *   - 有进行中的批改时拒绝（409），避免任务结果写到旧路径；
 *   - 成功后让旧用户名的会话全部失效，并给新用户名签发新会话（Set-Cookie）；
 *   - 迁移内存里的 ocSessions 与限流键。
 */
async function handleAccountRename(req, res, session) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  const oldName = session.username;
  if (!bump(quotas, "rename:" + oldName, 5, 3600 * 1000)) {
    return json(res, 429, { message: "改名过于频繁，请 1 小时后再试" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 8 * 1024));
  } catch (e) {
    return json(res, 400, { message: "请求格式不正确" });
  }
  const newUsername = String(body.newUsername || "").trim();
  const password = String(body.password || "");
  if (!newUsername) return json(res, 400, { message: "请输入新用户名" });
  if (!password) return json(res, 400, { message: "请输入当前密码" });
  if (newUsername === oldName) return json(res, 400, { message: "新用户名与当前用户名相同" });
  if (userHasActiveJob(oldName)) {
    return json(res, 409, {
      message: "还有批改任务正在进行中，等全部完成后再改名",
      code: "active_jobs"
    });
  }

  const started = Date.now();
  let out;
  try {
    out = await ACCOUNT.renameUser(oldName, newUsername, { password });
  } catch (e) {
    const code = (e && e.code) || "rename_failed";
    const status = code === "BAD_PASSWORD" ? 403
      : code === "USER_NOT_FOUND" ? 404
        : code === "USER_EXISTS" || code === "TARGET_EXISTS" ? 409
          : code === "INVALID_USERNAME" ? 400
            : 500;
    logEvent("account.rename.error", { user: oldName, code, message: e && e.message, durationMs: Date.now() - started });
    return json(res, status, { message: (e && e.message) || "改名失败", code });
  }

  // 旧会话全部失效（含当前 sid），再为新用户名签发新会话。
  const dropped = dropUserSessions(oldName);
  migrateUserScopedKeys(oldName, out.username);
  const sid = createSession(out.username);
  logEvent("account.rename", {
    from: oldName,
    to: out.username,
    steps: out.steps,
    sessionsDropped: dropped,
    durationMs: Date.now() - started
  });
  json(res, 200, { username: out.username, name: out.name || out.username }, {
    "Set-Cookie": cookieFor(sid, Math.floor(SESSION_MS / 1000))
  });
}

/* ---------- POST /api/account/password：登录用户自助修改密码 ----------
 * 与其它写接口一致：POST + sameOrigin + 限流（每账号每小时 5 次）+ 会话校验；
 * 请求体很小（8KB），只接受 {currentPassword, newPassword}。
 * 成功后：
 *   - users.json 用新 salt + hashPassword 重写（lib/auth.js setPassword，进程内串行锁 + tmp/rename）；
 *   - 该账号其它会话全部失效，当前会话保留（当前窗口不用重新登录）；
 *   - 清掉 ocSessions 缓存，让下次模型调用重建 x-opencode-session；
 *   - 只记 account.password 日志（用户名 + 耗时），不记录任何密码。
 */
async function handleAccountPassword(req, res, session) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  const username = session.username;
  if (!bump(quotas, "password:" + username, 5, 3600 * 1000)) {
    return json(res, 429, {
      message: "改密次数过多，请 1 小时后再试",
      code: "rate_limited"
    }, { "Retry-After": String(retryAfterSeconds(quotas, "password:" + username)) });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 8 * 1024));
  } catch (e) {
    return json(res, 400, { message: "请求格式不正确或内容过大" });
  }
  const currentPassword = String((body && body.currentPassword) || "");
  const newPassword = String((body && body.newPassword) || "");
  if (!currentPassword) return json(res, 400, { message: "请输入当前密码" });
  if (!newPassword) return json(res, 400, { message: "请输入新密码" });
  if (!AUTH.validPassword(newPassword)) {
    return json(res, 400, { message: "新密码至少 " + AUTH.MIN_PASSWORD_LENGTH + " 位" });
  }

  const users = AUTH.loadUsers();
  const user = users[username];
  if (!user) return json(res, 404, { message: "没有这个账号" });
  if (!AUTH.verify(user, currentPassword)) {
    return json(res, 403, { message: "当前密码不正确" });
  }

  const started = Date.now();
  try {
    await AUTH.setPassword(username, newPassword);
  } catch (e) {
    const code = (e && e.code) || "password_failed";
    logEvent("account.password.error", { user: username, code, durationMs: Date.now() - started });
    return json(res, code === "INVALID_PASSWORD" ? 400 : 500, { message: (e && e.message) || "修改密码失败", code });
  }

  // 只让「其它会话」失效：当前 sid 继续有效。ocSessions 丢掉，下次调用模型时重建。
  const currentSid = parseCookies(req)[COOKIE];
  const dropped = SESSION_STORE.removeOthers(username, currentSid);
  ocSessions.delete(username);
  logEvent("account.password", {
    user: username,
    sessionsDropped: dropped,
    durationMs: Date.now() - started
  });
  json(res, 200, { ok: true, username, sessionsDropped: dropped });
}

/* ---------- response_format 降级（仅非 DeepSeek 官方服务商） ----------
 * 部分 OpenAI 兼容服务商不认 response_format，直接 4xx 拒收，一整份批改就白跑了。
 * 处理原则：
 *   1. DeepSeek 官方（host 为 api.deepseek.com 及其子域，或 preset=deepseek）绝不自动降级：
 *      它的 JSON Output 是文档化能力，命中这类报错说明是别的问题，原样报错给用户；
 *   2. 其它服务商：把该账号的 jsonMode 持久化为 false（写 data/ai.json），
 *      同一请求内用新配置重试一次；之后所有请求都不再带 response_format，
 *      不是「每次调用都重试一遍」；
 *   3. 只降级一次：重试仍失败就正常报错，不会再走这条路。
 */
function disableJsonModeFor(username, cfg) {
  try {
    /* 用已解析的 cfg 回填全部字段：saveUserConfig 会重新加密 apiKey；
       万一 apiKey 为空它也会用旧的 keyEnc 兜底，两条路都不会把密钥弄丢。
       reasoning 故意不传 —— saveUserConfig 会保留旧值，避免把「升级前没配过思考强度」
       的老账号悄悄写成显式默认值而改变 OCR 的回退行为。 */
    AI.saveUserConfig(username, {
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      preset: cfg.preset || "custom",
      apiKey: cfg.apiKey,
      jsonMode: false
    });
    let host = "";
    try { host = new URL(String(cfg.baseUrl || "")).hostname; } catch (e) { }
    logEvent("ai.jsonMode.disabled", { user: username, host, preset: cfg.preset || "custom" });
    console.warn("[json] " + (host || cfg.baseUrl) + " 不支持 response_format，已为账号 " + username + " 关闭 JSON 模式");
    return true;
  } catch (e) {
    logEvent("ai.jsonMode.disable_failed", { user: username, message: String((e && e.message) || e) });
    console.error("[json] 关闭 JSON 模式失败：" + ((e && e.message) || e));
    return false;
  }
}

async function runWithJsonFallback(username, cfg, run) {
  try {
    return { out: await run(cfg), jsonModeDisabled: false };
  } catch (e) {
    // 判定抽到 lib/ai.js：官方（hostname / preset）为 DeepSeek 时原样抛出，绝不降级。
    if (!AI.shouldDisableJsonMode(cfg, e)) throw e;
    if (!disableJsonModeFor(username, cfg)) throw e;         // 落盘失败就别假装成功
    const out = await run(Object.assign({}, cfg, { jsonMode: false }));
    return { out: out, jsonModeDisabled: true };
  }
}

async function handleGrade(req, res, session) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  if (!bump(quotas, "grade:" + session.username, GRADE_LIMIT, 3600 * 1000)) {
    return json(res, 429, { message: "本小时批改次数已达上限" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 20 * 1024 * 1024));
  } catch (e) {
    return json(res, e.message === "PAYLOAD_TOO_LARGE" ? 413 : 400, { message: "请求格式不正确或内容过大" });
  }
  const paras = Array.isArray(body.paras) ? body.paras.map((p) => String(p)) : [];
  const text = paras.join("\n");
  if (!paras.length || !text.trim()) return json(res, 400, { message: "没有可批改的文本" });
  if (text.length > 12000) return json(res, 413, { message: "文本过长（上限 12000 字符）" });
  const prompt = String(body.prompt || "");
  if (prompt.length < 20) return json(res, 400, { message: "系统提示词为空" });
  const images = Array.isArray(body.images) ? body.images : [];
  if (images.length > 1) return json(res, 400, { message: "一份作文只能带一张原图" });
  if (images.length && !validImages(images, 1)) {
    return json(res, 400, { message: "原图格式不正确（需要 png/jpg/webp，单张 ≤ 12MB）" });
  }

  const cfg = AI.resolveConfig(session.username);
  if (!cfg) return json(res, 503, { message: "模型未配置", code: "not_configured" });
  const requestId = crypto.randomBytes(6).toString("hex");
  const jobId = /^[A-Za-z0-9_-]{8,80}$/.test(String(body.jobId || "")) ? String(body.jobId) : "";
  if (jobId) ACTIVE_JOBS.add(activeKey(session.username, jobId));
  const started = Date.now();
  logEvent("grade.start", { requestId, jobId, user: session.username, model: cfg.model, images: images.length, textLength: text.length });
  try {
    const run = await runWithJsonFallback(session.username, cfg, function (c) {
      return AI.grade(c, {
        assignment: body.assignment || {},
        student: body.student || {},
        paras,
        images,
        prompt
      }, opencodeSession(session.username));
    });
    const out = run.out;
    logEvent("grade.ok", {
      requestId, jobId, user: session.username, model: out.model, durationMs: Date.now() - started,
      input: out.usage && out.usage.prompt_tokens, output: out.usage && out.usage.completion_tokens
    });
    if (jobId) writeJob(session.username, jobId, { ok: true, result: out.result, model: out.model, usage: out.usage, requestId, finishedAt: new Date().toISOString() });
    const payload = { result: out.result, model: out.model, usage: out.usage, requestId };
    /* 告诉前端：该服务商的 JSON 模式已被永久关掉，弹一次提示即可（不需要用户操作）。 */
    if (run.jsonModeDisabled) payload.jsonModeDisabled = true;
    json(res, 200, payload);
  } catch (e) {
    logEvent("grade.error", { requestId, jobId, user: session.username, durationMs: Date.now() - started, message: e.message, code: e.code || "" });
    if (jobId) writeJob(session.username, jobId, { ok: false, message: e.message || "批改失败", requestId, finishedAt: new Date().toISOString() });
    console.error("[grade]", requestId, e.message);
    json(res, 502, { message: e.message || "批改失败", requestId });
  } finally {
    if (jobId) ACTIVE_JOBS.delete(activeKey(session.username, jobId));
  }
}

async function handleAIConfig(req, res, session) {
  if (req.method === "GET") return json(res, 200, AI.publicInfo(session.username));
  if (req.method === "DELETE") {
    AI.clearUserConfig(session.username);
    return json(res, 200, AI.publicInfo(session.username));
  }
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  if (!bump(quotas, "config:" + session.username, 60, 3600 * 1000)) {
    return json(res, 429, { message: "操作过于频繁" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 16 * 1024));
  } catch (e) {
    return json(res, 400, { message: "请求格式不正确" });
  }
  const baseUrl = String(body.baseUrl || "").trim();
  const model = String(body.model || "").trim();
  const apiKey = String(body.apiKey || "").trim();
  if (!baseUrl || !model) return json(res, 400, { message: "Base URL 与模型名不能为空" });
  try {
    const u = new URL(baseUrl);
    if (!/^https?:$/.test(u.protocol)) throw new Error("只支持 http / https");
    if (u.username || u.password) throw new Error("Base URL 不能包含账号密码");
  } catch (e) {
    return json(res, 400, { message: "Base URL 格式不正确：" + e.message });
  }
  const saved = AI.getUserConfig(session.username);
  /* 服务商不支持 response_format 时 jsonMode 会被自动关掉并持久化（见 disableJsonModeFor）。
     用户只改模型名 / 思考强度时不要把开关悄悄改回 true —— 只有换了 Base URL（等于换服务商）
     才重新尝试 JSON 模式；以后设置页加开关时，显式传 jsonMode 的请求优先。 */
  const sameBase = !!(saved && saved.baseUrl === baseUrl);
  const nextJsonMode = Object.prototype.hasOwnProperty.call(body, "jsonMode")
    ? body.jsonMode !== false
    : (sameBase ? saved.jsonMode !== false : true);
  const next = {
    baseUrl,
    model,
    preset: String(body.preset || "custom"),
    apiKey: apiKey || (saved ? saved.apiKey : ""),
    jsonMode: nextJsonMode
  };
  // 思考强度按白名单校验：非法值统一回落到默认值（与 lib/ai.js 一致，不返回 400），
  // 响应里的 publicInfo 会带回实际保存的值；请求里没有这个字段时保留旧配置。
  if (Object.prototype.hasOwnProperty.call(body, "reasoning")) {
    next.reasoning = AI.normalizeReasoning(body.reasoning, saved && saved.reasoning);
  }
  AI.saveUserConfig(session.username, next);
  json(res, 200, AI.publicInfo(session.username));
}

async function handleAITest(req, res, session) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  if (!bump(quotas, "test:" + session.username, 30, 3600 * 1000)) {
    return json(res, 429, { message: "测试过于频繁" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 16 * 1024));
  } catch (e) {
    return json(res, 400, { message: "请求格式不正确" });
  }
  const saved = AI.getUserConfig(session.username) || {};
  const baseUrl = String(body.baseUrl || saved.baseUrl || "").trim();
  const model = String(body.model || saved.model || "").trim();
  const apiKey = String(body.apiKey || saved.apiKey || "").trim();
  if (!baseUrl || !model) return json(res, 400, { message: "先填写 Base URL 与模型名" });
  try {
    const out = await AI.testConnection({ baseUrl, model, apiKey, jsonMode: false, preset: body.preset || "custom" }, opencodeSession(session.username));
    json(res, 200, out);
  } catch (e) {
    json(res, 200, { ok: false, message: e.message });
  }
}


/* ---------- 图片识别 / 题目解析 / 提示词 ---------- */
async function handleImages(req, res, session, mode) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  const quotaKey = mode + ":" + session.username;
  const limit = mode === "ocr" ? 120 : mode === "topic" ? 40 : 60;
  if (!bump(quotas, quotaKey, limit, 3600 * 1000)) {
    return json(res, 429, { message: "本小时请求次数已达上限" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 32 * 1024 * 1024));
  } catch (e) {
    return json(res, e.message === "PAYLOAD_TOO_LARGE" ? 413 : 400, { message: "请求过大或格式不正确" });
  }
  const cfg = AI.resolveConfig(session.username);
  if (!cfg) return json(res, 503, { message: "模型未配置", code: "not_configured" });
  const requestId = crypto.randomBytes(6).toString("hex");
  const started = Date.now();
  logEvent(mode + ".start", { requestId, user: session.username, model: cfg.model, images: Array.isArray(body.images) ? body.images.length : 0 });

  try {
    if (mode === "ocr") {
      if (!validImages(body.images, 6)) return json(res, 400, { message: "需要 1–6 张 png/jpg/webp 图片" });
      const run = await runWithJsonFallback(session.username, cfg, function (c) {
        return AI.ocr(c, body.images, opencodeSession(session.username));
      });
      const out = run.out;
      logEvent("ocr.ok", { requestId, user: session.username, durationMs: Date.now() - started, paras: (out.paras || []).length, input: out.usage && out.usage.prompt_tokens, output: out.usage && out.usage.completion_tokens });
      return json(res, 200, run.jsonModeDisabled ? Object.assign({}, out, { jsonModeDisabled: true }) : out);
    }
    if (mode === "topic") {
      if (!validImages(body.images, 4)) return json(res, 400, { message: "需要 1–4 张题目图片" });
      const run = await runWithJsonFallback(session.username, cfg, function (c) {
        return AI.parseTopic(c, body.images, opencodeSession(session.username));
      });
      const out = run.out;
      logEvent("topic.ok", { requestId, user: session.username, durationMs: Date.now() - started, input: out.usage && out.usage.prompt_tokens, output: out.usage && out.usage.completion_tokens });
      return json(res, 200, run.jsonModeDisabled ? Object.assign({}, out, { jsonModeDisabled: true }) : out);
    }
    const assignment = body.assignment || {};
    if (!String(assignment.title || "").trim() || !String(assignment.requirement || "").trim()) {
      return json(res, 400, { message: "先填写作文题目与要求" });
    }
    const run = await runWithJsonFallback(session.username, cfg, function (c) {
      return AI.promptDraft(c, {
        assignment: assignment,
        basePrompt: String(body.basePrompt || "").slice(0, 20000)
      }, opencodeSession(session.username));
    });
    const out = run.out;
    logEvent("prompt.ok", { requestId, user: session.username, durationMs: Date.now() - started, input: out.usage && out.usage.prompt_tokens, output: out.usage && out.usage.completion_tokens });
    return json(res, 200, run.jsonModeDisabled ? Object.assign({}, out, { jsonModeDisabled: true }) : out);
  } catch (e) {
    logEvent(mode + ".error", { requestId, user: session.username, durationMs: Date.now() - started, message: e.message, code: e.code || "" });
    console.error("[" + mode + "]", requestId, e.message);
    return json(res, 502, { message: e.message || "模型调用失败" });
  }
}

/* ---------- 学生名单（按账号隔离） ---------- */
async function handleRoster(req, res, session, id) {
  if (req.method === "GET") return json(res, 200, ROSTER.list(session.username));
  if (req.method === "DELETE") {
    if (!id) return json(res, 400, { message: "缺少学生 id" });
    ROSTER.remove(session.username, id);
    return json(res, 200, ROSTER.list(session.username));
  }
  if (req.method === "POST" || req.method === "PATCH") {
    if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
    if (!bump(quotas, "roster:" + session.username, 120, 3600 * 1000)) {
      return json(res, 429, { message: "操作过于频繁" });
    }
    let body;
    try {
      body = JSON.parse(await readBody(req, 16 * 1024));
    } catch (e) {
      return json(res, 400, { message: "请求格式不正确" });
    }
    if (id) body.id = id;
    try {
      const student = ROSTER.upsert(session.username, body);
      const list = ROSTER.list(session.username);
      return json(res, 200, { student: student, students: list.students, classes: list.classes });
    } catch (e) {
      return json(res, 400, { message: e.message });
    }
  }
  return json(res, 405, { message: "Method Not Allowed" });
}

/* ---------- 批阅台数据（按账号服务端保存 / 跨窗口同步） ---------- */
/**
 * 扫描件读取：GET /api/desk/asset/<hash>.<ext>
 * 只允许读取当前会话账号自己的 data/assets/<user>/，跨账号一律 404。
 */
function handleDeskAsset(req, res, session, name) {
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { message: "Method Not Allowed" });
  const file = DESK.assetPath(session.username, name);
  if (!file) return json(res, 404, { message: "Not Found" });
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return json(res, 404, { message: "Not Found" });
    const ext = path.extname(file).toLowerCase();
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff"
    };
    if (req.method === "HEAD") { res.writeHead(200, headers); res.end(); return; }
    res.writeHead(200, headers);
    fs.createReadStream(file).on("error", () => { try { res.destroy(); } catch (e) { } }).pipe(res);
  });
}

async function handleDesk(req, res, session, action) {
  if (req.method === "GET") {
    // rev 只是轻量元数据（可走 lib/desk.js 的内存缓存），单独计数并放宽额度；
    // 全量 state 仍走 desk-read 桶。两者都带 Retry-After 便于客户端退避。
    const bucket = (action === "rev" ? "desk-rev:" : "desk-read:") + session.username;
    const limit = action === "rev" ? DESK_REV_LIMIT : DESK_READ_LIMIT;
    if (!bump(quotas, bucket, limit, 3600 * 1000)) {
      return json(res, 429, { message: "读取过于频繁" }, { "Retry-After": String(retryAfterSeconds(quotas, bucket)) });
    }
    if (action === "rev") return json(res, 200, DESK.rev(session.username));
    return json(res, 200, DESK.get(session.username));
  }
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  if (!bump(quotas, "desk-write:" + session.username, 2400, 3600 * 1000)) {
    return json(res, 429, { message: "保存过于频繁" });
  }
  if (action === "reset") {
    const r = await DESK.reset(session.username);
    logEvent("desk.reset", { user: session.username, rev: r.rev });
    return json(res, 200, r);
  }
  if (action !== "sync") return json(res, 404, { message: "Not Found" });

  let body;
  try {
    body = JSON.parse(await readBody(req, 48 * 1024 * 1024));
  } catch (e) {
    return json(res, e.message === "PAYLOAD_TOO_LARGE" ? 413 : 400, { message: "请求过大或格式不正确" });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(res, 400, { message: "数据格式不正确" });
  }
  const started = Date.now();
  try {
    const r = await DESK.applySync(session.username, body);
    logEvent("desk.sync", {
      user: session.username, rev: r.rev,
      upsertAssignments: Array.isArray(body.upsertAssignments) ? body.upsertAssignments.length : 0,
      upsertSubmissions: Array.isArray(body.upsertSubmissions) ? body.upsertSubmissions.length : 0,
      removeAssignments: Array.isArray(body.removeAssignments) ? body.removeAssignments.length : 0,
      removeSubmissions: Array.isArray(body.removeSubmissions) ? body.removeSubmissions.length : 0,
      durationMs: Date.now() - started
    });
    return json(res, 200, { rev: r.rev, updatedAt: r.updatedAt, scans: r.scans || {} });
  } catch (e) {
    logEvent("desk.sync.error", { user: session.username, message: e.message, durationMs: Date.now() - started });
    return json(res, 500, { message: "服务器保存失败：" + e.message });
  }
}

/* ---------- HTML → PDF（Chromium，文字可复制） ---------- */
function findChrome() {
  const candidates = [
    process.env.DESK_CHROME_PATH,
    process.env.CHROME_PATH,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/lib/chromium/chromium",
    "/usr/lib/chromium-browser/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/microsoft-edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

/**
 * 统计 PDF 页数，供前端做「≤1 面 / >2 面」提示与行距档位判断。
 * Chromium 输出的是未压缩的对象结构，直接数 /Type /Page 即可（排除 /Type /Pages）。
 * 任何解析异常都返回 0，表示「页数未知」，不阻断导出。
 */
function countPdfPages(buf) {
  try {
    const text = buf.toString("latin1");
    const pageObjs = text.match(/\/Type\s*\/Page(?![s])/g);
    if (pageObjs && pageObjs.length) return pageObjs.length;
    // 兜底：从 /Count 取一个最大值（文档级 Pages 节点的子页数）。
    let max = 0;
    const re = /\/Count\s+(\d+)/g;
    let m;
    while ((m = re.exec(text))) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return max;
  } catch (e) {
    return 0;
  }
}

function sanitizePdfHtml(input) {
  let html = String(input || "");
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  html = html.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">';
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head([^>]*)>/i, "<head$1>" + csp);
  } else {
    html = "<!doctype html><html><head>" + csp + "</head><body>" + html + "</body></html>";
  }
  return html;
}

async function handlePdf(req, res, session) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  if (!bump(quotas, "pdf:" + session.username, 30, 3600 * 1000)) {
    return json(res, 429, { message: "本小时 PDF 导出次数已达上限" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 8 * 1024 * 1024));
  } catch (e) {
    return json(res, e.message === "PAYLOAD_TOO_LARGE" ? 413 : 400, { message: "请求过大或格式不正确" });
  }
  const started = Date.now();
  const chrome = findChrome();
  if (!chrome) {
    return json(res, 503, { message: "服务器未安装 Chromium，无法生成可复制文字的 PDF；请安装 Chromium 或设置 DESK_CHROME_PATH" });
  }
  const html = sanitizePdfHtml(body.html);
  if (html.length < 100 || html.length > 8 * 1024 * 1024) {
    return json(res, 400, { message: "PDF 内容为空或过大" });
  }
  const name = String(body.name || "report").replace(/[\\/:*?"<>|]/g, "-").slice(0, 80) || "report";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desk-pdf-"));
  const htmlPath = path.join(dir, "doc.html");
  const pdfPath = path.join(dir, "doc.pdf");
  try {
    fs.writeFileSync(htmlPath, html, "utf8");
    const args = [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-extensions",
      "--disable-background-networking",
      "--no-pdf-header-footer",
      "--run-all-compositor-stages-before-draw",
      "--virtual-time-budget=3000",
      "--user-data-dir=" + path.join(dir, "profile"),
      "--print-to-pdf=" + pdfPath,
      pathToFileURL(htmlPath).href
    ];
    /* Windows / 受限沙箱里偶发 spawn EPERM、EACCES：浏览器本身没问题
       （同一条命令行在别的进程里能跑通），是当前进程拉起子进程的权限被宿主临时拒绝。
       这类失败是瞬时的，重试一次通常就能成功，不该直接让老师看到"PDF 生成失败"。
       判定看 syscall 而不是 errno：Node 的 spawn 错误 errno 是有限负数
       （EACCES 为 -13，EPERM 为 -1），写 `!Number.isFinite(e.errno)` 会让分支永不成立。
       只有 syscall 以 spawn 开头才是「拉进程被拒」；浏览器自己退出非 0 是另一种情况，
       不重试。判定抽到 lib/spawn.js，便于单测。 */
    let attempt = 0;
    for (;;) {
      attempt++;
      try {
        await execFileAsync(chrome, args, { timeout: 45000, maxBuffer: 8 * 1024 * 1024 });
        break;
      } catch (e) {
        const transientSpawn = isSpawnDeniedError(e);
        if (transientSpawn && attempt < 3) {
          logEvent("pdf.spawn.retry", { user: session.username, attempt });
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
        if (transientSpawn) {
          const err = new Error("无法启动浏览器进程（spawn " + (e.code || "EPERM") + "）。这是宿主权限/沙箱限制，不是 Chrome 安装问题：" +
            "请把本服务放到正常权限下运行（例如 NSSM 服务或计划任务），或确认安全软件未拦截子进程创建");
          err.code = "SPAWN_DENIED";
          throw err;
        }
        throw e;
      }
    }
    if (!fs.existsSync(pdfPath)) throw new Error("Chromium 没有生成 PDF");
    const buf = fs.readFileSync(pdfPath);
    if (buf.slice(0, 5).toString() !== "%PDF-") throw new Error("生成的文件不是 PDF");
    /* 页数：给前端做「≤1 面 / >2 面」提示，并据此决定是否收紧行距。
       Chromium 输出的是未压缩对象结构，数 /Type /Page（排除 /Pages）即可；
       数不出来就回 0，前端按「未知」处理，不阻断导出。 */
    const pages = countPdfPages(buf);
    res.writeHead(200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": "attachment; filename=\"report.pdf\"; filename*=UTF-8''" + encodeURIComponent(name) + ".pdf",
      "Content-Length": buf.length,
      "Cache-Control": "no-store",
      "X-Pdf-Pages": String(pages)
    });
    res.end(buf);
    logEvent("pdf.ok", { user: session.username, bytes: buf.length, pages, durationMs: Date.now() - started });
  } catch (e) {
    // 失败要能诊断：把 Chromium 的真实原因透出去，但去掉临时目录/可执行文件等绝对路径，
    // 只保留可读的错误文本（如 "Chromium 没有生成 PDF" 或 stderr 摘要）。
    // execFile 的报错首行是 "Command failed: <命令行>"，命令行又长又含路径，丢掉它，
    // 优先保留 Chromium 自己的 stderr（真正有用的那句话）。
    // SPAWN_DENIED 是我们自己写的可操作提示，不做路径清洗与截断，原样透出。
    if (e && e.code === "SPAWN_DENIED") {
      logEvent("pdf.error", { user: session.username, durationMs: Date.now() - started, message: "spawn denied" });
      console.error("[pdf] spawn denied —— 当前进程无权创建子进程");
      if (res.headersSent) { try { res.end(); } catch (err) { } return; }
      return json(res, 500, { message: "PDF 生成失败：" + e.message, code: "spawn_denied" });
    }
    const lines = String((e && e.message) || "PDF 渲染器异常")
      .split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const kept = lines.filter((line) => !/^Command failed:/i.test(line));
    const reason = kept.length ? kept.join(" ")
      : e && e.signal ? "Chromium 渲染失败（" + e.signal + "）"
        : e && Number.isFinite(e.code) ? "Chromium 渲染失败（exit " + e.code + "）"
          : lines.join(" ") || "PDF 渲染器异常";
    const detail = reason
      .split(dir).join("<临时目录>")
      .replace(/(^|[\s"'=:(])(\/[^\s"']+|[A-Za-z]:\\[^\s"']+)/g, "$1<路径>")
      .replace(/\s+/g, " ")
      .trim().slice(0, 200) || "PDF 渲染器异常";
    logEvent("pdf.error", { user: session.username, durationMs: Date.now() - started, message: detail });
    console.error("[pdf]", detail);
    if (res.headersSent) { try { res.end(); } catch (err) { } return; }
    return json(res, 500, { message: "PDF 生成失败：" + detail });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { }
  }
}

async function handleJob(req, res, session, jobId) {
  if (req.method !== "GET") return json(res, 405, { message: "Method Not Allowed" });
  if (!bump(quotas, "job:" + session.username, 1200, 3600 * 1000)) {
    return json(res, 429, { message: "查询过于频繁" });
  }
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(jobId || ""))) return json(res, 400, { message: "jobId 不合法" });
  // 轮询用于刷新后自动续接批改结果：响应不能被缓存，否则会一直读到 202。
  res.setHeader("Cache-Control", "no-store");
  try {
    // 先看服务端任务是否还在跑：进行中一律回 202，避免把上一次同名任务的结果当成这次的结果。
    if (ACTIVE_JOBS.has(activeKey(session.username, jobId))) return json(res, 202, { pending: true });
    // 路径只用当前会话的用户名拼：拿别人的 jobId 查不到文件，统一按 404 处理，不泄露是否存在。
    const file = jobPath(session.username, jobId);
    if (!file.startsWith(JOBS_DIR + path.sep)) return json(res, 404, { message: "批改结果不存在" });
    if (!fs.existsSync(file)) {
      return json(res, 404, { message: "批改结果不存在或服务已重启，请重试" });
    }
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return json(res, 200, data);
  } catch (e) {
    return json(res, 500, { message: "读取批改结果失败" });
  }
}

async function handleModels(req, res, session) {
  if (req.method !== "POST") return json(res, 405, { message: "Method Not Allowed" });
  if (!sameOrigin(req)) return json(res, 403, { message: "跨站请求被拒绝" });
  if (!bump(quotas, "models:" + session.username, 60, 3600 * 1000)) {
    return json(res, 429, { message: "本小时获取模型列表次数已达上限" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 16 * 1024));
  } catch (e) {
    return json(res, 400, { message: "请求格式不正确" });
  }
  const saved = AI.resolveConfig(session.username) || {};
  const cfg = {
    baseUrl: String(body.baseUrl || saved.baseUrl || ""),
    model: String(body.model || saved.model || ""),
    preset: String(body.preset || saved.preset || "custom"),
    apiKey: String(body.apiKey || saved.apiKey || ""),
    jsonMode: true
  };
  if (!cfg.baseUrl) return json(res, 400, { message: "先填写 Base URL" });
  try {
    const out = await AI.listModels(cfg, opencodeSession(session.username));
    json(res, 200, out);
  } catch (e) {
    console.error("[models]", e.message);
    json(res, 502, { message: e.message || "获取模型列表失败" });
  }
}

/* ---------- 请求入口 ---------- */
function handle(req, res) {
  securityHeaders(res);
  const url = new URL(req.url, "http://x");
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (e) {
    res.writeHead(400); res.end("Bad Request"); return;
  }

  // 健康检查：必须在登录拦截之前，且不依赖 /api/ 前缀。
  if (pathname === "/healthz") return handleHealthz(req, res);

  if (pathname.startsWith("/api/")) {
    if (pathname === "/api/login") return handleLogin(req, res).catch(fail(res));
    if (pathname === "/api/logout") return handleLogout(req, res);
    if (pathname === "/api/health") return json(res, 200, { ok: true });

    const session = currentSession(req);
    if (!session) return json(res, 401, { message: "未登录" });
    if (pathname === "/api/me") return json(res, 200, { user: { username: session.username, name: (AUTH.loadUsers()[session.username] || {}).name || session.username }, demo: !IS_PROD });
    if (pathname === "/api/account/rename") return handleAccountRename(req, res, session).catch(fail(res));
    if (pathname === "/api/account/password") return handleAccountPassword(req, res, session).catch(fail(res));
    if (pathname === "/api/ai-config") return handleAIConfig(req, res, session).catch(fail(res));
    if (pathname === "/api/ai-test") return handleAITest(req, res, session).catch(fail(res));
    if (pathname === "/api/grade") return handleGrade(req, res, session).catch(fail(res));
    if (pathname === "/api/ocr") return handleImages(req, res, session, "ocr").catch(fail(res));
    if (pathname === "/api/parse-topic") return handleImages(req, res, session, "topic").catch(fail(res));
    if (pathname === "/api/prompt-draft") return handleImages(req, res, session, "prompt").catch(fail(res));
    if (pathname === "/api/pdf") return handlePdf(req, res, session).catch(fail(res));
    if (pathname === "/api/models") return handleModels(req, res, session).catch(fail(res));
    if (/^\/api\/job\/[A-Za-z0-9_-]{8,80}$/.test(pathname)) return handleJob(req, res, session, pathname.split("/").pop()).catch(fail(res));
    if (pathname === "/api/desk/state") return handleDesk(req, res, session, "state").catch(fail(res));
    if (pathname === "/api/desk/rev") return handleDesk(req, res, session, "rev").catch(fail(res));
    if (pathname === "/api/desk/sync") return handleDesk(req, res, session, "sync").catch(fail(res));
    if (pathname === "/api/desk/reset") return handleDesk(req, res, session, "reset").catch(fail(res));
    if (pathname.indexOf("/api/desk/asset/") === 0) {
      return handleDeskAsset(req, res, session, pathname.slice("/api/desk/asset/".length));
    }
    if (pathname === "/api/roster") return handleRoster(req, res, session, null).catch(fail(res));
    if (/^\/api\/roster\/[\w-]+$/.test(pathname)) {
      return handleRoster(req, res, session, pathname.split("/").pop()).catch(fail(res));
    }
    return json(res, 404, { message: "Not Found" });
  }

  const session = currentSession(req);
  if (pathname === "/login" || pathname === "/login.html") {
    if (session) return redirect(res, "/");
    return serveFile(req, res, "/login.html");
  }
  if (PUBLIC_PATHS.has(pathname)) return serveFile(req, res, pathname);

  if (!session) {
    if (req.method === "GET" || req.method === "HEAD") {
      if (pathname === "/" || pathname.endsWith(".html")) {
        return redirect(res, "/login?next=" + encodeURIComponent(pathname + url.search));
      }
      res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Unauthorized");
      return;
    }
    return json(res, 401, { message: "未登录" });
  }
  serveFile(req, res, pathname);
}

function fail(res) {
  return (err) => {
    console.error("[request]", err);
    if (!res.headersSent) json(res, 500, { message: "服务器内部错误" });
    else try { res.end(); } catch (e) { }
  };
}

/* ---------- 初始化 ---------- */
function ensureUsers() {
  const users = AUTH.loadUsers();
  if (Object.keys(users).length) return;
  const pass = process.env.DESK_ADMIN_PASSWORD;
  if (pass) {
    AUTH.createUser(users, "teacher", pass, process.env.DESK_ADMIN_NAME || "林老师");
    AUTH.saveUsers(users);
    console.log("[init] 已创建账号 teacher");
    return;
  }
  if (IS_PROD) {
    console.error("");
    console.error("生产环境还没有账号。请执行：");
    console.error("  node scripts/user.js add teacher --name 林老师");
    console.error("或设置 DESK_ADMIN_PASSWORD 后重启。");
    console.error("");
    process.exit(1);
  }
  AUTH.createUser(users, "teacher", "desk-demo", "林老师");
  AUTH.saveUsers(users);
  console.warn("[init] 开发模式已创建账号 teacher / desk-demo，部署前请修改");
}

// 会话清扫：每 10 分钟删除一次过期会话（定时器已 unref，不阻止进程退出）。
SESSION_STORE.start(SESSION_SWEEP_MS);

// 登录失败与限流窗口的内存表也按同一节奏清理。
setInterval(() => {
  const t = now();
  for (const [k, v] of attempts) if (v.reset < t) attempts.delete(k);
  for (const [k, v] of quotas) if (v.reset < t) quotas.delete(k);
}, SESSION_SWEEP_MS).unref();

ensureUsers();

// 批改任务结果（data/jobs/<用户>/*.json）保留策略：启动时扫一次，之后每天一次。
const swept = sweepJobs();
if (swept.removed) console.log("[jobs] 已清理 " + swept.removed + " 个过期任务结果（保留 " + JOB_RETENTION_DAYS + " 天）");
setInterval(() => { sweepJobs(); }, 24 * 3600 * 1000).unref();

const server = http.createServer((req, res) => {
  try {
    handle(req, res);
  } catch (e) {
    console.error("[fatal]", e);
    if (!res.headersSent) { res.writeHead(500); res.end("Internal Server Error"); }
  }
});

server.listen(PORT, HOST, () => {
  const model = AI.resolveConfig("__env__");
  console.log("批阅台已启动  http://" + (HOST === "0.0.0.0" ? "localhost" : HOST) + ":" + PORT);
  console.log("模型：" + (model ? model.model + " · " + model.baseUrl : "环境变量未配置；登录后可在设置里为每个账号单独配置"));
  console.log("账号：data/users.json（node scripts/user.js add <用户名>）");
});

process.on("SIGTERM", () => { server.close(() => process.exit(0)); });
process.on("SIGINT", () => { server.close(() => process.exit(0)); });
