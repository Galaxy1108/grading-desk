"use strict";

/**
 * 账号改名（用户名是数据隔离的键）。
 *
 * 一个用户名同时出现在下面这些位置，改名时必须一起搬走，否则用户会「丢数据」：
 *   data/users.json                    账号记录（密码哈希、显示名）
 *   data/ai.json                       模型配置（加密密钥，按用户名）
 *   data/rosters/<用户名>.json          学生名单
 *   data/desk/<用户名>.json             作文 / 作业 / 批改状态 / 提示词 / 用量
 *   data/desk/<用户名>.json.bak         上一版备份
 *   data/jobs/<用户名>/<jobId>.json     批改任务结果
 *   data/assets/<用户名>/               扫描件
 *
 * 实现要点：
 * - 同一用户名的改名在同一把 per-user Promise 锁下串行（与 lib/desk.js 的锁同语义；
 *   desk.js 没有导出它的锁，这里独立实现一份，避免改它的写入路径）。
 * - 文件/目录用 rename(2) 原子移动；users.json / ai.json 走「临时文件 + rename」原子写。
 * - 迁移前先做完整预检（源存在、目标不冲突），任何一步失败都按逆序回滚已完成的步骤，
 *   失败不会留下「一半旧名、一半新名」的数据。
 * - 并发写只按旧用户名加锁：改名期间另一个窗口仍在写旧账号的请求无法与本次改名互斥，
 *   因此服务端在调用前会拒绝「有进行中批改」的改名，客户端也会先 flush 本地同步队列。
 *
 * 本模块不碰内存（会话、ocSessions、限流键）与 HTTP：那些在 server.js 的新路由里处理。
 * 这样命令行（scripts/user.js rename）也能复用完全相同的迁移逻辑。
 */

const fs = require("fs");
const path = require("path");
const AUTH = require("./auth");

/** 与 scripts/user.js / 登录名规则一致：2–32 位字母、数字、点、下划线、短横线。 */
const USERNAME_RE = /^[a-zA-Z0-9._-]{2,32}$/;

/** 带机器可读 code 的改名错误，便于服务端映射成 400/403/404/409。 */
class RenameError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RenameError";
    this.code = code;
  }
}

function validUsername(name) {
  return USERNAME_RE.test(String(name === undefined || name === null ? "" : name));
}

function dataRoot() {
  return path.join(__dirname, "..", "data");
}

/**
 * 数据路径在调用时解析（便于测试注入临时目录，也便于 server / CLI 复用）。
 * 默认值与各处现有实现保持一致：
 *   users.json → lib/auth.js 的 usersPath()（DESK_USERS_FILE）
 *   ai.json    → lib/ai.js 的 AI_FILE（DESK_AI_FILE）
 *   desk/      → lib/desk.js 的 DESK_DATA_DIR
 *   assets/    → lib/desk.js 的 DESK_ASSET_DIR
 *   rosters/   → lib/roster.js 的 data/rosters
 *   jobs/      → server.js 的 data/jobs
 * overrides 允许逐项覆盖（测试用临时目录，不会读写仓库 data/）。
 */
function resolvePaths(overrides) {
  const o = overrides || {};
  return {
    usersFile: o.usersFile || AUTH.usersPath(),
    aiFile: o.aiFile || process.env.DESK_AI_FILE || path.join(dataRoot(), "ai.json"),
    deskDir: o.deskDir || (process.env.DESK_DATA_DIR
      ? path.resolve(process.env.DESK_DATA_DIR)
      : path.join(dataRoot(), "desk")),
    assetsDir: o.assetsDir || (process.env.DESK_ASSET_DIR
      ? path.resolve(process.env.DESK_ASSET_DIR)
      : path.join(dataRoot(), "assets")),
    rosterDir: o.rosterDir || path.join(dataRoot(), "rosters"),
    jobsDir: o.jobsDir || path.join(dataRoot(), "jobs")
  };
}

