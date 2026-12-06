"use strict";

/**
 * 按账号保存批阅台数据（作业、提交、提示词、用量）。
 * 单进程内的读改写用 per-user Promise 链串行，写盘走异步临时文件 + rename，
 * 避免两个窗口同时保存时互相覆盖或写出半个 JSON；写盘不阻塞事件循环。
 *
 * 提交里的扫描件不再以 data URL 内嵌在状态文件里：写入时抽成
 * data/assets/<user>/<hash>.<ext>，状态里只留 /api/desk/asset/<name> 引用。
 * 旧状态里的内嵌 data URL 仍能读出来（前端照旧显示），并在下一次写入时迁出。
 *
 * 合并语义：prompts / metaOverrides / deleted / deletedAssignments 按「键」合并
 * （xxxPatch 里 { 键: null } 表示删除该键），usage 默认取 max + events 并集，
 * extraClasses 取并集；因此陈旧窗口只发送自己改过的差异时不会造成回退。
 * 作业/提交的删除墓碑（deletedAssignments / deleted）优先于 upsert，已删除内容不会复活。
 * rev 查询走 stat 失效的内存缓存，轮询时不再每次读盘 + JSON.parse。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const BASE_DIR = path.join(__dirname, "..", "data");

/**
 * 数据目录在调用时解析，便于测试用临时目录（DESK_DATA_DIR / DESK_ASSET_DIR）。
 * 未设置环境变量时行为与写死 data/desk、data/assets 完全一致。
 */
function dataDir() {
  return process.env.DESK_DATA_DIR ? path.resolve(process.env.DESK_DATA_DIR) : path.join(BASE_DIR, "desk");
}

function assetsRoot() {
  return process.env.DESK_ASSET_DIR ? path.resolve(process.env.DESK_ASSET_DIR) : path.join(BASE_DIR, "assets");
}
const ASSET_URL_PREFIX = "/api/desk/asset/";
const ASSET_NAME_RE = /^[a-f0-9]{32}\.(?:jpg|png|webp)$/;
const DATA_URL_RE = /^data:(image\/(?:png|jpe?g|webp));base64,([A-Za-z0-9+/=\r\n]+)$/;
const EXT_BY_MIME = { "image/png": ".png", "image/jpeg": ".jpg", "image/jpg": ".jpg", "image/webp": ".webp" };
const MAX_ASSET_BYTES = 12 * 1024 * 1024;
const locks = new Map();

function fileFor(username) {
  const safe = String(username || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(dataDir(), safe + ".json");
}

function assetDirFor(username) {
  const safe = String(username || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(assetsRoot(), safe);
}

/** 校验资产名并解析为本账号目录下的文件路径；不合法返回 null（用于图片路由）。 */
function assetPath(username, name) {
  if (!ASSET_NAME_RE.test(String(name || ""))) return null;
  return path.join(assetDirFor(username), String(name));
}

function assetUrl(name) {
  return ASSET_URL_PREFIX + name;
}

function empty() {
  return {
    rev: 0,
    updatedAt: "",
    assignments: [],
    prompts: {},
    metaOverrides: {},
    deleted: {},
    deletedAssignments: {},
    extraClasses: [],
    usage: null
  };
}

function normalize(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("状态格式不正确");
  const out = Object.assign(empty(), data);
  out.rev = Math.max(0, Number(out.rev) || 0);
  if (!Array.isArray(out.assignments)) out.assignments = [];
  if (!out.prompts || typeof out.prompts !== "object" || Array.isArray(out.prompts)) out.prompts = {};
  if (!out.metaOverrides || typeof out.metaOverrides !== "object" || Array.isArray(out.metaOverrides)) out.metaOverrides = {};
  if (!out.deleted || typeof out.deleted !== "object" || Array.isArray(out.deleted)) out.deleted = {};
  if (!out.deletedAssignments || typeof out.deletedAssignments !== "object" || Array.isArray(out.deletedAssignments)) out.deletedAssignments = {};
  if (!Array.isArray(out.extraClasses)) out.extraClasses = [];
  return out;
}

function load(username) {
  try {
    return normalize(JSON.parse(fs.readFileSync(fileFor(username), "utf8")));
  } catch (e) {
    if (e.code === "ENOENT") {
      try { return normalize(JSON.parse(fs.readFileSync(fileFor(username) + ".bak", "utf8"))); } catch (e2) { return empty(); }
    }
    try {
      return normalize(JSON.parse(fs.readFileSync(fileFor(username) + ".bak", "utf8")));
    } catch (e2) { }
    throw e;
  }
}

async function save(username, state) {
  const file = fileFor(username);
  await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
  await fs.promises.writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
  try { await fs.promises.copyFile(file, file + ".bak"); } catch (e) { }
  await fs.promises.rename(tmp, file);
}

/* ---------- 扫描件资产：data URL → 独立文件 ---------- */

/**
 * 把一张图片内容写入 data/assets/<user>/，按内容 hash 命名（幂等、可去重）。
 * 返回资产名（不含路由前缀）。并发/重复写入时复用已有文件。
 */
async function writeAsset(username, buf, ext) {
  const dir = assetDirFor(username);
  const name = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 32) + ext;
  const file = path.join(dir, name);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    const st = await fs.promises.stat(file);
    if (st.isFile() && st.size === buf.length) return name;
  } catch (e) { }
  const tmp = file + "." + process.pid + "." + crypto.randomBytes(4).toString("hex") + ".tmp";
  await fs.promises.writeFile(tmp, buf, { mode: 0o600 });
  await fs.promises.rename(tmp, file);
  return name;
}

