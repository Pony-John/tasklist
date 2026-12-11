#!/bin/sh
# 清单 1.0 · 卸载
#   sh uninstall.sh           只删程序和入口，保留 ~/.tasklist（数据、配置、日志）
#   sh uninstall.sh --purge   连数据一起删（会再问一次）

set -eu

SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")
BASE=$(cd "$(dirname "$SELF")" && pwd)
HOME_DIR="${HOME:-/home/$(id -un)}"
STORE_DIR="$HOME_DIR/.tasklist"

"$BASE/bin/tasklist" stop >/dev/null 2>&1 || true

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user disable --now tasklist.service >/dev/null 2>&1 || true
  rm -f "$HOME_DIR/.config/systemd/user/tasklist.service"
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi

rm -f "$HOME_DIR/.config/autostart/tasklist.desktop"
rm -f "$HOME_DIR/桌面/任务清单.desktop" "$HOME_DIR/Desktop/任务清单.desktop"
rm -f "$HOME_DIR/.local/bin/tasklist"

echo "程序入口已移除。数据仍在：$STORE_DIR"

case "${1:-}" in
  --purge)
    printf '连同数据一起删除吗？不可恢复 [y/N] '
    read -r a || a=""
    case "$a" in
      y|Y|yes|YES)
        rm -rf "$STORE_DIR"
        echo "已删除 $STORE_DIR"
        ;;
      *) echo "已保留数据。" ;;
    esac
    ;;
esac

echo "如需彻底删除程序目录，手动执行：rm -rf $BASE"
