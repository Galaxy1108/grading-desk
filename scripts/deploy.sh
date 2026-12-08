#!/bin/sh
# deploy.sh - 一条命令把服务器更新到指定 commit，并完成备份、重启、健康检查与冒烟验证。
#
# 用法：
#   ./scripts/deploy.sh                 # 部署 origin/main 的最新提交
#   ./scripts/deploy.sh ba7cd69         # 回滚 / 部署指定 commit 或分支
#   ./scripts/deploy.sh --dry-run main  # 只打印计划，不连接服务器
#
# 设计约束（2026-12-08 数据事故之后）：
#   * 服务器上的代码只用 `git fetch` + `git reset --hard` 更新（只动 Git 跟踪的文件），
#     绝不使用 robocopy /MIR、git clean、rsync --delete 等带删除语义的同步；
#   * data/、.env、backups/ 不在更新范围内。目标提交若跟踪这些路径（data/.gitkeep 除外），
#     或本次更新会删除它们，脚本直接拒绝；
#   * 更新代码前先在服务器上调用 scripts/backup.js --include-secret 备份 data/，
#     备份失败就中止，工作树一个字节都不改；
#   * 更新前后对 data/ 与 .env 做 SHA256 清单比对，不一致立即中止并回滚到部署前 commit；
#   * data/users.json 缺失（如数据事故）时脚本只读不写，直接退出 2；
#   * 部署任何一步失败，服务器都会尝试把仓库与服务恢复到部署前状态；
#   * --preflight 只跑只读检查，用于在不改动服务器的前提下确认部署条件；
#   * SSH 被重置时整体重跑远端脚本，最多 4 次尝试，退避 10/20/40 秒。
#
# 退出码：
#   0  成功
#   1  用法 / 本地检查失败（未连接服务器）
#   2  远端预检拒绝（数据缺失、服务未运行、未装 git 等；服务器未被修改）
#   10 远端 git 操作失败         11 备份失败
#   12 路径保护拦截（拒绝更新）   13 data/ 哈希不一致（已回滚）
#   14 服务重启或 /healthz 失败   15 冒烟检查失败（已回滚）
#   16 另一个部署正在进行         255 SSH 连续重试仍失败
#
# 环境变量：
#   DEPLOY_HOST（默认 server）、DEPLOY_DIR、DEPLOY_SERVICE、DEPLOY_BASE_URL、
#   DEPLOY_REPO_URL、DEPLOY_SMOKE_USER/DEPLOY_SMOKE_PASS、DEPLOY_BACKOFF（默认 10 秒）、
#   DEPLOY_SSH（默认 ssh，测试用）、DEPLOY_NO_FETCH=1（不更新本地 origin 信息）

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
REMOTE_SCRIPT="$SCRIPT_DIR/deploy-remote.ps1"

