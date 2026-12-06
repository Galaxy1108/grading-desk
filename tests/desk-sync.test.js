"use strict";

/**
 * lib/desk.js 的 applySync 合并语义测试（node:test，零依赖）。
 *
 * 数据目录通过 DESK_DATA_DIR / DESK_ASSET_DIR 注入到 os.tmpdir() 下的临时目录，
 * 因此不会读写在仓库 data/ 下的任何真实文件。测试结束后递归删除临时目录。
 *
 * 覆盖：新建/合并作业、增删提交、rev 递增、deleted/deletedAssignments tombstone、
 * 非法 patch 容错、并发串行、reset、.bak 回退、账号名清洗、扫描件资产抽取与校验。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "desk-sync-"));
const DATA_DIR = path.join(TMP, "desk");
const ASSET_DIR = path.join(TMP, "assets");
process.env.DESK_DATA_DIR = DATA_DIR;
process.env.DESK_ASSET_DIR = ASSET_DIR;

const desk = require("../lib/desk");

let seq = 0;
function user(prefix) {
  return (prefix || "u") + "-" + ++seq;
}

// 用 exit 钩子做清理：Node 18.0 起可用，不依赖较新的 test.after()
process.once("exit", () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

/* ---------- 读取与空状态 ---------- */

test("get / rev：没有状态文件时返回空状态，rev 为 0", () => {
  const u = user("empty");
  const got = desk.get(u);
  assert.equal(got.rev, 0);
  assert.equal(got.updatedAt, "");
  assert.deepEqual(got.state.assignments, []);
  assert.deepEqual(got.state.prompts, {});
  assert.deepEqual(got.state.deleted, {});
  assert.equal(got.state.usage, null);
  assert.deepEqual(desk.rev(u), { rev: 0, updatedAt: "" });
});

test("get：磁盘上类型异常的字段被规范化", () => {
  const u = user("norm");
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(desk.fileFor(u), JSON.stringify({ rev: "7", assignments: "x", prompts: [], deleted: null }));
  const st = desk.get(u).state;
  assert.equal(st.rev, 7);
  assert.deepEqual(st.assignments, []);
  assert.deepEqual(st.prompts, {});
  assert.deepEqual(st.deleted, {});
  assert.deepEqual(st.extraClasses, []);
});

/* ---------- applySync：作业 ---------- */

test("applySync：upsertAssignments 新建作业并递增 rev", async () => {
  const u = user("create");
  const r1 = await desk.applySync(u, { upsertAssignments: [{ id: "a1", title: "T1" }] });
  assert.equal(r1.rev, 1);
  assert.equal(r1.assignments, 1);
  assert.ok(Date.parse(r1.updatedAt) > 0);

  const st1 = desk.get(u).state;
  assert.equal(st1.assignments.length, 1);
  assert.equal(st1.assignments[0].id, "a1");
  assert.equal(st1.assignments[0].title, "T1");
  assert.deepEqual(st1.assignments[0].submissions, []);

  const r2 = await desk.applySync(u, { upsertAssignments: [{ id: "a2", title: "T2" }] });
  assert.equal(r2.rev, 2);
  assert.deepEqual(desk.get(u).state.assignments.map((a) => a.id), ["a1", "a2"]);
  assert.equal(desk.rev(u).rev, 2);
  assert.equal(desk.rev(u).updatedAt, r2.updatedAt);
});

test("applySync：重复 upsert 作业是字段合并，且不覆盖已有提交", async () => {
  const u = user("merge");
  await desk.applySync(u, { upsertAssignments: [{ id: "a1", title: "T1", className: "一班" }] });
  await desk.applySync(u, { upsertSubmissions: [{ assignmentId: "a1", sub: { id: "s1", name: "小明" } }] });
  // 第二次 upsert 只带 title；即便带 submissions 也不应清空/注入提交
  await desk.applySync(u, { upsertAssignments: [{ id: "a1", title: "T2", submissions: [{ id: "hacked" }] }] });

  const a = desk.get(u).state.assignments[0];
  assert.equal(a.title, "T2");
  assert.equal(a.className, "一班");
  assert.equal(a.submissions.length, 1);
  assert.equal(a.submissions[0].id, "s1");
});

test("applySync：upsertAssignments 只认带 id 的对象", async () => {
  const u = user("noid");
  const r = await desk.applySync(u, {
    upsertAssignments: [null, {}, { title: "no id" }, { id: "ok" }, "string", 42]
  });
  assert.equal(r.rev, 1);
  assert.deepEqual(desk.get(u).state.assignments.map((a) => a.id), ["ok"]);
});

/* ---------- applySync：提交 ---------- */