/**
 * 遍历状态里的所有提交，把 scan 中的内嵌 data URL 换成资产引用。
 * 返回 { 提交 id: [新的 scan 数组] }，供接口回传让前端同步。
 * 解析失败或超出大小限制的条目原样保留（不丢数据）。
 */
async function extractScans(username, state) {
  const changed = {};
  const assigns = Array.isArray(state.assignments) ? state.assignments : [];
  for (let i = 0; i < assigns.length; i++) {
    const subs = assigns[i] && Array.isArray(assigns[i].submissions) ? assigns[i].submissions : [];
    for (let j = 0; j < subs.length; j++) {
      const sub = subs[j];
      if (!sub || !Array.isArray(sub.scan) || !sub.scan.length) continue;
      let dirty = false;
      const next = [];
      for (let k = 0; k < sub.scan.length; k++) {
        const u = sub.scan[k];
        const m = typeof u === "string" ? DATA_URL_RE.exec(u) : null;
        if (!m) { next.push(u); continue; }
        const ext = EXT_BY_MIME[String(m[1] || "").toLowerCase()];
        if (!ext) { next.push(u); continue; }
        let buf;
        try { buf = Buffer.from(m[2], "base64"); } catch (e) { buf = null; }
        if (!buf || !buf.length || buf.length > MAX_ASSET_BYTES) { next.push(u); continue; }
        try {
          const name = await writeAsset(username, buf, ext);
          next.push(assetUrl(name));
          dirty = true;
        } catch (e) {
          next.push(u); // 写资产失败时保留 data URL，绝不丢扫描件
        }
      }
      if (dirty) {
        sub.scan = next;
        if (sub.id) changed[String(sub.id)] = next;
      }
    }
  }
  return changed;
}

