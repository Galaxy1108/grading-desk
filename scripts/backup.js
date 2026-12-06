#!/usr/bin/env node
"use strict";

/**
 * 零依赖数据备份。
 *
 * 把 data/ 下的 users.json、ai.json、rosters/、desk/、assets/ 打包成
 * backups/<YYYYMMDD-HHmmss>.tar.gz，并只保留最近 N 份（DESK_BACKUP_KEEP，默认 14）。
 *
 * 跨平台说明：归档用 POSIX ustar + gzip，全部由 Node 内置 zlib 生成，**不调用系统 tar**。
 * 因此 Linux / macOS / Windows（包括没有 bsdtar 的旧版 Windows）行为一致；
 * 产出的 .tar.gz 可直接 `tar -xzf` 解开，或用 7-Zip / WinRAR 打开。
 * 单个文件读入内存后顺序写出，内存峰值约为最大的那个文件，不随数据总量增长。
 *
 * 用法：
 *   node scripts/backup.js                      # 备份到 <repo>/backups/
 *   node scripts/backup.js --keep 30            # 保留最近 30 份
 *   node scripts/backup.js --data /srv/desk/data --out /srv/backups
 *   node scripts/backup.js --quiet              # 只输出错误（适合 cron）
 *   node scripts/backup.js --include-secret     # 连同 data/.secret 一起打包（整机迁移用）
 *
 * 退出码：0 成功；1 失败（失败不会留下半个归档）。
 * 安全：归档以 0600 写出、目录以 0700 创建；里面含加密的模型密钥与作文正文，不要提交进 git。
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { pipeline } = require("stream/promises");

const ROOT = path.join(__dirname, "..");
const DEFAULT_DATA_DIR = path.join(ROOT, "data");
const DEFAULT_OUT_DIR = path.join(ROOT, "backups");
const DEFAULT_KEEP = 14;
const BACKUP_NAME_RE = /^\d{8}-\d{6}\.tar\.gz$/;
const BLOCK = 512;

/** 备份内容：只包含用户数据；jobs/（可重建的批改缓存）与 logs/ 不打包。 */
const INCLUDE = [
  { name: "users.json", type: "file" },
  { name: "ai.json", type: "file" },
  { name: "rosters", type: "dir" },
  { name: "desk", type: "dir" },
  { name: "assets", type: "dir" }
];

/* ---------- 参数与环境变量 ---------- */

function loadEnv() {
  try {
    const text = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
    text.split(/\r?\n/).forEach((line) => {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) {
        let v = m[2].trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        process.env[m[1]] = v;
      }
    });
  } catch (e) { }
}

function parseArgs(argv) {
  const out = { dataDir: null, outDir: null, keep: null, quiet: false, help: false, includeSecret: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf("=");
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : null;
    const value = () => {
      if (inline !== null) return inline;
      const v = argv[++i];
      if (v === undefined) throw new Error(name + " 需要一个值");
      return v;
    };
    if (name === "--help" || name === "-h") out.help = true;
    else if (name === "--quiet" || name === "-q") out.quiet = true;
    else if (name === "--include-secret") out.includeSecret = true;
    else if (name === "--data" || name === "--data-dir") out.dataDir = value();
    else if (name === "--out" || name === "--out-dir") out.outDir = value();
    else if (name === "--keep") out.keep = Number(value());
    else throw new Error("未知参数：" + arg + "（用 --help 查看用法）");
  }
  return out;
}

function printHelp() {
  console.log([
    "用法：node scripts/backup.js [选项]",
    "",
    "  --data <dir>   要备份的数据目录，默认 <repo>/data",
    "  --out <dir>    备份输出目录，默认 <repo>/backups",
    "  --keep <n>     保留最近 n 份，默认 DESK_BACKUP_KEEP 或 14",
    "  --include-secret  连同 data/.secret 一起打包（迁移到新机器时才能解密 ai.json）",
    "  --quiet, -q    只输出错误",
    "  --help, -h     显示帮助",
    "",
    "示例：",
    "  node scripts/backup.js",
    "  node scripts/backup.js --keep 30",
    "  node scripts/backup.js --data /srv/desk/data --out /srv/backups"
  ].join("\n"));
}

/* ---------- ustar 头与目录遍历 ---------- */

function octalField(value, length) {
  const n = Math.max(0, Math.floor(Number(value) || 0));
  const digits = n.toString(8);
  if (digits.length > length - 1) throw new Error("tar 字段溢出：" + value);
  return digits.padStart(length - 1, "0") + "\0";
}

