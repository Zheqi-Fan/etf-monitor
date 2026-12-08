#!/bin/bash
# 把项目从 ~/Documents（macOS TCC 保护目录）迁到 ~/etf-monitor，
# 让 launchd 定时任务不再被 "Operation not permitted" 挡住。
#
# 用法：
#   bash deploy/migrate-to-home.sh            # 执行迁移
#   bash deploy/migrate-to-home.sh --dry-run  # 只看会做什么
#
# 运行前请先关掉正在用这个目录的编辑器/终端窗口（脚本会 mv 整个目录）。
set -euo pipefail

OLD_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NEW_DIR="$HOME/etf-monitor"
PLIST_LABEL="com.stateflow.etfmonitor"
PLIST_INSTALLED="$HOME/Library/LaunchAgents/$PLIST_LABEL.plist"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

say() { printf '%s\n' "$*"; }
die() { printf '✗ %s\n' "$*" >&2; exit 1; }

say "源目录 : $OLD_DIR"
say "目标   : $NEW_DIR"

# ---------- 前置检查 ----------
case "$OLD_DIR" in
  "$NEW_DIR") die "已经在 $NEW_DIR，无需迁移" ;;
esac
[ -f "$OLD_DIR/scripts/run_update.py" ] || die "源目录不像本项目（缺 scripts/run_update.py）"
if [ -e "$NEW_DIR" ]; then
  die "$NEW_DIR 已存在。若确认要覆盖，请先自行移走/删除它"
fi
[ -f "$PLIST_INSTALLED" ] || die "找不到已安装的 plist: $PLIST_INSTALLED"

# 未提交改动先提示（迁移不会丢，但值得知道）
if command -v git >/dev/null && [ -d "$OLD_DIR/.git" ]; then
  if [ -n "$(git -C "$OLD_DIR" status --porcelain 2>/dev/null)" ]; then
    say "⚠ 工作区有未提交改动，迁移后仍在（只是换了路径）"
  fi
fi

if [ "$DRY" = 1 ]; then
  say ""
  say "【dry-run】将会执行："
  say "  1. mv \"$OLD_DIR\" \"$NEW_DIR\""
  say "  2. ln -s \"$NEW_DIR\" \"$OLD_DIR\"   （保留旧路径软链，编辑器/会话不至于断掉）"
  say "  3. 改写 $PLIST_INSTALLED 里的三处路径"
  say "  4. launchctl bootout + bootstrap 重载"
  say "  5. kickstart 触发一次并检查退出码"
  exit 0
fi

# ---------- 1. 停掉 job，避免迁移中触发 ----------
say ""
say "→ 卸载定时任务"
launchctl bootout "gui/$(id -u)/$PLIST_LABEL" 2>/dev/null || true

# ---------- 2. 迁移 + 建软链 ----------
say "→ 迁移目录"
mv "$OLD_DIR" "$NEW_DIR"
ln -s "$NEW_DIR" "$OLD_DIR"
say "  已建立软链：$OLD_DIR -> $NEW_DIR"

# ---------- 3. 改写 plist ----------
say "→ 改写 plist 路径"
python3 - "$PLIST_INSTALLED" "$OLD_DIR" "$NEW_DIR" <<'PY'
import sys
path, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
s = open(path, encoding='utf-8').read()
n = s.count(old)
s = s.replace(old, new)
open(path, 'w', encoding='utf-8').write(s)
print(f"  替换 {n} 处旧路径")
PY

# 仓库里的模板也同步，避免下次重装又指回 Documents
TEMPLATE="$NEW_DIR/deploy/$PLIST_LABEL.plist"
if [ -f "$TEMPLATE" ]; then
  python3 - "$TEMPLATE" "$OLD_DIR" "$NEW_DIR" <<'PY'
import sys
path, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
s = open(path, encoding='utf-8').read()
open(path, 'w', encoding='utf-8').write(s.replace(old, new))
PY
  say "  仓库模板已同步"
fi

# ---------- 4. 重载 ----------
say "→ 重新加载定时任务"
launchctl bootstrap "gui/$(id -u)" "$PLIST_INSTALLED"

# ---------- 5. 触发一次验证 ----------
say "→ 触发一次验证（会跑完整更新，约 10~20 分钟；这里只看能否启动）"
launchctl kickstart -p "gui/$(id -u)/$PLIST_LABEL" >/dev/null 2>&1 || true
sleep 20

say ""
say "==== 结果 ===="
launchctl print "gui/$(id -u)/$PLIST_LABEL" 2>/dev/null \
  | grep -E "state =|runs =|last exit code" | sed 's/^/  /'
say ""
say "判读："
say "  last exit code = 0    → 成功，定时任务已恢复"
say "  last exit code = 126  → 仍被拒。这条命令能跑通说明是 TCC 没生效，"
say "                          需要到「系统设置 → 隐私与安全性 → 完全磁盘访问权限」"
say "                          把 /bin/bash 加进去（⌘⇧G 可直接输入路径）"
say ""
say "日志：$NEW_DIR/logs/update.log"
say "如需撤销：mv \"$NEW_DIR\" \"$OLD_DIR\"（先删软链），再把 plist 路径改回"