test("applySync：upsertSubmissions 按 id 新增/替换，未知作业忽略", async () => {
  const u = user("sub");
  await desk.applySync(u, { upsertAssignments: [{ id: "a1" }] });
  await desk.applySync(u, {
    upsertSubmissions: [
      { assignmentId: "a1", sub: { id: "s1", name: "A", score: 12 } },
      { assignmentId: "missing", sub: { id: "s9", name: "X" } },
      { assignmentId: "a1" },
      { sub: { id: "s8" } },
      null
    ]
  });

  let subs = desk.get(u).state.assignments[0].submissions;
  assert.equal(subs.length, 1);
  assert.equal(subs[0].id, "s1");

  await desk.applySync(u, { upsertSubmissions: [{ assignmentId: "a1", sub: { id: "s1", name: "A2", score: 15 } }] });
  subs = desk.get(u).state.assignments[0].submissions;
  assert.equal(subs.length, 1);
  assert.equal(subs[0].name, "A2");
  assert.equal(subs[0].score, 15);
});

test("applySync：removeSubmissions 按 id 删除，其他作业的提交不受影响", async () => {
  const u = user("rm-sub");
  await desk.applySync(u, { upsertAssignments: [{ id: "a1" }, { id: "a2" }] });
  await desk.applySync(u, {
    upsertSubmissions: [
      { assignmentId: "a1", sub: { id: "s1" } },
      { assignmentId: "a1", sub: { id: "s2" } },
      { assignmentId: "a2", sub: { id: "s3" } }
    ]
  });

  await desk.applySync(u, { removeSubmissions: ["s1", "s3"] });
  const st = desk.get(u).state;
  const byId = (id) => st.assignments.find((a) => a.id === id);
  assert.deepEqual(byId("a1").submissions.map((s) => s.id), ["s2"]);
  assert.deepEqual(byId("a2").submissions, []);
});

test("applySync：removeAssignments 删除整个作业", async () => {
  const u = user("rm-assign");
  await desk.applySync(u, { upsertAssignments: [{ id: "a1" }, { id: "a2" }] });
  await desk.applySync(u, { upsertSubmissions: [{ assignmentId: "a1", sub: { id: "s1" } }] });
  await desk.applySync(u, { removeAssignments: ["a1"] });
  assert.deepEqual(desk.get(u).state.assignments.map((a) => a.id), ["a2"]);
});

/* ---------- applySync：tombstone ---------- */

test("applySync：deleted / deletedAssignments tombstone 落盘并在无关 patch 后保留", async () => {
  const u = user("tomb");
  const when = "2026-01-01T00:00:00.000Z";
  await desk.applySync(u, {
    deleted: { s1: when },
    deletedAssignments: { a1: when }
  });

  let st = desk.get(u).state;
  assert.equal(st.deleted.s1, when);
  assert.equal(st.deletedAssignments.a1, when);

  // 无关 patch 不带 deleted 字段时，tombstone 不能被清掉
  await desk.applySync(u, { upsertAssignments: [{ id: "a9" }] });
  st = desk.get(u).state;
  assert.equal(st.deleted.s1, when);
  assert.equal(st.deletedAssignments.a1, when);
});

/* ---------- applySync：prompts / metaOverrides / usage ---------- */

test("applySync：prompts / metaOverrides / usage 写入并回读", async () => {
  const u = user("meta");
  await desk.applySync(u, {
    prompts: { a1: "请批改" },
    metaOverrides: { a1: { title: "覆盖标题" } },
    usage: { calls: 3, tokens: 1200 }
  });

  const st = desk.get(u).state;
  assert.equal(st.prompts.a1, "请批改");
  assert.deepEqual(st.metaOverrides.a1, { title: "覆盖标题" });
  assert.equal(st.usage.calls, 3);
  assert.equal(st.usage.tokens, 1200);
});

test("applySync：非法字段类型不抛错、也不会把状态写坏", async () => {
  const u = user("bad");
  const r = await desk.applySync(u, null);
  assert.equal(r.rev, 1);

  const r2 = await desk.applySync(u, {
    upsertAssignments: "nope",
    removeSubmissions: 42,
    prompts: [],
    metaOverrides: "x",
    deleted: 7,
    extraClasses: [" 一班 ", "", null, "二班"]
  });
  assert.equal(r2.rev, 2);

  const st = desk.get(u).state;
  assert.equal(typeof st.prompts, "object");
  assert.ok(!Array.isArray(st.prompts));
  assert.equal(typeof st.metaOverrides, "object");
  assert.ok(!Array.isArray(st.metaOverrides));
  assert.deepEqual(st.extraClasses, ["一班", "二班"]);
  assert.deepEqual(st.assignments, []);
});

/* ---------- 并发与 rev ---------- */

