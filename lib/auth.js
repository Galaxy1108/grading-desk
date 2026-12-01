"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function usersPath() {
  return process.env.DESK_USERS_FILE || path.join(__dirname, "..", "data", "users.json");
}

function loadUsers() {
  try {
    return JSON.parse(fs.readFileSync(usersPath(), "utf8"));
  } catch (e) {
    return {};
  }
}

function saveUsers(users) {
  const p = usersPath();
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

module.exports = { usersPath, loadUsers, saveUsers, createUser, verify, hashPassword };