/**
 * ustar 的 name 字段只有 100 字节，超长路径拆成 prefix(155) + name(100)。
 * 实在放不下就抛错（宁可不备份，也不写坏归档）。
 */
function splitName(rel) {
  const isDir = rel.endsWith("/");
  const body = isDir ? rel.replace(/\/+$/, "") : rel;
  if (!body) throw new Error("tar 条目名为空");
  if (Buffer.byteLength(body, "utf8") <= 100) {
    return { prefix: "", name: isDir ? body + "/" : body };
  }
  let idx = body.lastIndexOf("/");
  while (idx > 0) {
    const prefix = body.slice(0, idx);
    const name = body.slice(idx + 1) + (isDir ? "/" : "");
    if (Buffer.byteLength(name, "utf8") <= 100 && Buffer.byteLength(prefix, "utf8") <= 155) {
      return { prefix, name };
    }
    idx = body.lastIndexOf("/", idx - 1);
  }
  throw new Error("路径过长，ustar 格式无法表示：" + rel);
}

function tarHeader(rel, size, mtimeSec, mode, typeflag) {
  const { prefix, name } = splitName(rel);
  const header = Buffer.alloc(BLOCK, 0);
  header.write(name, 0, "utf8");
  header.write(octalField(mode, 8), 100, "ascii");
  header.write(octalField(0, 8), 108, "ascii"); // uid
  header.write(octalField(0, 8), 116, "ascii"); // gid
  header.write(octalField(size, 12), 124, "ascii");
  header.write(octalField(mtimeSec, 12), 136, "ascii");
  header.fill(0x20, 148, 156); // 校验和字段先按空格计算
  header.write(typeflag, 156, "ascii");
  header.write("ustar", 257, "ascii"); // magic "ustar\0"
  header.write("00", 263, "ascii"); // version
  if (prefix) header.write(prefix, 345, "utf8");
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += header[i];
  header.write(octalField(sum, 8), 148, "ascii"); // 6 位八进制 + NUL，第 8 字节保留空格
  return header;
}

function padding(size) {
  const pad = (BLOCK - (size % BLOCK)) % BLOCK;
  return pad ? Buffer.alloc(pad) : null;
}

async function* fileEntry(abs, rel, stat, stats) {
  let buf;
  try {
    buf = fs.readFileSync(abs);
  } catch (e) {
    stats.skipped.push(rel);
    return;
  }
  stats.files++;
  stats.bytes += buf.length;
  // 归档内一律收紧权限，避免解开后出现 world-readable 的用户数据。
  yield tarHeader(rel, buf.length, Math.floor(stat.mtimeMs / 1000), 0o600, "0");
  if (buf.length) yield buf;
  const pad = padding(buf.length);
  if (pad) yield pad;
}

async function* dirEntry(rel, stat, stats) {
  stats.dirs++;
  yield tarHeader(rel.replace(/\/+$/, "") + "/", 0, Math.floor(stat.mtimeMs / 1000), 0o700, "5");
}

async function* dirTree(absDir, relDir, stats) {
  let stat;
  try {
    stat = fs.statSync(absDir);
  } catch (e) {
    stats.missing.push(relDir);
    return;
  }
  yield* dirEntry(relDir, stat, stats);
  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch (e) {
    stats.skipped.push(relDir + "/");
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const abs = path.join(absDir, entry.name);
    const rel = relDir + "/" + entry.name;
    // 不跟随符号链接：避免把仓库外的文件打进备份。
    if (entry.isSymbolicLink()) { stats.skipped.push(rel); continue; }
    if (entry.isDirectory()) {
      yield* dirTree(abs, rel, stats);
      continue;
    }
    if (!entry.isFile()) { stats.skipped.push(rel); continue; }
    // 跳过正在写入的临时文件（lib/desk.js 的 *.tmp），避免归档里出现半个 JSON。
    if (/\.tmp$/i.test(entry.name)) { stats.skipped.push(rel); continue; }
    let fileStat;
    try {
      fileStat = fs.statSync(abs);
    } catch (e) {
      stats.skipped.push(rel);
      continue;
    }
    yield* fileEntry(abs, rel, fileStat, stats);
  }
}

async function* tarStream(dataDir, stats, includes) {
  for (const item of includes || INCLUDE) {
    const abs = path.join(dataDir, item.name);
    let stat;
    try {
      stat = fs.lstatSync(abs);
    } catch (e) {
      stats.missing.push(item.name);
      continue;
    }
    if (stat.isSymbolicLink() || (item.type === "file" && !stat.isFile())) {
      stats.skipped.push(item.name);
      continue;
    }
    if (stat.isDirectory()) yield* dirTree(abs, item.name, stats);
    else yield* fileEntry(abs, item.name, stat, stats);
  }
  yield Buffer.alloc(BLOCK * 2); // 两个全零块结束归档
}

