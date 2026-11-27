#!/usr/bin/env bash
# 用 Node + SQLite 版本（Linux 服务器部署用的那个）跑同一套接口测试
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=${PORT:-8798}
export NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,$NO_PROXY}"
export no_proxy="$NO_PROXY"
DATA=.node-test
rm -rf "$DATA"
mkdir -p "$DATA"

npm run build:server >/dev/null

DB_FILE="$DATA/test.sqlite" MIGRATIONS_DIR=migrations CLIENT_DIR="$DATA/no-client" PORT="$PORT" \
  MIN_TRUST_LEVEL=1 MAX_CLAIMS_PER_DAY=5 MAX_SHARES_PER_DAY=30 DEV_LOGIN=1 ADMIN_USERNAMES=admin \
  LINUXDO_CLIENT_ID=test-client LINUXDO_CLIENT_SECRET=test-secret LINUXDO_BASE=http://127.0.0.1:8800 \
  LDC_CLIENT_ID=ldc-test LDC_CLIENT_SECRET=ldc-secret LDC_BASE=http://127.0.0.1:8800 TEST_LOGIN_SECRET=test-pass \
  MAPP_APP_ID=019a2a58-0000-7000-8000-00000000abcd MAPP_FORUM_BASE=http://127.0.0.1:8802 MAPP_AUDIENCE=https://exchange.test \
  node --disable-warning=ExperimentalWarning dist/server/server.mjs >"$DATA/server.log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT

for _ in $(seq 1 30); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/api/me"; then break; fi
  if ! kill -0 "$PID" 2>/dev/null; then cat "$DATA/server.log"; exit 1; fi
  sleep 0.5
done

# 主测试先跑，其他功能的测试（test/*.api.test.mjs）接着在同一个服务器上跑
for f in test/api.test.mjs test/*.api.test.mjs; do
  [ -e "$f" ] || continue
  echo "== $f"
  BASE="http://127.0.0.1:$PORT" DB_FILE="$DATA/test.sqlite" node --experimental-strip-types --disable-warning=ExperimentalWarning "$f"
done