SSH_HOST=${DEPLOY_HOST:-server}
DEPLOY_DIR=${DEPLOY_DIR:-"C:\data\web\essay-marking"}
DEPLOY_SERVICE=${DEPLOY_SERVICE:-EssayMarking}
BASE_URL=${DEPLOY_BASE_URL:-http://127.0.0.1:8781}
REPO_URL=${DEPLOY_REPO_URL:-https://github.com/Galaxy1108/grading-desk.git}
SMOKE_USER=${DEPLOY_SMOKE_USER:-teacher}
SMOKE_PASS=${DEPLOY_SMOKE_PASS:-desk-demo}
BACKOFF=${DEPLOY_BACKOFF:-10}
SSH_CMD=${DEPLOY_SSH:-ssh}

REF=main
REF_GIVEN=0
DRY_RUN=0
PREFLIGHT_ONLY=0
SKIP_SMOKE=0
FORCE_START=0
NO_ROLLBACK=0
PRINT_SCRIPT=0
HEALTH_SECONDS=${DEPLOY_HEALTH_SECONDS:-60}
DO_FETCH=1
if [ "${DEPLOY_NO_FETCH:-0}" = "1" ]; then DO_FETCH=0; fi

TMPDIR_DEPLOY=${TMPDIR:-/tmp}
WORK_DIR=$(mktemp -d "$TMPDIR_DEPLOY/grading-desk-deploy.XXXXXX" 2>/dev/null || mktemp -d)
LOG="$WORK_DIR/remote.log"
STREAM="$WORK_DIR/remote-stream.ps1"
T0=$(date +%s)

cleanup() { rm -rf "$WORK_DIR" 2>/dev/null || true; }
trap cleanup EXIT HUP INT TERM

say() { printf '%s\n' "$*"; }

fail() {
  code=$1
  shift
  printf 'deploy: %s\n' "$*" >&2
  exit "$code"
}

usage() {
  cat <<'EOF'
用法: ./scripts/deploy.sh [选项] [commit-or-branch]

默认部署 origin/main；参数可以是分支名、tag 或完整/短 commit hash。

选项:
  --dry-run             只打印将要执行的步骤（含远端脚本预览），不连接服务器
  --preflight           只在服务器上做只读检查（不装 git、不 init/fetch/reset、不备份、
                        不重启、不写 data/），确认能不能部署
  --print-script        打印流式发送给服务器的完整脚本，然后退出
  --no-smoke            跳过冒烟检查
  --force-start         服务未运行 / healthz 异常时仍然部署（默认拒绝）
  --no-rollback         远端失败时不自动回滚（默认会回滚到部署前 commit）
  --health-seconds N    /healthz 等待秒数（默认 60）
  -h, --help            显示本帮助

回滚:
  ./scripts/deploy.sh <旧 commit>     # 例如 ./scripts/deploy.sh ba7cd69

说明:
  data/、.env、backups/ 不参与代码更新；部署前会自动备份 data/，
  部署前后比对 SHA256 清单，不一致会中止并回滚。
EOF
}

ps_quote() { printf '%s' "$1" | sed "s/'/''/g"; }

kv() {
  # Windows PowerShell 的 WriteLine 是 CRLF，先去掉 \r 再比较/展示
  sed -n "s/^@@KV $1=//p" "$LOG" 2>/dev/null | tr -d '\r' | tail -n 1 || true
}

kv_lower() {
  kv "$1" | tr 'A-Z' 'a-z'
}

# 把参数写成 PS 变量声明 + 远端脚本，一起从 stdin 送过去。
build_stream() {
  mode=$1
  {
    printf '%s\n' "\$env:GD_MODE = '$(ps_quote "$mode")'"
    printf '%s\n' "\$env:GD_REF = '$(ps_quote "$REF")'"
    printf '%s\n' "\$env:GD_REPO_URL = '$(ps_quote "$REPO_URL")'"
    printf '%s\n' "\$env:GD_DIR = '$(ps_quote "$DEPLOY_DIR")'"
    printf '%s\n' "\$env:GD_SERVICE = '$(ps_quote "$DEPLOY_SERVICE")'"
    printf '%s\n' "\$env:GD_BASE_URL = '$(ps_quote "$BASE_URL")'"
    printf '%s\n' "\$env:GD_SMOKE_USER = '$(ps_quote "$SMOKE_USER")'"
    printf '%s\n' "\$env:GD_SMOKE_PASS = '$(ps_quote "$SMOKE_PASS")'"
    printf '%s\n' "\$env:GD_HEALTH_SECONDS = $HEALTH_SECONDS"
    printf '%s\n' "\$env:GD_SKIP_SMOKE = '$SKIP_SMOKE'"
    printf '%s\n' "\$env:GD_FORCE_START = '$FORCE_START'"
    printf '%s\n' "\$env:GD_NO_ROLLBACK = '$NO_ROLLBACK'"
    cat "$REMOTE_SCRIPT"
  } > "$STREAM"
}

# 执行一次远端脚本；stdout/stderr 由调用方重定向。
run_remote() {
  mode=$1
  build_stream "$mode"
  "$SSH_CMD" -T -o BatchMode=yes -o ConnectTimeout=20 \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    "$SSH_HOST" 'powershell -NoProfile -ExecutionPolicy Bypass -Command -' < "$STREAM"
}

reset_retryable() {
  # $1 = exit code, $2 = log file
  if [ "$1" -eq 255 ]; then return 0; fi
  # 16 = deploy lock held; usually our own orphaned attempt after a dropped ssh, so retry.
  if [ "$1" -eq 16 ]; then return 0; fi
  if grep -Eiq 'connection (reset|closed|refused|timed out)|broken pipe|kex_exchange_identification|ssh_exchange_identification|client_loop|network is unreachable' "$2" 2>/dev/null; then
    return 0
  fi
  return 1
}

show_log() {
  # 隐藏 @@KV 行，保留人类可读输出；Windows 的 CRLF 一并去掉
  sed '/^@@KV /d' "$LOG" 2>/dev/null | tr -d '\r' || true
}

show_last_lines() {
  lines=$1
  say ""
  say "----- 远端最后 $lines 行输出 -----"
  sed '/^@@KV /d' "$LOG" 2>/dev/null | tr -d '\r' | tail -n "$lines" || true
  say "---------------------------------"
}

explain_exit() {
  case "$1" in
    1) say "本地检查失败，未连接服务器。" ;;
    2) say "远端预检拒绝执行：服务器没有被修改。请先修复上面的问题（数据缺失 / 服务未运行 / 未安装 git）。" ;;
    10) say "远端 git 操作失败：提交未推送、网络不可用或仓库损坏。" ;;
    11) say "data/ 备份失败：未更新任何代码。请检查磁盘空间与 backups/ 目录。" ;;
    12) say "路径保护拦截：目标提交跟踪或会删除 data/、.env、backups/，出于安全拒绝部署。" ;;
    13) say "data/ 哈希与部署前不一致，已中止并回滚代码。" ;;
    14) say "服务重启后 /healthz 未返回 200，已回滚代码。" ;;
    15) say "冒烟检查失败，已回滚代码。" ;;
    16) say "部署锁被占用（可能是另一个部署，或上次 ssh 断开后残留的进程）；多次重试仍占用时请检查服务器上的 grading-desk-deploy.lock。" ;;
    255) say "SSH 连续失败（主机限流或网络中断），已重试 4 次。" ;;
    *) say "部署失败，退出码 $1。" ;;
  esac
}