function withLock(username, fn) {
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

function get(username) {
  const state = load(username);
  return { rev: state.rev, updatedAt: state.updatedAt, state };
}

/* ---------- rev 内存缓存 ---------- */
/**
 * /api/desk/rev 被每个窗口每 5 秒轮询一次，不能每次都 readFileSync + JSON.parse。
 * 这里用文件 stat（主文件与 .bak 的 mtime/size）做失效判断：进程内写入后主动
 * 更新缓存，文件被外部改写时 stat 变化会触发一次真实读取。
 */
const revCache = new Map();

function statKey(file) {
  const one = (p) => {
    try {
      const st = fs.statSync(p);
      return st.mtimeMs + ":" + st.size;
    } catch (e) {
      return "-";
    }
  };
  return one(file) + "|" + one(file + ".bak");
}

function rememberRev(username, state) {
  revCache.set(String(username), {
    key: statKey(fileFor(username)),
    rev: Number(state.rev) || 0,
    updatedAt: state.updatedAt || ""
  });
}

function rev(username) {
  const file = fileFor(username);
  const key = statKey(file);
  const hit = revCache.get(String(username));
  if (hit && hit.key === key) return { rev: hit.rev, updatedAt: hit.updatedAt };
  const state = load(username);
  const out = { rev: state.rev, updatedAt: state.updatedAt };
  rememberRev(username, state);
  return out;
}

function asArray(v, max) {
  return Array.isArray(v) ? v.slice(0, max || 5000) : [];
}

/**
 * 按键合并：patch 里出现的键覆盖（null 表示删除该键），没出现的键保持不变。
 * 这是修复「整对象替换 + 陈旧客户端 = 回退」的核心：旧窗口只发送自己改过的键，
 * 不会把服务器上其他窗口新增的键抹掉。
 */
function applyKeyPatch(target, patch) {
  if (!target || typeof target !== "object" || Array.isArray(target)) return;
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return;
  Object.keys(patch).forEach((k) => {
    const v = patch[k];
    if (v === null || v === undefined) delete target[k];
    else target[k] = v;
  });
}

/**
 * usage 合并：计数器取 max（只增不减，旧窗口的旧数字不会把用量改小），
 * events 取并集（按内容去重）。只有用户显式「重置用量」时才用 replace。
 */
function mergeUsage(base, incoming) {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return base || null;
  const a = base && typeof base === "object" && !Array.isArray(base) ? base : {};
  const out = Object.assign({}, a, incoming);
  ["calls", "input", "output", "cost"].forEach((k) => {
    out[k] = Math.max(Number(a[k]) || 0, Number(incoming[k]) || 0);
  });
  const byA = a.byModel && typeof a.byModel === "object" ? a.byModel : {};
  const byB = incoming.byModel && typeof incoming.byModel === "object" ? incoming.byModel : {};
  const by = {};
  Object.keys(byA).forEach((m) => { by[m] = Object.assign({}, byA[m]); });
  Object.keys(byB).forEach((m) => { by[m] = Object.assign({}, by[m] || {}, byB[m]); });
  out.byModel = by;
  const events = [];
  const seen = new Set();
  const pushAll = (list) => {
    if (!Array.isArray(list)) return;
    list.forEach((ev) => {
      let sig;
      try { sig = JSON.stringify(ev); } catch (e) { sig = null; }
      if (sig) {
        if (seen.has(sig)) return;
        seen.add(sig);
      }
      events.push(ev);
    });
  };
  pushAll(a.events);
  pushAll(incoming.events);
  out.events = events.slice(-2000);
  return out;
}

function applySync(username, patch) {
  return withLock(username, async () => {
    patch = patch && typeof patch === "object" ? patch : {};
    const state = load(username);

    // 字段一律按键合并，在 upsert 之前处理：同一请求里「先撤销墓碑、再写入」成立。
    //   { 键: 值 } 覆盖该键；{ 键: null } 删除该键；没出现的键保持服务器现值。
    // 整对象形式（旧客户端 / 测试）也走同一条合并路径，因此陈旧窗口即使仍在
    // 发整对象，也不会把别的窗口新增的键整片抹掉。
    applyKeyPatch(state.prompts, patch.prompts);
    applyKeyPatch(state.prompts, patch.promptsPatch);
    applyKeyPatch(state.metaOverrides, patch.metaOverrides);
    applyKeyPatch(state.metaOverrides, patch.metaOverridesPatch);
    applyKeyPatch(state.deleted, patch.deleted);
    applyKeyPatch(state.deleted, patch.deletedPatch);
    applyKeyPatch(state.deletedAssignments, patch.deletedAssignments);
    applyKeyPatch(state.deletedAssignments, patch.deletedAssignmentsPatch);

    if (patch.extraClasses !== undefined) {
      // 班级只增不减：并集合并，避免旧窗口把别的窗口新建的班级抹掉。
      const seenClasses = new Set(state.extraClasses);
      asArray(patch.extraClasses, 200).forEach((x) => {
        const name = String(x || "").trim();
        if (name) seenClasses.add(name);
      });
      state.extraClasses = Array.from(seenClasses).slice(0, 200);
    }

    if (patch.usage !== undefined) {
      const incoming = patch.usage && typeof patch.usage === "object" && !Array.isArray(patch.usage) ? patch.usage : null;
      state.usage = patch.usageMode === "merge" ? mergeUsage(state.usage, incoming) : incoming;
    }

    const map = new Map();
    state.assignments.forEach((a) => { if (a && a.id) map.set(String(a.id), a); });

    asArray(patch.upsertAssignments, 1000).forEach((meta) => {
      if (!meta || !meta.id) return;
      // 墓碑优先：已删除的作业不会被陈旧窗口的 upsert 复活。
      if (state.deletedAssignments[String(meta.id)]) return;
      const clean = Object.assign({}, meta);
      delete clean.submissions;
      const existing = map.get(String(clean.id));
      if (existing) Object.assign(existing, clean, { submissions: existing.submissions || [] });
      else map.set(String(clean.id), Object.assign(clean, { submissions: [] }));
    });

    asArray(patch.removeAssignments, 1000).forEach((id) => { map.delete(String(id)); });

    asArray(patch.upsertSubmissions, 10000).forEach((rec) => {
      if (!rec || !rec.assignmentId || !rec.sub || !rec.sub.id) return;
      if (state.deleted[String(rec.sub.id)]) return; // 已删除的作文不复活
      const a = map.get(String(rec.assignmentId));
      if (!a) return;
      if (!Array.isArray(a.submissions)) a.submissions = [];
      const i = a.submissions.findIndex((s) => s && s.id === rec.sub.id);
      if (i >= 0) a.submissions[i] = rec.sub;
      else a.submissions.push(rec.sub);
    });

    const drop = new Set(asArray(patch.removeSubmissions, 10000).map(String));
    if (drop.size) {
      map.forEach((a) => {
        if (Array.isArray(a.submissions)) a.submissions = a.submissions.filter((s) => !s || !drop.has(String(s.id)));
      });
    }

    state.assignments = Array.from(map.values());
    // 迁移旧数据 / 收下新上传的扫描件：data URL 落盘为 data/assets/<user>/，
    // 状态里只保留 /api/desk/asset/<name> 引用。
    const scans = await extractScans(username, state);
    state.rev = (Number(state.rev) || 0) + 1;
    state.updatedAt = new Date().toISOString();
    await save(username, state);
    rememberRev(username, state);
    return { rev: state.rev, updatedAt: state.updatedAt, assignments: state.assignments.length, scans };
  });
}

function reset(username) {
  return withLock(username, async () => {
    const old = load(username);
    const state = empty();
    state.rev = (Number(old.rev) || 0) + 1;
    state.updatedAt = new Date().toISOString();
    await save(username, state);
    rememberRev(username, state);
    return { rev: state.rev, updatedAt: state.updatedAt };
  });
}

module.exports = { get, rev, applySync, reset, fileFor, assetPath, assetUrl };
