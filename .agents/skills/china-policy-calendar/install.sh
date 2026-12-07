#!/bin/sh
# 把本 skill 挂到用户作用域，让 `skill` 工具能按名字调用。
# 仓库内这份是唯一源文件（符号链接），改一处即生效。
set -e
REPO_SKILL="$(cd "$(dirname "$0")" && pwd)"
DEST="${HOME}/.agents/skills/china-policy-calendar"

mkdir -p "${HOME}/.agents/skills"
if [ -L "$DEST" ]; then
  rm -f "$DEST"
elif [ -d "$DEST" ]; then
  echo "$DEST 已存在且不是符号链接，先自行备份/删除再运行" >&2
  exit 1
fi
ln -s "$REPO_SKILL" "$DEST"
echo "已安装：$DEST -> $REPO_SKILL"
