#!/usr/bin/env bash
# 在服务器上运行：把打好的包装到部署目录（默认 ~/invite-exchange），装 systemd 服务并启动。
#   bash install.sh 包.tar.gz [导出.sql]
# 第一次安装时给出 wrangler d1 export 导出的 .sql，会导入到新数据库；之后再装只换代码，数据库不动。
set -euo pipefail
PKG=${1:?用法：bash install.sh 包.tar.gz [导出.sql]}
DUMP=${2:-}
DIR=${DEPLOY_DIR:-$HOME/invite-exchange}
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
NODE_MINOR=$(node -p 'process.versions.node.split(".")[1]')
if (( NODE_MAJOR < 22 || (NODE_MAJOR == 22 && NODE_MINOR < 13) )); then echo "需要 Node 22.13 以上，现在是 $(node -v)"; exit 1; fi

if [ ! -r /sys/fs/cgroup/cgroup.controllers ] || ! grep -qw memory /sys/fs/cgroup/cgroup.controllers || ! grep -qw cpu /sys/fs/cgroup/cgroup.controllers || ! grep -qw pids /sys/fs/cgroup/cgroup.controllers; then
  echo "需要 systemd + cgroup v2 的 cpu、memory、pids 控制器，确保服务资源上限生效"
  exit 1
fi

mkdir -p "$DIR/releases" "$DIR/data" "$DIR/backups"
REL="$DIR/releases/$(date -u +%Y%m%d-%H%M%S)"
mkdir -p "$REL"
tar -xzf "$PKG" -C "$REL"
cp "$REL/deploy/set-env.sh" "$DIR/set-env.sh" && chmod +x "$DIR/set-env.sh"
if [ ! -f "$DIR/.env" ]; then cp "$REL/deploy/env.example" "$DIR/.env"; chmod 600 "$DIR/.env"; echo "已生成 $DIR/.env（密钥还没设）"; fi

DB="$DIR/data/invite-exchange.sqlite"
if [ -n "$DUMP" ]; then
  if [ -f "$DB" ]; then echo "数据库已存在，不导入（要重新导入先手动移走 $DB）"; exit 1; fi
  DB_FILE="$DB" MIGRATIONS_DIR="$REL/migrations" node --disable-warning=ExperimentalWarning "$REL/server.mjs" import "$DUMP"
elif [ -f "$DB" ]; then
  # 换代码前备份数据库（用 SQLite 自带的在线备份，网站开着也安全）
  node --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync, backup } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    backup(db, process.argv[2]).then(() => console.log("已备份到 " + process.argv[2]));
  ' "$DB" "$DIR/backups/before-$(basename "$REL").sqlite"
fi

ln -sfn "$REL" "$DIR/current"
sed -e "s#__DIR__#$DIR#g" -e "s#__USER__#$(id -un)#g" "$REL/deploy/invite-exchange.service" | sudo tee /etc/systemd/system/invite-exchange.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable invite-exchange >/dev/null 2>&1
sudo systemctl restart invite-exchange
sleep 2
systemctl --no-pager --lines=5 status invite-exchange || true
curl -fsS -o /dev/null -w "本机 /api/products: %{http_code}\n" http://127.0.0.1:${PORT:-8787}/api/products || echo "本机访问失败，看日志：journalctl -u invite-exchange -n 50"
# 只留最近 5 个版本
ls -1dt "$DIR"/releases/* | tail -n +6 | xargs -r rm -rf
