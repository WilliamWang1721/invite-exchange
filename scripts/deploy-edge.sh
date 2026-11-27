#!/usr/bin/env bash
# 部署 Workers 前门。要先有 dist/client（npm run build 或 scripts/package-server.sh 已经生成过就不用再构建）。
#   bash scripts/deploy-edge.sh
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f dist/client/index.html ]; then
  echo "没找到 dist/client/index.html，先跑 npm run build"
  exit 1
fi
# 明确用 -c 指定前门的配置，不用 vite 生成的那份
npx wrangler deploy -c wrangler.edge.jsonc
echo "检查："
curl -fsS -o /dev/null -w "  首页 %{http_code}\n" https://exchange.fshark.cloud/ || true
curl -fsS -o /dev/null -D - https://exchange.fshark.cloud/api/products 2>/dev/null | grep -i '^x-edge-cache' || echo "  /api/products 没有 x-edge-cache 头：前门可能还没生效"