# ------------------------------------------------------------------ 参数解析

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --dry-run) DRY_RUN=1 ;;
    --preflight) PREFLIGHT_ONLY=1 ;;
    --print-script) PRINT_SCRIPT=1 ;;
    --no-smoke) SKIP_SMOKE=1 ;;
    --force-start) FORCE_START=1 ;;
    --no-rollback) NO_ROLLBACK=1 ;;
    --health-seconds)
      [ $# -ge 2 ] || fail 1 "--health-seconds 需要一个数字"
      HEALTH_SECONDS=$2
      shift
      ;;
    --health-seconds=*) HEALTH_SECONDS=${1#*=} ;;
    --) shift; break ;;
    -*) fail 1 "未知选项: $1（用 --help 查看用法）" ;;
    *)
      if [ "$REF_GIVEN" = "1" ]; then fail 1 "只接受一个 commit-or-branch 参数"; fi
      REF=$1
      REF_GIVEN=1
      ;;
  esac
  shift
done

case "$HEALTH_SECONDS" in
  ''|*[!0-9]*) fail 1 "--health-seconds 必须是正整数" ;;
esac
[ "$HEALTH_SECONDS" -ge 5 ] || fail 1 "--health-seconds 至少 5 秒"

# ref 白名单：分支/标签/短 hash 的常见字符，拒绝选项注入与可疑路径
case "$REF" in
  ''|.*|*..*|-*|*[!A-Za-z0-9._/@+-]*)
    fail 1 "非法的 commit-or-branch: '$REF'"
    ;;
esac

