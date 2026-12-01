"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = path.join(__dirname, "..", "data", "rosters");

function fileFor(username) {
  const safe = String(username || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(DATA_DIR, safe + ".json");
}

function FILE(username) { return fileFor(username); }

function load(username) {
  try {
    const data = JSON.parse(fs.readFileSync(FILE(username), "utf8"));
    if (!Array.isArray(data.students)) data.students = [];
    return data;
  } catch (e) {
    return { students: [] };
  }
}

function save(username, store) {
  const file = FILE(username);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function list(username) {
  const store = load(username);
  const students = store.students.slice().sort((a, b) => {
    const c = String(a.class || "").localeCompare(String(b.class || ""), "zh");
    return c || String(a.name || "").localeCompare(String(b.name || ""), "zh");
  });
  const classes = [];
  students.forEach((s) => {
    if (s.class && classes.indexOf(s.class) < 0) classes.push(s.class);
  });
  return { students, classes };
}

function clean(v, max) {
  return String(v === undefined || v === null ? "" : v).trim().slice(0, max || 40);
}

function upsert(username, input) {
  const store = load(username);
  const name = clean(input.name, 40);
  if (!name) throw new Error("姓名不能为空");
  const no = clean(input.no, 20);
  const cls = clean(input.class, 40) || "未分班";
  let student = null;
  if (input.id) student = store.students.find((s) => s.id === input.id) || null;
  if (!student && no) student = store.students.find((s) => s.name === name && s.no === no) || null;
  if (!student) student = store.students.find((s) => s.name === name && s.class === cls) || null;
  if (!student) student = store.students.find((s) => s.name === name) || null;
  if (student) {
    student.name = name;
    student.no = no || student.no;
    student.class = cls;
    student.updated = new Date().toISOString();
  } else {
    student = {
      id: "st_" + crypto.randomBytes(6).toString("hex"),
      name, no, class: cls,
      created: new Date().toISOString()
    };
    store.students.push(student);
  }
  save(username, store);
  return student;
}

function remove(username, id) {
  const store = load(username);
  const before = store.students.length;
  store.students = store.students.filter((s) => s.id !== id);
  save(username, store);
  return before !== store.students.length;
}

module.exports = { list, upsert, remove, load };
