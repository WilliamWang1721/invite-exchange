#!/usr/bin/env bash
# 打包 Linux 服务器部署用的文件：前端（dist/client）、服务端（server.mjs）、迁移、部署脚本
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
npm run build:server
OUT=${1:-dist/invite-exchange-server.tar.gz}
STAGE=$(mktemp -d)
cp dist/server/server.mjs "$STAGE/"
cp -r dist/client "$STAGE/client"
cp -r migrations "$STAGE/migrations"
cp -r deploy "$STAGE/deploy"
tar -czf "$OUT" -C "$STAGE" .
rm -rf "$STAGE"
echo "已打包 ${OUT}（$(du -h "$OUT" | cut -f1)）"