[ -f "$REMOTE_SCRIPT" ] || fail 1 "找不到远端脚本 $REMOTE_SCRIPT"

if [ "$PRINT_SCRIPT" = "1" ]; then
  build_stream deploy
  cat "$STREAM"
  exit 0
fi

# ------------------------------------------------------------------ 本地信息

COMMIT=""
LOCAL_HEAD="-"
if command -v git >/dev/null 2>&1 && [ -d "$REPO_DIR/.git" ]; then
  LOCAL_HEAD=$(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo "-")
  if [ "$DO_FETCH" = "1" ] && [ "$DRY_RUN" = "0" ]; then
    GIT_TERMINAL_PROMPT=0 git -C "$REPO_DIR" fetch --quiet origin main 2>/dev/null \
      || say "警告：无法 fetch origin/main，本地远端信息可能已过期"
  fi
  COMMIT=$(git -C "$REPO_DIR" rev-parse --verify --quiet "$REF^{commit}" 2>/dev/null || true)
  if [ -z "$COMMIT" ]; then
    COMMIT=$(git -C "$REPO_DIR" rev-parse --verify --quiet "origin/$REF^{commit}" 2>/dev/null || true)
  fi
fi

say "== 部署计划 =="
say "  本地 HEAD       : $LOCAL_HEAD"
say "  目标 ref        : $REF"
if [ -n "$COMMIT" ]; then
  SHORT=$(git -C "$REPO_DIR" rev-parse --short "$COMMIT" 2>/dev/null || echo "$COMMIT")
  SUBJECT=$(git -C "$REPO_DIR" log -1 --format=%s "$COMMIT" 2>/dev/null || true)
  say "  目标 commit     : $SHORT $SUBJECT"
  AHEAD=$(git -C "$REPO_DIR" log --oneline "origin/main..$COMMIT" 2>/dev/null || true)
  if [ -n "$AHEAD" ]; then
    say "  本地领先 origin/main:"
    printf '%s\n' "$AHEAD" | sed 's/^/      /'
  else
    say "  本地领先 origin/main: 无未推送提交"
  fi
  BEHIND=$(git -C "$REPO_DIR" rev-list --count "$COMMIT..origin/main" 2>/dev/null || echo 0)
  if [ "$BEHIND" != "0" ]; then
    say "  落后 origin/main : $BEHIND 个提交（把服务器回滚到旧版本）"
  fi
  if git -C "$REPO_DIR" rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
    if ! git -C "$REPO_DIR" merge-base --is-ancestor "$COMMIT" origin/main 2>/dev/null; then
      fail 1 "commit $SHORT 不在 origin/main 上：服务器只能拉取已推送的提交，请先 git push origin main"
    fi
  fi
else
  say "  目标 commit     : 本地未找到该 ref，交给服务器解析（需已推送到远端）"
fi
say "  服务器          : $SSH_HOST:$DEPLOY_DIR"
say "  服务 / 地址     : $DEPLOY_SERVICE / $BASE_URL"
say "  远端脚本        : $REMOTE_SCRIPT"

if [ "$DRY_RUN" = "1" ]; then
  build_stream deploy
  say ""
  say "== dry-run：不会连接服务器，也不会修改任何文件 =="
  say ""
  say "将对服务器执行的远端脚本（前 60 行，完整版见 --print-script）："
  sed -n '1,60p' "$STREAM" | sed 's/^/  /'
  say ""
  say "远端步骤："
  say "  1. 只读预检：git / repo / data\\users.json / 服务状态 / healthz / 磁盘空间"
  say "  2. 备份 data/（node scripts/backup.js --include-secret --keep 30），失败即中止"
  say "  3. git fetch --depth=1 origin $REF + git reset --hard <commit>（不执行任何删除或清理命令）"
  say "  4. 路径保护：目标提交不得跟踪或删除 data/、.env、backups/"
  say "  5. data/ + .env 的 SHA256 清单比对（更新后、重启后各一次）"
  say "  6. nssm restart $DEPLOY_SERVICE，轮询 $BASE_URL/healthz 至多 ${HEALTH_SECONDS}s"
  say "  7. node scripts/smoke.js（$SMOKE_USER），失败自动回滚到部署前 commit"
  exit 0
