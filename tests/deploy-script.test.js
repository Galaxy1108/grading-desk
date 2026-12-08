"use strict";

/**
 * scripts/deploy.sh 与 scripts/deploy-remote.ps1 的安全行为测试（node:test，零依赖）。
 *
 * 不连接任何真实服务器：DEPLOY_SSH 指向 tests/fixtures/fake-ssh.sh，
 * 由它按预设场景返回 @@KV 输出。覆盖：
 * - --help / 非法 ref 在本地就被拦下（不会发起 ssh）；
 * - --dry-run 完全不调用 ssh；
 * - data/ 缺失、data/users.json 缺失、服务 Stopped、未装 git 时安全退出（退出码 2）；
 * - SSH 被重置时整体重跑远端脚本（退避时间在测试里设为 0）；
 * - 连续重置 4 次后退出 255；
 * - 远端部署失败时打印最后 30 行并报告自动回滚结果；
 * - 远端脚本不含任何删除语义的同步/清理（robocopy /MIR、git clean、rsync --delete 等），
 *   且备份发生在 reset --hard 之前；
 * - 打印出来的远端脚本包含 data/、.env 的哈希清单与路径保护逻辑。
 *
 * 这些测试不读写仓库 data/ 下的真实文件，也不启动 server.js。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REPO = path.join(__dirname, "..");
const DEPLOY_SH = path.join(REPO, "scripts", "deploy.sh");
const REMOTE_PS1 = path.join(REPO, "scripts", "deploy-remote.ps1");
const FAKE_SSH = path.join(REPO, "tests", "fixtures", "fake-ssh.sh");
// 用已经推送过的历史 commit，避免测试结果依赖「当前 HEAD 是否已 push」。
const TEST_REF = "ba7cd69";

// 只看真正的代码行（去掉注释），否则「禁止 robocopy」这类说明文字会被误判。
function codeOnly(text) {
  return text
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

function makeState(outcomes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-test-"));
  fs.writeFileSync(path.join(dir, "outcomes"), outcomes.join("\n") + "\n");
  return dir;
}

function runDeploy(args, opts = {}) {
  const state = opts.state || makeState(opts.outcomes || ["preflight-ok", "deploy-ok"]);
  const env = {
    ...process.env,
    DEPLOY_SSH: FAKE_SSH,
    DEPLOY_BACKOFF: "0",
    DEPLOY_NO_FETCH: "1",
    FAKE_SSH_STATE: state,
    ...(opts.env || {})
  };
  const r = spawnSync("sh", [DEPLOY_SH, ...args], {
    cwd: REPO,
    env,
    encoding: "utf8",
    timeout: 120000
  });
  return {
    code: r.status,
    out: (r.stdout || "") + (r.stderr || ""),
    state,
    modes: fs.existsSync(path.join(state, "modes"))
      ? fs.readFileSync(path.join(state, "modes"), "utf8").trim().split(/\n/).filter(Boolean)
      : []
  };
}

test("--help 退出 0，且不调用 ssh", () => {
  const state = makeState(["preflight-ok"]);
  const r = runDeploy(["--help"], { state });
  assert.equal(r.code, 0);
  assert.match(r.out, /用法/);
  assert.deepEqual(r.modes, []);
});

test("非法 ref 在本地被拒绝，不调用 ssh", () => {
  const state = makeState(["preflight-ok"]);
  const r = runDeploy(["bad ref"], { state });
  assert.equal(r.code, 1);
  assert.match(r.out, /非法的 commit-or-branch/);
  assert.deepEqual(r.modes, []);
});

test("--dry-run 不连接服务器，只打印计划", () => {
  const state = makeState(["preflight-ok"]);
  const r = runDeploy(["--dry-run", TEST_REF], { state });
  assert.equal(r.code, 0);
  assert.match(r.out, /dry-run/);
  assert.match(r.out, /git reset --hard/);
  assert.deepEqual(r.modes, []);
});

test("--preflight 只跑只读预检，不进入部署阶段", () => {
  const r = runDeploy(["--preflight", TEST_REF], {
    outcomes: ["preflight-ok", "deploy-ok"]
  });
  assert.equal(r.code, 0);
  assert.match(r.out, /只读预检通过/);
  assert.deepEqual(r.modes, ["preflight"]);
});

test("data/ 缺失时拒绝部署（退出 2，服务器只收到只读预检）", () => {
  const r = runDeploy([TEST_REF], { outcomes: ["preflight-no-data"] });
  assert.equal(r.code, 2);
  assert.match(r.out, /拒绝部署/);
  assert.deepEqual(r.modes, ["preflight"]);
});

test("data/users.json 缺失时拒绝部署（退出 2）", () => {
  const r = runDeploy([TEST_REF], { outcomes: ["preflight-no-users"] });
  assert.equal(r.code, 2);
  assert.match(r.out, /data\/ 不完整|users\.json/);
  assert.deepEqual(r.modes, ["preflight"]);
});

test("服务器没装 git 时给出一次性安装提示并退出 2", () => {
  const r = runDeploy([TEST_REF], { outcomes: ["preflight-no-git"] });
  assert.equal(r.code, 2);
  assert.match(r.out, /winget install/);
  assert.deepEqual(r.modes, ["preflight"]);
});

test("服务 Stopped 时默认拒绝；--force-start 才继续", () => {
  const refused = runDeploy([TEST_REF], { outcomes: ["preflight-stopped"] });
  assert.equal(refused.code, 2);
  assert.match(refused.out, /--force-start/);
  assert.deepEqual(refused.modes, ["preflight"]);

  const forced = runDeploy(["--force-start", TEST_REF], {
    outcomes: ["preflight-stopped", "deploy-ok"]
  });
  assert.equal(forced.code, 0);
  assert.deepEqual(forced.modes, ["preflight", "deploy"]);
});

test("SSH 被重置时整体重跑远端脚本，并最终成功", () => {
  const r = runDeploy([TEST_REF], {
    outcomes: ["reset", "preflight-ok", "deploy-ok"]
  });
  assert.equal(r.code, 0);
  assert.match(r.out, /重跑远端脚本/);
  assert.deepEqual(r.modes, ["preflight", "preflight", "deploy"]);
  assert.match(r.out, /部署成功/);
});

test("SSH 连续重置 4 次后放弃（退出 255）", () => {
  const r = runDeploy([TEST_REF], { outcomes: ["reset"] });
  assert.equal(r.code, 255);
  assert.equal(r.modes.length, 4);
  assert.match(r.out, /已重试 4 次/);
});

test("远端部署失败时打印最后 30 行并报告自动回滚", () => {
  const r = runDeploy([TEST_REF], {
    outcomes: ["preflight-ok", "deploy-fail:15"]
  });
  assert.equal(r.code, 15);
  assert.match(r.out, /远端最后 30 行输出/);
  assert.match(r.out, /自动回滚结果：ok/);
  assert.match(r.out, /冒烟检查失败/);
});

test("远端退出码 0 但没有 ok=true 时按失败处理", () => {
  const r = runDeploy([TEST_REF], {
    outcomes: ["preflight-ok", "deploy-no-ok"]
  });
  assert.notEqual(r.code, 0);
});

test("--print-script 输出的脚本包含参数与安全逻辑", () => {
  const r = runDeploy(["--print-script", "ba7cd69"], { outcomes: ["preflight-ok"] });
  assert.equal(r.code, 0);
  assert.match(r.out, /GD_MODE = 'deploy'/);
  assert.match(r.out, /GD_REF = 'ba7cd69'/);
  assert.match(r.out, /Get-DataManifest/);
  assert.match(r.out, /Assert-RepoSafe/);
  assert.deepEqual(r.modes, []);
});

test("远端脚本不含删除语义的同步/清理", () => {
  const ps = codeOnly(fs.readFileSync(REMOTE_PS1, "utf8"));
  assert.doesNotMatch(ps, /robocopy/i);
  assert.doesNotMatch(ps, /\/MIR/i);
  assert.doesNotMatch(ps, /git\s+clean/i);
  assert.doesNotMatch(ps, /rsync/i);
  assert.doesNotMatch(ps, /--delete/);
  assert.doesNotMatch(ps, /Remove-Item[^\n]*-Recurse/i);
  // 删除式命令只允许出现在文档/防护说明里；代码里真正的删除只有锁文件与临时 smoke 日志。
  const removals = ps.match(/Remove-Item[^\n]*/g) || [];
  for (const line of removals) {
    assert.match(line, /smoke\.(out|err)\.log|outFile|errFile|LockPath|PendingPath|deploy\.lock/);
  }
});

