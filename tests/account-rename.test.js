"use strict";

/**
 * lib/account.js 账号改名迁移测试（node:test，零依赖）。
 *
 * 全部数据路径通过 options.paths 注入 os.tmpdir() 下的临时目录，
 * 不读写仓库 data/ 下的任何真实文件；测试结束递归删除临时目录。
 *
 * 覆盖：迁移 users.json / ai.json / rosters / desk（含 .bak）/ jobs / assets、
 * 旧用户名失效、重名拒绝、错误密码拒绝、并发改名串行（per-user 锁）、
 * 执行中途失败按逆序回滚、目标冲突时不做任何改动。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ACCOUNT = require("../lib/account");
const AUTH = require("../lib/auth");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "desk-account-rename-"));
process.once("exit", () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

let seq = 0;

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/**
 * 建一套「两个账号 + 全部按用户名分散的数据」的临时数据目录。
 * 返回 { paths, root }，paths 直接传给 renameUser({ paths })。
 */
function makeFixture() {
  const root = path.join(TMP, "case-" + (++seq));
  const paths = {
    usersFile: path.join(root, "users.json"),
    aiFile: path.join(root, "ai.json"),
    deskDir: path.join(root, "desk"),
    assetsDir: path.join(root, "assets"),
    rosterDir: path.join(root, "rosters"),
    jobsDir: path.join(root, "jobs")
  };
  fs.mkdirSync(root, { recursive: true });

  const users = {};
  AUTH.createUser(users, "alice", "password-123", "Alice 老师");
  AUTH.createUser(users, "bob", "password-456", "Bob 老师");
  writeJson(paths.usersFile, users);

  writeJson(paths.aiFile, {
    alice: {
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
      preset: "deepseek",
      keyEnc: "iv.tag.enc",
      updatedAt: "2026-01-01T00:00:00.000Z"
    },
    bob: {
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      preset: "openai",
      keyEnc: "iv2.tag2.enc2",
      updatedAt: "2026-01-02T00:00:00.000Z"
    }
  });

  writeJson(path.join(paths.rosterDir, "alice.json"), {
    students: [{ id: "st_1", name: "王小雨", class: "初二 3 班" }]
  });
  writeJson(path.join(paths.rosterDir, "bob.json"), {
    students: [{ id: "st_2", name: "李明", class: "初二 4 班" }]
  });

  const deskState = {
    rev: 7,
    updatedAt: "2026-02-01T00:00:00.000Z",
    assignments: [{ id: "a1", title: "My Weekend", submissions: [{ id: "s1", name: "王小雨", status: "done" }] }],
    prompts: { a1: "批改要求" }
  };
  writeJson(path.join(paths.deskDir, "alice.json"), deskState);
  writeJson(path.join(paths.deskDir, "alice.json.bak"), { rev: 6, assignments: [] });

  fs.mkdirSync(path.join(paths.jobsDir, "alice"), { recursive: true });
  writeJson(path.join(paths.jobsDir, "alice", "job-abc12345.json"), { ok: true, result: { total: 18 } });

  fs.mkdirSync(path.join(paths.assetsDir, "alice"), { recursive: true });
  fs.writeFileSync(path.join(paths.assetsDir, "alice", "0123456789abcdef0123456789abcdef.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  return { root, paths, users };
}

/** 递归快照（相对路径 → 内容），用于断言「失败时一个字节都没改」。 */
function snapshot(root) {
  const out = {};
  (function walk(dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    entries.forEach((entry) => {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) {
        out[rel + "/"] = "<dir>";
        walk(full);
      } else {
        out[rel] = fs.readFileSync(full, "utf8");
      }
    });
  })(root);
  return out;
}

/* ---------- 迁移全部数据 ---------- */

test("renameUser：把 users/ai/roster/desk(.bak)/jobs/assets 全部迁到新用户名", async () => {
  const { paths, users: fixtureUsers } = makeFixture();
  const out = await ACCOUNT.renameUser("alice", "alice-new", { password: "password-123", paths });

  assert.equal(out.username, "alice-new");
  assert.equal(out.oldUsername, "alice");
  assert.ok(out.steps >= 6, "至少迁移 6 项数据，实际 " + out.steps);

  // users.json：旧键消失、新键存在、显示名与密码哈希都保留
  const users = readJson(paths.usersFile);
  assert.equal(users.alice, undefined);
  assert.ok(users["alice-new"], "新用户名应写入 users.json");
  assert.equal(users["alice-new"].name, "Alice 老师");
  assert.equal(users["alice-new"].created, fixtureUsers.alice.created);
  assert.equal(AUTH.verify(users["alice-new"], "password-123"), true);
  assert.equal(AUTH.verify(users["alice-new"], "wrong-password"), false);
  assert.ok(users.bob, "其他账号不受影响");

  // ai.json：键迁移，内容不变，另一个账号的配置不动
  const ai = readJson(paths.aiFile);
  assert.equal(ai.alice, undefined);
  assert.deepEqual(ai["alice-new"], {
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    preset: "deepseek",
    keyEnc: "iv.tag.enc",
    updatedAt: "2026-01-01T00:00:00.000Z"
  });
  assert.equal(ai.bob.model, "gpt-4o-mini");

  // 学生名单
  assert.equal(fs.existsSync(path.join(paths.rosterDir, "alice.json")), false);
  assert.deepEqual(readJson(path.join(paths.rosterDir, "alice-new.json")).students, [
    { id: "st_1", name: "王小雨", class: "初二 3 班" }
  ]);
  assert.ok(fs.existsSync(path.join(paths.rosterDir, "bob.json")), "别人的名单不能被挪走");

  // desk 主文件与 .bak
  assert.equal(fs.existsSync(path.join(paths.deskDir, "alice.json")), false);
  assert.equal(fs.existsSync(path.join(paths.deskDir, "alice.json.bak")), false);
  assert.equal(readJson(path.join(paths.deskDir, "alice-new.json")).rev, 7);
  assert.equal(readJson(path.join(paths.deskDir, "alice-new.json.bak")).rev, 6);

  // jobs 目录与结果文件
  assert.equal(fs.existsSync(path.join(paths.jobsDir, "alice")), false);
  assert.deepEqual(readJson(path.join(paths.jobsDir, "alice-new", "job-abc12345.json")), {
    ok: true,
    result: { total: 18 }
  });

  // assets 扫描件目录
  assert.equal(fs.existsSync(path.join(paths.assetsDir, "alice")), false);
  assert.deepEqual(
    Array.from(fs.readdirSync(path.join(paths.assetsDir, "alice-new"))),
    ["0123456789abcdef0123456789abcdef.jpg"]
  );
});

test("renameUser：没有自定义显示名时，显示名跟着新用户名走", async () => {
  const { paths } = makeFixture();
  const users = readJson(paths.usersFile);
  AUTH.createUser(users, "dave", "password-789"); // name 默认 = 用户名
  writeJson(paths.usersFile, users);

  const out = await ACCOUNT.renameUser("dave", "david", { password: "password-789", paths });
  assert.equal(out.name, "david");
  assert.equal(readJson(paths.usersFile).david.name, "david");
});

/* ---------- 旧名失效 ---------- */

test("renameUser：改名后旧用户名的账号记录不存在（旧名无法登录）", async () => {
  const { paths } = makeFixture();
  await ACCOUNT.renameUser("alice", "alice2", { password: "password-123", paths });

  const users = readJson(paths.usersFile);
  assert.equal(users.alice, undefined);
  assert.equal(AUTH.verify(users.alice, "password-123"), false);

  // 再用旧名改名 / 登录都找不到账号
  await assert.rejects(
    () => ACCOUNT.renameUser("alice", "alice3", { paths }),
    (err) => err.code === "USER_NOT_FOUND"
  );
});

/* ---------- 重名与密码 ---------- */

test("renameUser：目标用户名已存在时拒绝（USER_EXISTS），数据不动", async () => {
  const { root, paths } = makeFixture();
  const before = snapshot(root);
  await assert.rejects(
    () => ACCOUNT.renameUser("alice", "bob", { password: "password-123", paths }),
    (err) => err.code === "USER_EXISTS"
  );
  assert.deepEqual(snapshot(root), before);
});

test("renameUser：当前密码错误时拒绝（BAD_PASSWORD），数据不动", async () => {
  const { root, paths } = makeFixture();
  const before = snapshot(root);
  await assert.rejects(
    () => ACCOUNT.renameUser("alice", "alice2", { password: "not-my-password", paths }),
    (err) => err.code === "BAD_PASSWORD"
  );
  assert.deepEqual(snapshot(root), before);
});

test("renameUser：用户名规则与 scripts/user.js 一致，非法 / 同名都被拒绝", async () => {
  const { root, paths } = makeFixture();
  const before = snapshot(root);
  const cases = ["a", "这个名字", "has space", "bad/slash", "x".repeat(33), "alice"];
  for (const name of cases) {
    await assert.rejects(
      () => ACCOUNT.renameUser("alice", name, { password: "password-123", paths }),
      (err) => err.code === "INVALID_USERNAME",
      "应拒绝用户名：" + name
    );
  }
  assert.deepEqual(snapshot(root), before);
  assert.equal(ACCOUNT.validUsername("teacher_01"), true);
  assert.equal(ACCOUNT.validUsername("Teacher.01-x"), true);
  assert.equal(ACCOUNT.validUsername("ab"), true);
  assert.equal(ACCOUNT.validUsername("汉字"), false);
});

test("renameUser：目标位置已有同名数据时拒绝（TARGET_EXISTS），源数据不动", async () => {
  const { root, paths } = makeFixture();
  // 没有 carol 账号，但残留了一份 desk/carol.json（如旧数据未清理）
  writeJson(path.join(paths.deskDir, "carol.json"), { rev: 99, assignments: [] });
  const before = snapshot(root);
  await assert.rejects(
    () => ACCOUNT.renameUser("alice", "carol", { password: "password-123", paths }),
    (err) => err.code === "TARGET_EXISTS"
  );
  assert.deepEqual(snapshot(root), before);
});

/* ---------- 并发锁 ---------- */

test("withUserLock：同一用户名的任务串行执行，不交错", async () => {
  const trace = [];
  const task = (name, ms) => ACCOUNT.withUserLock("lock-user", async () => {
    trace.push(name + ":start");
    await new Promise((resolve) => setTimeout(resolve, ms));
    trace.push(name + ":end");
    return name;
  });
  const results = await Promise.all([task("a", 20), task("b", 1), task("c", 5)]);
  assert.deepEqual(results, ["a", "b", "c"]);
  assert.deepEqual(trace, ["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
});

test("renameUser：同一账号并发的两次改名只有一次成功，数据保持一致", async () => {
  const { paths } = makeFixture();
  const results = await Promise.allSettled([
    ACCOUNT.renameUser("alice", "alice-a", { password: "password-123", paths }),
    ACCOUNT.renameUser("alice", "alice-b", { password: "password-123", paths })
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  const failed = results.filter((r) => r.status === "rejected");
  assert.equal(ok.length, 1);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].reason.code, "USER_NOT_FOUND");

  const users = readJson(paths.usersFile);
  const names = Object.keys(users);
  assert.ok(names.indexOf("alice") < 0);
  const winner = ok[0].value.username;
  assert.deepEqual(names.sort(), ["bob", winner].sort());
  assert.ok(fs.existsSync(path.join(paths.deskDir, winner + ".json")));
  assert.equal(fs.existsSync(path.join(paths.deskDir, "alice.json")), false);
  assert.equal(fs.existsSync(path.join(paths.deskDir, (winner === "alice-a" ? "alice-b" : "alice-a") + ".json")), false);
});

/* ---------- 回滚 ---------- */

test("executeSteps：中途写失败时按逆序回滚已完成的移动与写入", () => {
  const root = path.join(TMP, "rollback-" + (++seq));
  fs.mkdirSync(root, { recursive: true });
  const src = path.join(root, "src.json");
  const moved = path.join(root, "moved.json");
  fs.writeFileSync(src, "source-data");
  const blockedParent = path.join(root, "blocked");
  fs.writeFileSync(blockedParent, "我不是目录"); // 让后面的写入必然失败（ENOTDIR）

  const okWrite = path.join(root, "ok.json");
  assert.throws(
    () => ACCOUNT._internals.executeSteps([
      { kind: "move", from: src, to: moved },
      { kind: "write", file: okWrite, text: "written", original: null },
      { kind: "write", file: path.join(blockedParent, "fail.json"), text: "boom", original: null }
    ]),
    (err) => err.code === "IO_ERROR"
  );

  // 移动已回滚、写入的文件已删除、源文件内容不变
  assert.equal(fs.existsSync(moved), false);
  assert.equal(fs.existsSync(okWrite), false);
  assert.equal(fs.readFileSync(src, "utf8"), "source-data");
});

test("executeSteps：失败时把已覆盖的 JSON 还原成原文本", () => {
  const root = path.join(TMP, "rollback2-" + (++seq));
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, "users.json");
  fs.writeFileSync(file, '{"alice":{}}\n');
  const blockedParent = path.join(root, "blocked");
  fs.writeFileSync(blockedParent, "not-a-dir");

  assert.throws(
    () => ACCOUNT._internals.executeSteps([
      { kind: "write", file, text: '{"bob":{}}\n', original: '{"alice":{}}\n' },
      { kind: "write", file: path.join(blockedParent, "x.json"), text: "x", original: null }
    ]),
    (err) => err.code === "IO_ERROR"
  );
  assert.equal(fs.readFileSync(file, "utf8"), '{"alice":{}}\n');
});