fi

# ------------------------------------------------------------------ 带重试的远端执行

# 远端脚本整体重跑：SSH 被重置时重跑整个 preflight / deploy，而不是接着半截状态。
# 结果写入 $LOG；返回 0 表示成功，1 表示失败（退出码在 $CODE）。
REMOTE_CODE=1
run_remote_with_retry() {
  phase=$1
  max=$2
  attempt=1
  delay=$BACKOFF
  REMOTE_CODE=1
  while [ "$attempt" -le "$max" ]; do
    say ""
    say "== 远端 $phase（第 $attempt/$max 次尝试）=="
    if run_remote "$phase" > "$LOG" 2>&1; then
      REMOTE_CODE=0
    else
      REMOTE_CODE=$?
    fi
    if [ "$REMOTE_CODE" -eq 0 ]; then
      if [ "$phase" = "deploy" ] && [ "$(kv_lower ok)" != "true" ]; then
        say "远端脚本退出码为 0 但没有报告成功，按失败处理。"
        REMOTE_CODE=1
      else
        return 0
      fi
    fi
    show_log
    if [ "$attempt" -lt "$max" ] && reset_retryable "$REMOTE_CODE" "$LOG"; then
      say "SSH 连接被重置，或上一次尝试仍占着部署锁（退出码 $REMOTE_CODE）；$delay 秒后整体重跑远端脚本……"
      sleep "$delay" 2>/dev/null || sleep 1
      delay=$((delay * 2))
      attempt=$((attempt + 1))
      continue
    fi
    return 1
  done
  return 1
}

# ------------------------------------------------------------------ 远端预检

say ""
say "== 远端预检（只读，不修改服务器）=="
if ! run_remote_with_retry preflight 4; then
  explain_exit "$REMOTE_CODE"
  fail "$REMOTE_CODE" "远端预检执行失败（退出码 $REMOTE_CODE）"
fi
show_log

if [ "$(kv mode)" != "preflight" ]; then
  show_last_lines 20
  fail 1 "远端脚本没有按预期输出（缺少 mode=preflight）。检查 ssh 目标 shell 是否支持 powershell -Command -，或看上面的原始输出。"
fi

USERS=$(kv_lower users_present)
DATA_PRESENT=$(kv_lower data_present)
SERVICE_STATE=$(kv_lower service)
HEALTHZ=$(kv_lower healthz)
REMOTE_GIT=$(kv git)
REMOTE_HEAD=$(kv head)
REMOTE_HINT=$(kv remote_hint)
LOGS_PRESENT=$(kv_lower logs_present)

FAILURES=""

if [ -z "$REMOTE_GIT" ]; then
  say ""
  say "缺少 git：服务器上还没有 git，部署阶段无法 fetch。"
  say "一次性安装（需要你同意）：ssh $SSH_HOST \"winget install --id Git.Git -e --silent\""
  say "或解压 MinGit 到 C:\\data\\web\\tools\\mingit；脚本不会自动安装。"
  FAILURES="$FAILURES git"
fi

if [ "$DATA_PRESENT" != "true" ] || [ "$USERS" != "true" ]; then
  say ""
  say "拒绝部署：服务器 data/ 不完整（data=$DATA_PRESENT, users.json=$USERS）。"
  say "这通常意味着数据事故。请先从 backups/ 或快照恢复数据，再部署代码；"
  say "本脚本不会也不应该在这种状态下重建 data/。"
  FAILURES="$FAILURES data"
fi