/** 与 lib/desk.js、lib/roster.js、server.js 一致的文件名清洗。 */
function safeName(username) {
  return String(username || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function statPath(p) {
  try {
    return fs.statSync(p);
  } catch (e) {
    return null;
  }
}

function pathExists(p) {
  return !!statPath(p);
}

function fileExists(p) {
  const st = statPath(p);
  return !!(st && st.isFile());
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * 读 JSON 文件并保留原始文本（回滚用）。
 * 文件不存在返回 fallback + text=null；存在但读不了 / 不是合法 JSON 一律报错，
 * 绝不把「读失败」当成「空文件」再写回去，避免把账号或模型配置清空。
 */
function readJsonFile(file, fallback) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { value: fallback, text: null };
    throw new RenameError("IO_ERROR", "读取数据文件失败：" + path.basename(file) + "（" + (e.code || "IO") + "）");
  }
  try {
    return { value: JSON.parse(text), text };
  } catch (e) {
    throw new RenameError("IO_ERROR", "数据文件不是有效 JSON：" + path.basename(file));
  }
}

/** 原子写：临时文件 + rename；模式 600，与 users.json / ai.json / desk 一致。 */
function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/* ---------- per-user 锁（与 lib/desk.js 的 withLock 同语义） ---------- */

const locks = new Map();

function withUserLock(username, fn) {
  const key = String(username);
  const prev = locks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => { });
  locks.set(key, tail);
  tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return run;
}

/* ---------- 迁移步骤 ---------- */

/**
 * 步骤是数据描述，不含逻辑：
 *   { kind: "move",  from, to }            原子移动文件 / 目录
 *   { kind: "write", file, text, original } 原子写 JSON（original 为原文本，null 表示原来没有）
 * 先移动数据，最后写 users.json：账号记录最后生效，异常时已完成的步骤全部回滚。
 */
function planSteps(paths, oldName, newName, users, aiStore, usersRead, aiRead) {
  const oldSafe = safeName(oldName);
  const newSafe = safeName(newName);
  const steps = [];
  const move = (from, to) => {
    if (!pathExists(from)) return;
    steps.push({ kind: "move", from, to });
  };

  move(path.join(paths.rosterDir, oldSafe + ".json"), path.join(paths.rosterDir, newSafe + ".json"));
  move(path.join(paths.deskDir, oldSafe + ".json"), path.join(paths.deskDir, newSafe + ".json"));
  move(path.join(paths.deskDir, oldSafe + ".json.bak"), path.join(paths.deskDir, newSafe + ".json.bak"));
  move(path.join(paths.assetsDir, oldSafe), path.join(paths.assetsDir, newSafe));
  move(path.join(paths.jobsDir, oldSafe), path.join(paths.jobsDir, newSafe));

  if (aiStore && Object.prototype.hasOwnProperty.call(aiStore, oldName)) {
    const nextAi = cloneJson(aiStore);
    nextAi[newName] = nextAi[oldName];
    delete nextAi[oldName];
    steps.push({
      kind: "write",
      file: paths.aiFile,
      text: JSON.stringify(nextAi, null, 2) + "\n",
      original: aiRead.text
    });
  }

  const nextUsers = cloneJson(users);
  nextUsers[newName] = nextUsers[oldName];
  delete nextUsers[oldName];
  steps.push({
    kind: "write",
    file: paths.usersFile,
    text: JSON.stringify(nextUsers, null, 2) + "\n",
    original: usersRead.text
  });

  return { steps, nextUsers, nextAi: aiStore };
}

/** 逆序回滚：尽力而为，单个步骤失败不影响其它步骤。 */
function rollbackSteps(done) {
  for (let i = done.length - 1; i >= 0; i--) {
    const step = done[i];
    try {
      if (step.kind === "move") {
        fs.mkdirSync(path.dirname(step.from), { recursive: true, mode: 0o700 });
        fs.renameSync(step.to, step.from);
      } else if (step.kind === "write") {
        if (step.original === null || step.original === undefined) {
          try { fs.unlinkSync(step.file); } catch (e) { }
        } else {
          writeFileAtomic(step.file, step.original);
        }
      }
    } catch (e) { /* 回滚失败只影响这一步，继续回滚前面的步骤 */ }
  }
  return done.length;
}

