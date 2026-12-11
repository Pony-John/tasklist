#!/bin/sh
# 清单 1.0 · 安装（不需要 root，所有东西都放在你自己家目录里）
#
#   sh install.sh             安装 + 开机自启（图形界面登录时静默启动服务）
#   sh install.sh --no-autostart   只安装，不开机自启
#   sh install.sh --systemd   用 systemd --user 托管（更稳，崩溃会自动重启）
#
# 做的事：
#   1. 检查运行时能不能跑（架构 / glibc）
#   2. 建 ~/.tasklist（配置、数据、日志都在这；安装目录只放程序）
#   3. 可选：写入坚果云备份账号（只存在本机，权限 600，不进安装包）
#   4. 装桌面图标、autostart、以及 ~/.local/bin/tasklist 命令

set -eu

SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")
BASE=$(cd "$(dirname "$SELF")" && pwd)
HOME_DIR="${HOME:-/home/$(id -un)}"
STORE_DIR="$HOME_DIR/.tasklist"
NODE="$BASE/runtime/node/bin/node"

say() { printf '%s\n' "$*"; }
warn() { printf '! %s\n' "$*" >&2; }

AUTOSTART=1
USE_SYSTEMD=0
for arg in "$@"; do
  case "$arg" in
    --no-autostart) AUTOSTART=0 ;;
    --systemd) USE_SYSTEMD=1 ;;
    *) warn "忽略未知参数：$arg" ;;
  esac
done

# ---------------------------------------------------------------- 1. 运行时

if [ ! -f "$NODE" ]; then
  warn "安装包不完整：找不到 $NODE"
  exit 1
fi
chmod +x "$NODE" "$BASE/bin/tasklist" 2>/dev/null || true

ARCH=$(uname -m)
if [ "$ARCH" != "aarch64" ] && [ "$ARCH" != "arm64" ]; then
  warn "这个安装包是给 ARM64（aarch64）的，当前机器是 $ARCH，运行时可能无法执行。"
fi

if ! "$NODE" -v >/dev/null 2>&1; then
  warn "运行时无法执行。本包内置 Node 16（要求 glibc ≥ 2.17）。"
  warn "先看看当前系统版本：ldd --version | head -n 1"
  warn "如果仍失败，把上面这条命令的输出发给我。"
  exit 1
fi

# ---------------------------------------------------------------- 2. 目录

mkdir -p "$STORE_DIR/data" "$STORE_DIR/logs"
chmod 700 "$STORE_DIR" 2>/dev/null || true

CONF="$STORE_DIR/config.local.json"
if [ ! -f "$CONF" ]; then
  say ""
  say "云端备份（坚果云 WebDAV）是可选的，只在这台电脑上保存账号，不会进安装包。"
  printf '现在配置吗？[y/N] '
  read -r answer || answer=""
  case "$answer" in
    y|Y|yes|YES)
      printf '坚果云账号（邮箱）：'
      read -r DAV_USER || DAV_USER=""
      printf '坚果云应用密码：'
      if stty -echo 2>/dev/null; then
        read -r DAV_PASS || DAV_PASS=""
        stty echo 2>/dev/null || true
        printf '\n'
      else
        read -r DAV_PASS || DAV_PASS=""
      fi
      ;;
    *) DAV_USER=""; DAV_PASS="" ;;
  esac

  DAV_USER="$DAV_USER" DAV_PASS="$DAV_PASS" STORE_DIR="$STORE_DIR" "$NODE" -e '
    const fs = require("fs");
    const p = require("path");
    const dir = process.env.STORE_DIR;
    const user = process.env.DAV_USER || "";
    const pass = process.env.DAV_PASS || "";
    const conf = {
      server: {
        host: "127.0.0.1",
        port: 8787,
        dataFile: p.join(dir, "data", "tasks.json"),
        archiveFile: p.join(dir, "data", "archive.json"),
        syncStateFile: p.join(dir, "data", "sync-state.json"),
        lockFile: p.join(dir, "server.lock"),
        singleInstance: true
      },
      log: { dir: p.join(dir, "logs"), level: "info", keepDays: 14, console: true },
      sync: {
        enabled: Boolean(user && pass),
        url: "https://dav.jianguoyun.com/dav",
        username: user,
        password: pass,
        remoteRoot: "task-backup",
        hourlyFrom: 6,
        hourlyTo: 23,
        keepDays: 7,
        modKeep: 100,
        debounceMs: 2000,
        timeoutMs: 20000,
        pushOnExit: true
      }
    };
    fs.writeFileSync(process.argv[1], JSON.stringify(conf, null, 2) + "\n", { mode: 0o600 });
  ' "$CONF"
  chmod 600 "$CONF" 2>/dev/null || true
  say "配置已写入：$CONF"