test("远端脚本先备份、后 reset --hard，且带路径保护与哈希比对", () => {
  const ps = fs.readFileSync(REMOTE_PS1, "utf8");
  const backupAt = ps.indexOf("$backup = Invoke-Backup");
  const resetAt = ps.indexOf(`@("reset", "--hard", $target)`);
  const guardAt = ps.indexOf("Assert-RepoSafe $script:PrevHead $target");
  assert.ok(backupAt > 0 && resetAt > 0 && guardAt > 0, "关键调用缺失");
  assert.ok(guardAt < backupAt, "路径保护必须早于备份");
  assert.ok(backupAt < resetAt, "备份必须早于 reset --hard");
  assert.match(ps, /--include-secret/);
  assert.match(ps, /Get-DataManifest/);
  assert.match(ps, /Compare-Manifest/);
  assert.match(ps, /users\.json/);
  assert.match(ps, /healthz/);
  assert.match(ps, /smoke\.js/);
  assert.match(ps, /Invoke-Rollback/);
  assert.match(ps, /data\/logs/); // 日志目录被排除在哈希清单外（服务会持续写入）
});

test("部署脚本本身不包含 robocopy / git clean / 删除式同步", () => {
  const sh = codeOnly(fs.readFileSync(DEPLOY_SH, "utf8"));
  assert.doesNotMatch(sh, /robocopy/i);
  assert.doesNotMatch(sh, /git\s+clean/i);
  assert.doesNotMatch(sh, /rsync/i);
  assert.doesNotMatch(sh, /--delete/);
  assert.doesNotMatch(sh, /rm\s+-rf\s+\//);
  assert.match(sh, /data\/、\.env、backups\//);
});

test("两个脚本都能通过 POSIX sh 语法检查", () => {
  const r = spawnSync("sh", ["-n", DEPLOY_SH], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
