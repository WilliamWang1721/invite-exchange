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

# wrangler deploy 会把路由删掉重建，「额度用完时绕过 Worker（Fail open）」会被重置成关闭，这里自动改回来。
ZONE_NAME=fshark.cloud
PATTERN="exchange.fshark.cloud/*"
SCRIPT=invite-exchange-edge
TOKEN=${CLOUDFLARE_API_TOKEN:-}
if [ -z "$TOKEN" ]; then
  for f in "$HOME/Library/Preferences/.wrangler/config/default.toml" "$HOME/.config/.wrangler/config/default.toml" "$HOME/.wrangler/config/default.toml"; do
    if [ -f "$f" ]; then
      TOKEN=$(sed -nE 's/^oauth_token *= *"(.*)"/\1/p' "$f" | head -1)
      [ -n "$TOKEN" ] && break
    fi
  done
fi
fail_open_warn() {
  echo "⚠️  没能自动打开 Fail open：$1"
  echo "    请在 Cloudflare 面板 Workers Routes 里把 $PATTERN 的 Request limit failure mode 设成 Fail open。"
}
if [ -z "$TOKEN" ]; then
  fail_open_warn "找不到 Cloudflare 登录令牌"
else
  API=https://api.cloudflare.com/client/v4
  ZONE_ID=$(curl -fsS -H "Authorization: Bearer $TOKEN" "$API/zones?name=$ZONE_NAME" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).result[0].id)}catch{}})' || true)
  ROUTE_ID=""
  if [ -n "$ZONE_ID" ]; then
    ROUTE_ID=$(curl -fsS -H "Authorization: Bearer $TOKEN" "$API/zones/$ZONE_ID/workers/routes" |
      PATTERN="$PATTERN" node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const r=JSON.parse(s).result.find(x=>x.pattern===process.env.PATTERN);if(r)console.log(r.id)}catch{}})' || true)
  fi
  if [ -z "$ROUTE_ID" ]; then
    fail_open_warn "找不到区域或路由"
  else
    OK=$(curl -fsS -X PUT -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
      --data "{\"pattern\":\"$PATTERN\",\"script\":\"$SCRIPT\",\"request_limit_fail_open\":true}" \
      "$API/zones/$ZONE_ID/workers/routes/$ROUTE_ID" |
      node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(j.success&&j.result.request_limit_fail_open?"yes":"no")}catch{console.log("no")}})' || echo no)
    if [ "$OK" = yes ]; then echo "  Fail open：已打开"; else fail_open_warn "接口没有成功"; fi
  fi
fi

echo "检查："
curl -fsS -o /dev/null -w "  首页 %{http_code}\n" https://exchange.fshark.cloud/ || true
curl -fsS -o /dev/null -D - https://exchange.fshark.cloud/api/products 2>/dev/null | grep -i '^x-edge-cache' || echo "  /api/products 没有 x-edge-cache 头：前门可能还没生效"