test("applySync：同一用户并发调用串行执行，rev 与变更都不丢", async () => {
  const u = user("lock");
  await Promise.all(
    Array.from({ length: 8 }, (_, i) => desk.applySync(u, { upsertAssignments: [{ id: "a" + i }] }))
  );
  const st = desk.get(u).state;
  assert.equal(st.assignments.length, 8);
  assert.equal(st.rev, 8);
  assert.deepEqual(
    st.assignments.map((a) => a.id).sort(),
    Array.from({ length: 8 }, (_, i) => "a" + i).sort()
  );
});

test("reset：清空状态并把 rev 继续递增", async () => {
  const u = user("reset");
  await desk.applySync(u, { upsertAssignments: [{ id: "a1" }], deleted: { s1: "x" } });
  const r = await desk.reset(u);
  assert.equal(r.rev, 2);

  const st = desk.get(u).state;
  assert.equal(st.rev, 2);
  assert.deepEqual(st.assignments, []);
  assert.deepEqual(st.deleted, {});
  assert.ok(Date.parse(st.updatedAt) > 0);
});

test("load：主文件损坏时回退到 .bak 备份", async () => {
  const u = user("bak");
  await desk.applySync(u, { upsertAssignments: [{ id: "a1" }] }); // rev 1（此时还没有 .bak）
  await desk.applySync(u, { upsertAssignments: [{ id: "a2" }] }); // rev 2，.bak 保存 rev 1
  fs.writeFileSync(desk.fileFor(u), "{ 这不是 JSON");

  const st = desk.get(u).state;
  assert.equal(st.rev, 1);
  assert.deepEqual(st.assignments.map((a) => a.id), ["a1"]);
});

/* ---------- 路径与资产 ---------- */

test("fileFor：账号名被清洗，文件始终落在注入的数据目录内", () => {
  const p = desk.fileFor("../evil name");
  assert.ok(p.startsWith(DATA_DIR + path.sep));
  assert.equal(path.basename(p), ".._evil_name.json");
  assert.equal(path.basename(desk.fileFor(undefined)), "unknown.json");
  assert.equal(path.basename(desk.fileFor(123)), "123.json");
  // 临时目录之外（仓库 data/）不应被命中
  assert.ok(p.startsWith(os.tmpdir()));
});

test("assetPath：只接受本账号目录下的 32 位 hash 图片名", () => {
  const ok = "0123456789abcdef0123456789abcdef.jpg";
  const p = desk.assetPath("u1", ok);
  assert.equal(p, path.join(ASSET_DIR, "u1", ok));

  const bad = [
    null,
    "",
    "abc.jpg",
    "0123456789abcdef0123456789abcdef.gif",
    "0123456789ABCDEF0123456789abcdef.jpg",
    "../0123456789abcdef0123456789abcdef.jpg",
    "0123456789abcdef0123456789abcdef.jpg/../x",
    "0123456789abcdef0123456789abcdef.jpg\0"
  ];
  for (const name of bad) {
    assert.equal(desk.assetPath("u1", name), null, "应拒绝资产名: " + JSON.stringify(name));
  }
  assert.equal(desk.assetUrl(ok), "/api/desk/asset/" + ok);
});

test("applySync：提交里的 data URL 扫描件抽成 assets 文件，状态只存引用", async () => {
  const u = user("scan");
  const png = "data:image/png;base64," + Buffer.from("pretend-png-bytes").toString("base64");
  const gif = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  await desk.applySync(u, { upsertAssignments: [{ id: "a1" }] });

  const r = await desk.applySync(u, {
    upsertSubmissions: [{ assignmentId: "a1", sub: { id: "s1", scan: [png, gif] } }]
  });

  const st = desk.get(u).state;
  const scan = st.assignments[0].submissions[0].scan;
  assert.equal(scan.length, 2);
  assert.match(scan[0], /^\/api\/desk\/asset\/[a-f0-9]{32}\.png$/);
  assert.equal(scan[1], gif, "不支持的 MIME 应原样保留");

  const name = scan[0].slice("/api/desk/asset/".length);
  const file = desk.assetPath(u, name);
  assert.ok(file && fs.existsSync(file));
  assert.equal(fs.readFileSync(file, "utf8"), "pretend-png-bytes");

  assert.deepEqual(r.scans, { s1: scan });
  const raw = fs.readFileSync(desk.fileFor(u), "utf8");
  assert.ok(!raw.includes("data:image/png"), "状态文件不应再内嵌 PNG 的 data URL");

  // 已迁移的引用再次同步时不会重复抽取，也不会改变 scan
  const again = await desk.applySync(u, {});
  assert.deepEqual(again.scans, {});
  assert.deepEqual(desk.get(u).state.assignments[0].submissions[0].scan, scan);
});