/** 依次执行步骤；任一步抛错就回滚已完成的步骤，再把原错误抛出去。 */
function executeSteps(steps) {
  const done = [];
  try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step.kind === "move") {
        fs.mkdirSync(path.dirname(step.to), { recursive: true, mode: 0o700 });
        fs.renameSync(step.from, step.to);
      } else if (step.kind === "write") {
        writeFileAtomic(step.file, step.text);
      } else {
        throw new RenameError("IO_ERROR", "未知的迁移步骤：" + step.kind);
      }
      done.push(step);
    }
  } catch (e) {
    rollbackSteps(done);
    if (e instanceof RenameError) throw e;
    throw new RenameError("IO_ERROR", "改名失败，已回滚：" + (e.message || e.code || "unknown"));
  }
  return done;
}

/* ---------- 对外接口 ---------- */

/**
 * 把 oldName 迁移成 newName。
 * @param {string} oldName
 * @param {string} newName
 * @param {object} [options]
 *   options.password  提供时校验当前密码（自助改名）；命令行管理员改名可不传。
 *   options.paths     覆盖数据路径（测试用）。
 * @returns {Promise<{username:string, oldUsername:string, name:string, steps:number}>}
 * @throws {RenameError} code: INVALID_USERNAME / USER_NOT_FOUND / USER_EXISTS /
 *   TARGET_EXISTS / BAD_PASSWORD / IO_ERROR
 */
async function renameUser(oldName, newName, options) {
  const opts = options || {};
  const from = String(oldName === undefined || oldName === null ? "" : oldName);
  const to = String(newName === undefined || newName === null ? "" : newName).trim();

  return withUserLock(from, async () => {
    if (!from) throw new RenameError("USER_NOT_FOUND", "没有这个账号");
    if (!validUsername(to)) {
      throw new RenameError("INVALID_USERNAME", "新用户名需为 2–32 位字母、数字、点、下划线或短横线");
    }
    if (to === from) throw new RenameError("INVALID_USERNAME", "新用户名与当前用户名相同");

    const paths = resolvePaths(opts.paths);
    const usersRead = readJsonFile(paths.usersFile, {});
    const users = usersRead.value;
    if (!users || typeof users !== "object" || Array.isArray(users)) {
      throw new RenameError("IO_ERROR", "账号文件格式不正确");
    }
    const record = users[from];
    if (!record) throw new RenameError("USER_NOT_FOUND", "没有这个账号：" + from);
    if (users[to]) throw new RenameError("USER_EXISTS", "用户名已被占用：" + to);

    if (opts.password !== undefined && opts.password !== null) {
      if (!AUTH.verify(record, String(opts.password))) {
        throw new RenameError("BAD_PASSWORD", "当前密码不正确");
      }
    }

    let aiRead = { value: {}, text: null };
    if (fileExists(paths.aiFile)) aiRead = readJsonFile(paths.aiFile, {});
    const aiStore = aiRead.value && typeof aiRead.value === "object" && !Array.isArray(aiRead.value)
      ? aiRead.value
      : {};
    if (Object.prototype.hasOwnProperty.call(aiStore, to)) {
      throw new RenameError("TARGET_EXISTS", "新用户名下已有模型配置，请换一个用户名");
    }

    // 显示名没有单独设置过（等于旧用户名）时跟着新用户名走，避免改完还显示旧名。
    const nextRecord = Object.assign({}, record);
    if (!nextRecord.name || nextRecord.name === from) nextRecord.name = to;

    const planned = planSteps(paths, from, to, users, aiStore, usersRead, aiRead);
    planned.nextUsers[to] = nextRecord;

    // 移动前预检目标冲突：宁可什么都不做，也不覆盖别人的数据。
    planned.steps.forEach((step) => {
      if (step.kind !== "move") return;
      if (pathExists(step.to)) {
        throw new RenameError("TARGET_EXISTS", "目标位置已有同名数据（" + path.basename(step.to) + "），请先清理或换一个用户名");
      }
    });

    // users.json 用改过显示名的版本重写步骤里的文本。
    const userStep = planned.steps[planned.steps.length - 1];
    userStep.text = JSON.stringify(planned.nextUsers, null, 2) + "\n";

    executeSteps(planned.steps);

    return {
      username: to,
      oldUsername: from,
      name: nextRecord.name || to,
      steps: planned.steps.length
    };
  });
}

module.exports = {
  renameUser,
  validUsername,
  resolvePaths,
  withUserLock,
  RenameError,
  // 仅供测试：验证回滚机制本身（不改生产行为）。
  _internals: { planSteps, executeSteps, rollbackSteps, resolvePaths, safeName }
};