else
  say "沿用已有配置：$CONF"
fi

# ---------------------------------------------------------------- 3. 图标与入口

mkdir -p "$HOME_DIR/.local/bin"
ln -sf "$BASE/bin/tasklist" "$HOME_DIR/.local/bin/tasklist" 2>/dev/null || true

# 让新开的终端直接认得 tasklist 命令（~/.local/bin 不一定在 PATH 里）
# 只加一个带标记的小块，重复安装不会堆积；不覆盖用户已有配置。
ensure_path_block() {
  file="$1"
  [ -f "$file" ] || : >"$file"
  if grep -q 'tasklist: local bin in PATH' "$file" 2>/dev/null; then return 0; fi
  cat >>"$file" <<'EOF'

# tasklist: local bin in PATH
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) export PATH="$HOME/.local/bin:$PATH" ;;
esac
EOF
}
ensure_path_block "$HOME_DIR/.bashrc"
ensure_path_block "$HOME_DIR/.profile"

OPEN_CMD="$BASE/bin/tasklist open"

DESKTOP_DIR=""
for d in "$HOME_DIR/桌面" "$HOME_DIR/Desktop"; do
  if [ -d "$d" ]; then DESKTOP_DIR="$d"; break; fi
done
if [ -n "$DESKTOP_DIR" ]; then
  ICON_LINE="Icon=applications-office"
  if [ -f "$BASE/assets/icon.png" ]; then ICON_LINE="Icon=$BASE/assets/icon.png"; fi
  cat >"$DESKTOP_DIR/任务清单.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=任务清单
Name[zh_CN]=任务清单
Comment=本地待办清单（双击打开）
Exec=$OPEN_CMD
$ICON_LINE
Terminal=false
Categories=Utility;Office;
StartupNotify=false
EOF
  chmod +x "$DESKTOP_DIR/任务清单.desktop" 2>/dev/null || true
  gio set "$DESKTOP_DIR/任务清单.desktop" metadata::trusted true >/dev/null 2>&1 || true
  say "桌面图标：$DESKTOP_DIR/任务清单.desktop"
fi

AUTOSTART_FILE="$HOME_DIR/.config/autostart/tasklist.desktop"
if [ "$AUTOSTART" = "1" ] && [ "$USE_SYSTEMD" = "0" ]; then
  mkdir -p "$HOME_DIR/.config/autostart"
  cat >"$AUTOSTART_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=任务清单（后台服务）
Exec=$BASE/bin/tasklist start
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
EOF
  say "开机自启：$AUTOSTART_FILE"
fi

if [ "$USE_SYSTEMD" = "1" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    UNIT_DIR="$HOME_DIR/.config/systemd/user"
    mkdir -p "$UNIT_DIR"
    cat >"$UNIT_DIR/tasklist.service" <<EOF
[Unit]
Description=任务清单本地服务
After=default.target

[Service]
Type=simple
WorkingDirectory=$BASE/app
ExecStart=$NODE $BASE/app/server/index.mjs --config $CONF
Restart=on-failure
RestartSec=5
Environment=HOME=$HOME_DIR

[Install]
WantedBy=default.target
EOF
    if systemctl --user daemon-reload >/dev/null 2>&1 && systemctl --user enable --now tasklist.service >/dev/null 2>&1; then
      say "systemd 已接管：systemctl --user status tasklist"
    else
      warn "systemd --user 不可用，退回普通自启方式。"
      rm -f "$UNIT_DIR/tasklist.service"
      mkdir -p "$HOME_DIR/.config/autostart"
      cat >"$AUTOSTART_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=任务清单（后台服务）
Exec=$BASE/bin/tasklist start
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
EOF
    fi
  else
    warn "没有 systemctl，改用普通自启方式。"
  fi
fi

# ---------------------------------------------------------------- 4. 自检

say ""
say "== 自检 =="
"$BASE/bin/tasklist" doctor || true

say ""
say "安装完成。"
say "  打开清单：双击桌面「任务清单」，或在终端执行：$HOME_DIR/.local/bin/tasklist"
say "  仅启动：  tasklist start      （不弹浏览器，适合开机自启）"
say "  停止：    tasklist stop"
say "  体检：    tasklist doctor"
say ""
say "数据与配置都在：$STORE_DIR（卸载程序不会删它）"
