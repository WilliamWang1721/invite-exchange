#!/usr/bin/env bash
# 用法：./set-env.sh LINUXDO_CLIENT_SECRET    会提示你输入（不回显），写进 .env，然后重启网站
set -euo pipefail
cd "$(dirname "$0")"
NAME=${1:?用法：./set-env.sh 名字}
[[ "$NAME" =~ ^[A-Z_][A-Z0-9_]*$ ]] || { echo "名字只能是大写字母、数字、下划线"; exit 1; }
read -r -s -p "输入 $NAME 的值（不会显示）： " VALUE; echo
[ -n "$VALUE" ] || { echo "没输入，什么都没改"; exit 1; }
touch .env && chmod 600 .env
grep -v "^$NAME=" .env > .env.tmp || true
printf '%s=%s\n' "$NAME" "$VALUE" >> .env.tmp
mv .env.tmp .env && chmod 600 .env
echo "已保存 $NAME"
if systemctl is-active --quiet invite-exchange; then sudo systemctl restart invite-exchange && echo "网站已重启"; fi
