"use strict";

/**
 * 按账号保存批阅台数据（作业、提交、提示词、用量）。
 * 单进程内的读改写用 per-user Promise 链串行，写盘走临时文件 + rename，
 * 避免两个窗口同时保存时互相覆盖或写出半个 JSON。
 */

const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data", "desk");
const locks = new Map();

function fileFor(username) {
  const safe = String(username || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(DATA_DIR, safe + ".json");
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

function save(username, state) {
  const file = fileFor(username);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  try { fs.copyFileSync(file, file + ".bak"); } catch (e) { }
  fs.renameSync(tmp, file);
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

function rev(username) {
  const state = load(username);
  return { rev: state.rev, updatedAt: state.updatedAt };
}

function asArray(v, max) {
  return Array.isArray(v) ? v.slice(0, max || 5000) : [];
}

function applySync(username, patch) {
  return withLock(username, () => {
    patch = patch && typeof patch === "object" ? patch : {};
    const state = load(username);
    const map = new Map();
    state.assignments.forEach((a) => { if (a && a.id) map.set(String(a.id), a); });

    asArray(patch.upsertAssignments, 1000).forEach((meta) => {
      if (!meta || !meta.id) return;
      const clean = Object.assign({}, meta);
      delete clean.submissions;
      const existing = map.get(String(clean.id));
      if (existing) Object.assign(existing, clean, { submissions: existing.submissions || [] });
      else map.set(String(clean.id), Object.assign(clean, { submissions: [] }));
    });

    asArray(patch.removeAssignments, 1000).forEach((id) => { map.delete(String(id)); });

    asArray(patch.upsertSubmissions, 10000).forEach((rec) => {
      if (!rec || !rec.assignmentId || !rec.sub || !rec.sub.id) return;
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

    if (patch.prompts !== undefined) {
      state.prompts = patch.prompts && typeof patch.prompts === "object" && !Array.isArray(patch.prompts) ? patch.prompts : {};
    }
    if (patch.metaOverrides !== undefined) {
      state.metaOverrides = patch.metaOverrides && typeof patch.metaOverrides === "object" && !Array.isArray(patch.metaOverrides) ? patch.metaOverrides : {};
    }
    if (patch.deleted !== undefined) {
      state.deleted = patch.deleted && typeof patch.deleted === "object" && !Array.isArray(patch.deleted) ? patch.deleted : {};
    }
    if (patch.deletedAssignments !== undefined) {
      state.deletedAssignments = patch.deletedAssignments && typeof patch.deletedAssignments === "object" && !Array.isArray(patch.deletedAssignments) ? patch.deletedAssignments : {};
    }
    if (patch.extraClasses !== undefined) {
      state.extraClasses = asArray(patch.extraClasses, 200).map((x) => String(x || "").trim()).filter(Boolean);
    }
    if (patch.usage !== undefined) {
      state.usage = patch.usage && typeof patch.usage === "object" && !Array.isArray(patch.usage) ? patch.usage : null;
    }

    state.assignments = Array.from(map.values());
    state.rev = (Number(state.rev) || 0) + 1;
    state.updatedAt = new Date().toISOString();
    save(username, state);
    return { rev: state.rev, updatedAt: state.updatedAt, assignments: state.assignments.length };
  });
}

function reset(username) {
  return withLock(username, () => {
    const old = load(username);
    const state = empty();
    state.rev = (Number(old.rev) || 0) + 1;
    state.updatedAt = new Date().toISOString();
    save(username, state);
    return { rev: state.rev, updatedAt: state.updatedAt };
  });
}

module.exports = { get, rev, applySync, reset, fileFor };
