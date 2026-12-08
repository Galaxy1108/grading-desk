#!/bin/sh
# 测试用假 ssh：只用于 tests/deploy-script.test.js，绝不会连接真实服务器。
#
# 环境变量：
#   FAKE_SSH_STATE    必填，调用记录与脚本拷贝的目录
#   FAKE_OUTCOMES     必填，每行一个场景，按调用顺序取第 N 行（越界时用最后一行）
#
# 场景关键字：
#   reset                    模拟连接被重置（stderr + 退出码 255）
#   preflight-ok             预检成功（服务 Running、healthz 正常、data 完整）
#   preflight-no-data        data/ 缺失
#   preflight-no-users       data/users.json 缺失
#   preflight-no-git         服务器没有 git
#   preflight-stopped        服务 Stopped、healthz 不通
#   deploy-ok                部署成功
#   deploy-fail:<code>       部署失败并带回滚结果
#   deploy-no-ok             退出码 0 但没有 ok=true（异常）
set -u

state=${FAKE_SSH_STATE:?FAKE_SSH_STATE 必须设置}
mkdir -p "$state" || exit 1

count=$(cat "$state/count" 2>/dev/null || echo 0)
count=$((count + 1))
echo "$count" > "$state/count"

stream="$state/stream.$count.ps1"
cat > "$stream"
mode=$(awk -F"'" '/^[$]env:GD_MODE/ { print $2; exit }' "$stream")
[ -n "$mode" ] || mode=unknown
printf '%s\n' "$mode" >> "$state/modes"

outcome=$(sed -n "${count}p" "$state/outcomes")
if [ -z "$outcome" ]; then
  outcome=$(tail -n 1 "$state/outcomes")
fi

case "$outcome" in
  reset)
    echo "Connection reset by peer" >&2
    echo "ssh: connect to host server port 22: Connection reset by peer" >&2
    exit 255
    ;;
esac

# Windows PowerShell 的 [Console]::Out.WriteLine 输出 CRLF，这里如实模拟。
kv() { printf '@@KV %s=%s\r\n' "$1" "$2"; }

case "$mode" in
  preflight)
    echo "[deploy] fake preflight"
    kv mode preflight
    case "$outcome" in
      preflight-no-data)
        kv service Running; kv users_present false; kv data_present false
        kv data_files 1; kv healthz true; kv ok false; kv git /usr/bin/git
        kv head ""; kv remote_hint ""
        ;;
      preflight-no-users)
        kv service Running; kv users_present false; kv data_present true
        kv data_files 3; kv healthz true; kv ok false; kv git /usr/bin/git
        kv head abcdef1; kv remote_hint ""
        ;;
      preflight-no-git)
        kv service Running; kv users_present true; kv data_present true
        kv data_files 6; kv healthz true; kv ok false; kv git ""
        kv head abcdef1; kv remote_hint ""
        ;;
      preflight-stopped)
        kv service Stopped; kv users_present true; kv data_present true
        kv data_files 6; kv healthz false; kv ok false; kv git /usr/bin/git
        kv head abcdef1; kv remote_hint ""
        ;;
      *)
        kv service Running; kv users_present true; kv data_present true
        kv data_files 6; kv healthz true; kv ok true; kv git /usr/bin/git
        kv head abcdef1; kv remote_hint ""
        ;;
    esac
    exit 0
    ;;
  deploy)
    kv mode deploy
    case "$outcome" in
      deploy-ok)
        echo "[deploy] fake deploy ok"
        kv before abcdef1; kv after 1234567; kv after_short 1234567
        kv subject "fake subject"; kv backup "C:\\data\\web\\essay-marking\\backups\\x.tar.gz"
        kv data_files 6; kv data_unchanged true; kv service Running
        kv healthz true; kv smoke true; kv smoke_code 0; kv rollback none
        kv ok true; kv elapsed_ms 4200
        exit 0
        ;;
      deploy-no-ok)
        echo "[deploy] finished without ok"
        kv ok false
        exit 0
        ;;
      deploy-fail:*)
        code=${outcome#deploy-fail:}
        i=1
        while [ "$i" -le 35 ]; do echo "[deploy] failure detail line $i"; i=$((i + 1)); done
        echo "[deploy] FAILED [smoke]: fake failure"
        kv before abcdef1; kv after 1234567; kv data_unchanged true
        kv rollback ok; kv error "smoke: fake failure"; kv ok false
        exit "$code"
        ;;
      *)
        echo "[deploy] fake deploy ok"
        kv ok true; kv after_short 1234567; kv after 1234567
        kv data_unchanged true; kv smoke true; kv healthz true; kv service Running
        kv before abcdef1; kv elapsed_ms 1000; kv rollback none
        exit 0
        ;;
    esac
    ;;
  *)
    echo "unexpected mode: $mode" >&2
    exit 97
    ;;
esac