if [ "$SERVICE_STATE" != "running" ] || [ "$HEALTHZ" != "true" ]; then
  if [ "$FORCE_START" = "1" ]; then
    say "警告：服务状态 '$SERVICE_STATE'、healthz=$HEALTHZ，因 --force-start 继续。"
  else
    say ""
    say "拒绝部署：服务当前是 '$SERVICE_STATE'，healthz=$HEALTHZ。"
    say "在服务已经挂掉的情况下覆盖代码会让问题更难定位；确认要修就加 --force-start。"
    FAILURES="$FAILURES service"
  fi
fi

if [ -n "$FAILURES" ]; then
  if [ "$PREFLIGHT_ONLY" = "1" ]; then
    say ""
    say "只读检查结束：服务器没有被修改（未安装 git、未 init/fetch/reset、未备份、未重启）。"
  fi
  fail 2 "预检未通过（$FAILURES），已中止（服务器未被修改）"
fi

if [ "$LOGS_PRESENT" = "false" ]; then
  say "警告：服务器缺少 data/logs（NSSM 的 AppStdout 指向该目录），重启服务可能直接失败。"
  say "      建议先恢复 data/ 或让管理员确认日志目录；确认无误可继续，失败会自动回滚。"
fi

if [ -n "$COMMIT" ] && [ -n "$REMOTE_HINT" ]; then
  case "$REMOTE_HINT" in
    "$COMMIT"*) : ;;
    *)
      say "提示：服务器看到的 $REF = $(printf '%s' "$REMOTE_HINT" | cut -c1-10)，本地是 $(printf '%s' "$COMMIT" | cut -c1-10)；以服务器解析结果为准。"
      ;;
  esac
fi

say "预检通过（head=${REMOTE_HEAD:-<空>}, git=$(kv git), service=$SERVICE_STATE, healthz=$HEALTHZ）。"

if [ "$PREFLIGHT_ONLY" = "1" ]; then
  say ""
  say "只读预检通过：data/ 完整、服务 Running、healthz 200、git 可用。"
  say "本次没有做任何写操作；真正部署请去掉 --preflight（需人工确认后执行）。"
  exit 0
fi

# ------------------------------------------------------------------ 部署（带重试）

if ! run_remote_with_retry deploy 4; then
  CODE=$REMOTE_CODE
  TOTAL=$(( $(date +%s) - T0 ))
  show_last_lines 30
  explain_exit "$CODE"
  ROLLBACK=$(kv rollback)
  if [ -n "$ROLLBACK" ] && [ "$ROLLBACK" != "none" ]; then
    say "自动回滚结果：$ROLLBACK"
  fi
  say "总耗时：${TOTAL}s"
  fail "$CODE" "部署失败（退出码 $CODE）"
fi

TOTAL=$(( $(date +%s) - T0 ))
show_log

# ------------------------------------------------------------------ 结果

AFTER=$(kv after_short)
SUBJECT=$(kv subject)
BEFORE=$(kv before)
BACKUP=$(kv backup)
DATA_OK=$(kv_lower data_unchanged)
SMOKE=$(kv_lower smoke)
SERVICE=$(kv service)
HEALTHZ=$(kv healthz)
REMOTE_MS=$(kv elapsed_ms)

say ""
say "== 部署成功 =="
say "  commit   : ${AFTER:-?} ${SUBJECT}"
if [ -n "$BEFORE" ]; then say "  之前     : $(printf '%s' "$BEFORE" | cut -c1-10)"; fi
say "  服务     : ${SERVICE:-?}；healthz=${HEALTHZ:-?}；smoke=${SMOKE:-?}"
say "  data/    : $([ "$DATA_OK" = "true" ] && echo '哈希与部署前一致（未被触碰）' || echo '部署后有写入（见上方 WARN，通常是线上用户活动）')"
if [ -n "$BACKUP" ]; then say "  备份     : $BACKUP"; fi
if [ -n "$REMOTE_MS" ]; then say "  远端耗时 : $((REMOTE_MS / 1000))s"; fi
say "  总耗时   : ${TOTAL}s"
say ""
say "回滚：./scripts/deploy.sh <旧 commit>（例如 ./scripts/deploy.sh ${BEFORE:-<sha>}）"
exit 0