/* ---------- 备份文件与保留 ---------- */

function timestamp(date) {
  const p = (n) => String(n).padStart(2, "0");
  return date.getFullYear() + p(date.getMonth() + 1) + p(date.getDate()) +
    "-" + p(date.getHours()) + p(date.getMinutes()) + p(date.getSeconds());
}

function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KiB";
  return (n / 1024 / 1024).toFixed(1) + " MiB";
}

/** 只清理本脚本生成的 <YYYYMMDD-HHmmss>.tar.gz，别的手工文件一概不碰。 */
function pruneBackups(outDir, keep, log) {
  let names = [];
  try {
    names = fs.readdirSync(outDir);
  } catch (e) {
    return 0;
  }
  // 时间戳定长且按字典序 == 时间序，最旧的排在前面。
  const backups = names.filter((name) => BACKUP_NAME_RE.test(name)).sort();
  let removed = 0;
  while (backups.length > keep) {
    const name = backups.shift();
    try {
      fs.unlinkSync(path.join(outDir, name));
      removed++;
    } catch (e) {
      log("[backup] 清理失败：" + name + "（" + e.message + "）");
    }
  }
  return removed;
}

/* ---------- 主流程 ---------- */

async function main() {
  loadEnv();
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error("[backup] " + e.message);
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    printHelp();
    return;
  }

  const log = args.quiet ? () => { } : (msg) => console.log(msg);
  const dataDir = path.resolve(args.dataDir || DEFAULT_DATA_DIR);
  const outDir = path.resolve(args.outDir || DEFAULT_OUT_DIR);
  if (args.keep !== null && (!Number.isFinite(args.keep) || args.keep < 1)) {
    throw new Error("--keep 需要 >= 1 的整数");
  }
  const keepRaw = args.keep === null ? Number(process.env.DESK_BACKUP_KEEP) : args.keep;
  const keep = Number.isFinite(keepRaw) && keepRaw >= 1 ? Math.floor(keepRaw) : DEFAULT_KEEP;

  let dataStat;
  try {
    dataStat = fs.statSync(dataDir);
  } catch (e) {
    throw new Error("数据目录不存在：" + dataDir);
  }
  if (!dataStat.isDirectory()) throw new Error("数据目录不是文件夹：" + dataDir);

  const stats = { files: 0, dirs: 0, bytes: 0, missing: [], skipped: [] };
  const includes = INCLUDE.concat(args.includeSecret ? [{ name: ".secret", type: "file" }] : []);
  // 先确认至少有一项真实数据，避免在全新部署上产出"空备份"还当成成功。
  const present = includes.filter((item) => {
    try { return fs.existsSync(path.join(dataDir, item.name)); } catch (e) { return false; }
  });
  if (!present.length) throw new Error("数据目录里没有可备份的内容（users.json / ai.json / rosters / desk / assets）");

  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const finalFile = path.join(outDir, timestamp(new Date()) + ".tar.gz");
  const tmpFile = finalFile + ".tmp-" + process.pid;

  try {
    // 先写临时文件，成功后再改名：中途失败不会留下半截 .tar.gz。
    await pipeline(
      tarStream(dataDir, stats, includes),
      zlib.createGzip({ level: 9 }),
      fs.createWriteStream(tmpFile, { mode: 0o600 })
    );
    if (!stats.files) throw new Error("没有读到任何数据文件");
    fs.renameSync(tmpFile, finalFile);
  } catch (e) {
    try { fs.unlinkSync(tmpFile); } catch (e2) { }
    throw e;
  }

  const size = fs.statSync(finalFile).size;
  log("[backup] " + finalFile + "（" + formatBytes(size) + "，" + stats.files + " 个文件）");
  if (stats.missing.length) log("[backup] 跳过不存在：" + stats.missing.join("、"));
  if (stats.skipped.length) log("[backup] 跳过 " + stats.skipped.length + " 个非普通文件/临时文件");
  const removed = pruneBackups(outDir, keep, log);
  log("[backup] 保留最近 " + keep + " 份" + (removed ? "，已清理 " + removed + " 份旧备份" : ""));
}

if (require.main === module) {
  main().catch((e) => {
    console.error("[backup] 失败：" + (e && e.message ? e.message : e));
    process.exitCode = 1;
  });
}

module.exports = { timestamp, splitName, tarHeader, pruneBackups, main };
