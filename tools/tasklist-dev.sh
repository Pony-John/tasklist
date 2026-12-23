#!/bin/sh
# 开发版启动器：直接运行本仓库源码
#   tools/tasklist-dev.sh [start|stop|restart|status|logs|open|doctor]
#   不带参数 = status
#
# 所有路径都相对脚本自身解析，仓库整个搬走也能用；
# 数据/配置/日志始终在 ~/.tasklist（不在仓库里）。
# Node 运行时默认 ~/env/node（麒麟自带 node 太老），可用 TASKLIST_NODE 覆盖。

set -u

SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")
REPO=$(cd "$(dirname "$SELF")/.." && pwd)
NODE="${TASKLIST_NODE:-$HOME/env/node/bin/node}"
if [ ! -x "$NODE" ] && [ -x "$REPO/.runtime/node/bin/node" ]; then NODE="$REPO/.runtime/node/bin/node"; fi
if [ ! -x "$NODE" ] && command -v node >/dev/null 2>&1; then NODE=$(command -v node); fi
APP="$REPO/server/index.mjs"
HOME_DIR="${HOME:-/home/$(id -un)}"
STORE_DIR="$HOME_DIR/.tasklist"
CONF="$STORE_DIR/config.local.json"
LOG_DIR="$STORE_DIR/logs"
PID_FILE="$STORE_DIR/tasklist.pid"
LAUNCH_LOG="$LOG_DIR/launcher.log"

if [ ! -x "$NODE" ]; then echo "缺少运行时：$NODE（期望 ~/env/node，或设 TASKLIST_NODE）" >&2; exit 1; fi
if [ ! -f "$APP" ]; then echo "缺少源码：$APP" >&2; exit 1; fi
mkdir -p "$LOG_DIR" "$STORE_DIR/data" 2>/dev/null || true

PORT=$("$NODE" -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String((c.server&&c.server.port)||8787))}catch(e){process.stdout.write("8787")}' "$CONF" 2>/dev/null || echo 8787)
URL="http://127.0.0.1:$PORT/"

health() {
  "$NODE" -e 'const http=require("http");const r=http.get({host:"127.0.0.1",port:Number(process.argv[1]),path:"/api/health",timeout:1500},s=>{s.resume();process.exit(s.statusCode===200?0:1)});r.on("timeout",()=>{r.destroy();process.exit(1)});r.on("error",()=>process.exit(1))' "$PORT" >/dev/null 2>&1
}

cmd_of() { tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null; }

serving_pid() {
  for d in /proc/[0-9]*; do
    p=${d#/proc/}
    [ "$p" = "$$" ] && continue
    [ "$(cat "/proc/$p/comm" 2>/dev/null)" = "node" ] || continue
    case "$(cmd_of "$p")" in *server/index.mjs*) echo "$p"; return 0;; esac
  done
  return 1
}

own_pid() {
  for d in /proc/[0-9]*; do
    p=${d#/proc/}
    case "$(cmd_of "$p")" in *"$APP"*) echo "$p"; return 0;; esac
  done
  return 1
}

wait_up() {
  i=0
  while [ "$i" -lt 60 ]; do health && return 0; sleep 0.25; i=$((i+1)); done
  return 1
}

start_quiet() {
  if health; then
    p=$(serving_pid)
    if [ -n "$p" ]; then
      case "$(cmd_of "$p")" in
        *"$APP"*) return 0;;
      esac
      echo "端口 $PORT 上是另一份副本（pid $p），先停掉它"
      kill "$p" 2>/dev/null || true
      i=0; while [ "$i" -lt 20 ] && health; do sleep 0.25; i=$((i+1)); done
    fi
  fi
  nohup "$NODE" "$APP" --config "$CONF" >>"$LAUNCH_LOG" 2>&1 &
  echo $! > "$PID_FILE"
  wait_up
}

cmd_start() { if start_quiet; then echo "已启动（源码 $REPO）：$URL"; else echo "启动失败，最近日志：" >&2; tail -n 20 "$LAUNCH_LOG" >&2; return 1; fi; }

cmd_stop() {
  p=$(cat "$PID_FILE" 2>/dev/null)
  if [ -z "$p" ]; then p=$(own_pid); fi
  if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
    kill "$p" 2>/dev/null
    i=0; while [ "$i" -lt 40 ] && kill -0 "$p" 2>/dev/null; do sleep 0.25; i=$((i+1)); done
    echo "已停止（pid $p）"
  else
    echo "未运行"
  fi
  rm -f "$PID_FILE" 2>/dev/null || true
}

cmd_status() {
  if health; then
    echo "运行中：$URL"
    p=$(serving_pid); [ -n "$p" ] && echo "  进程 $p  $(cmd_of "$p")"
    "$NODE" -e '
      const http=require("http");
      http.get({host:"127.0.0.1",port:Number(process.argv[1]),path:"/api/health"},res=>{
        let b="";res.on("data",d=>b+=d);res.on("end",()=>{
          try{const d=(JSON.parse(b)).data||{};console.log("  分组 "+d.groups+" / 任务 "+d.tasks+" / 未删除 "+d.alive+" / web "+d.web)}catch(e){}
        });
      }).on("error",()=>{});
    ' "$PORT" 2>/dev/null
    sleep 0.2
  else
    echo "未运行"
  fi
}

cmd_logs() {
  [ -f "$LAUNCH_LOG" ] && tail -n 30 "$LAUNCH_LOG"
  latest=$(ls -1t "$LOG_DIR"/server-*.log 2>/dev/null | head -n 1)
  [ -n "$latest" ] && { echo "--- $latest ---"; tail -n 40 "$latest"; }
}

cmd_open() {
  if ! start_quiet; then echo "启动失败，看看：$0 logs" >&2; return 1; fi
  echo "打开 $URL"
  if command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 & else echo "请手动打开：$URL"; fi
}

cmd_doctor() {
  echo "== 源码仓库 =="
  echo "目录 $REPO"
  git -C "$REPO" log --oneline -1 2>/dev/null || echo "（不是 git 仓库？）"
  echo "== 运行时 =="; echo "$NODE"; "$NODE" -v
  echo "== 服务 =="; cmd_status
  echo "== 数据 =="; ls -l "$STORE_DIR/data/tasks.json" 2>/dev/null || echo "没有数据文件"
}

case "${1:-status}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_stop; cmd_start ;;
  status) cmd_status ;;
  logs) cmd_logs ;;
  open) cmd_open ;;
  doctor) cmd_doctor ;;
  *) echo "用法：$0 [start|stop|restart|status|logs|open|doctor]" ;;
esac
