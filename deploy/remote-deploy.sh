#!/usr/bin/env bash
# 给 GitHub Actions 的「打 Tag 自动部署」用，在服务器上运行（目录结构和 install.sh 一样）：
#   bash remote-deploy.sh deploy 包.tar.gz 标签      装新版本：备份数据库 → 跑迁移 → 切换 → 重启 → 检查，检查不过自动回到上一版
#   bash remote-deploy.sh rollback 版本目录名        切回 releases/ 下指定的版本（前门部署失败时 Actions 会调用）
# 只换代码不动数据：回滚只切代码，不还原数据库（还原会丢掉部署后新写入的数据），备份留在 backups/ 里，需要时手动恢复。
# 第一次安装（还没有 .env 和数据库）请照旧用 install.sh。
set -euo pipefail

DIR=${DEPLOY_DIR:-$HOME/invite-exchange}
SERVICE=invite-exchange
DB="$DIR/data/invite-exchange.sqlite"
KEEP=5

mkdir -p "$DIR/releases" "$DIR/data" "$DIR/backups"

# 同一时间只允许一次部署（Actions 本身也有并发锁，这里再防一层手动部署撞车）
exec 9>"$DIR/.deploy.lock"
if ! flock -w 600 9; then
  echo "❌ 另一次部署还在进行，等了 10 分钟也没轮到"
  exit 1
fi

PORT=$(sed -nE 's/^PORT=([0-9]+).*/\1/p' "$DIR/.env" 2>/dev/null | tail -1 || true)
PORT=${PORT:-8787}

healthy() {
  local code
  for _ in $(seq 1 20); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT/api/products" || true)
    if [ "$code" = 200 ]; then
      echo "  本机 /api/products: 200"
      return 0
    fi
    sleep 3
  done
  echo "  本机 /api/products 一分钟内没有返回 200（最后一次：${code:-无响应}）"
  return 1
}

switch_to() {
  ln -sfn "$1" "$DIR/current"
  sudo systemctl restart "$SERVICE"
}

show_logs() {
  echo "---- 最近日志 ----"
  sudo journalctl -u "$SERVICE" -n 30 --no-pager || true
}

cmd=${1:-}
case "$cmd" in
  deploy)
    PKG=${2:?用法：remote-deploy.sh deploy 包.tar.gz 标签}
    TAG=${3:?用法：remote-deploy.sh deploy 包.tar.gz 标签}
    [[ "$TAG" =~ ^[0-9A-Za-z._-]+$ ]] || { echo "❌ 标签只能有字母、数字、点、下划线、横线"; exit 1; }
    [ -f "$DIR/.env" ] || { echo "❌ 没找到 $DIR/.env：第一次安装请用 install.sh"; exit 1; }
    [ -f "$DB" ] || { echo "❌ 没找到数据库 $DB：第一次安装请用 install.sh"; exit 1; }

    NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
    NODE_MINOR=$(node -p 'process.versions.node.split(".")[1]')
    if (( NODE_MAJOR < 22 || (NODE_MAJOR == 22 && NODE_MINOR < 13) )); then
      echo "❌ 需要 Node 22.13 以上，现在是 $(node -v)"
      exit 1
    fi

    PREV=""
    [ -L "$DIR/current" ] && PREV=$(readlink -f "$DIR/current")
    NAME="$(date -u +%Y%m%d-%H%M%S)-$TAG"
    REL="$DIR/releases/$NAME"
    mkdir -p "$REL"
    tar -xzf "$PKG" -C "$REL"
    echo "$TAG" > "$REL/VERSION"
    echo "新版本：$NAME"
    echo "上一版：${PREV:-（无）}"
    # 给 Actions 读，前门部署失败时用它回滚
    echo "PREVIOUS_RELEASE=$(basename "${PREV:-none}")"
    echo "NEW_RELEASE=$NAME"

    # 1. 备份数据库（SQLite 在线备份，网站开着也安全），并检查备份完整
    BACKUP="$DIR/backups/before-$NAME.sqlite"
    node --disable-warning=ExperimentalWarning -e '
      const { DatabaseSync, backup } = require("node:sqlite");
      const [src, dst] = process.argv.slice(1);
      backup(new DatabaseSync(src), dst).then(() => {
        const r = new DatabaseSync(dst).prepare("PRAGMA integrity_check").get();
        const ok = Object.values(r)[0];
        if (ok !== "ok") { console.error("备份完整性检查没过：" + ok); process.exit(1); }
        console.log("已备份到 " + dst + "（完整性 ok）");
      }).catch((e) => { console.error("备份失败：" + e.message); process.exit(1); });
    ' "$DB" "$BACKUP"

    # 2. 用新代码跑迁移（每个迁移在自己的事务里，失败的那个会撤销）；失败就不切换，旧版本继续跑
    if ! DB_FILE="$DB" MIGRATIONS_DIR="$REL/migrations" node --disable-warning=ExperimentalWarning "$REL/server.mjs" migrate; then
      echo "❌ 迁移失败，没有切换版本，线上还是 ${PREV:-旧版本}。数据库备份：$BACKUP"
      rm -rf "$REL"
      exit 1
    fi

    # 3. 配置文件（和 install.sh 一样）
    cp "$REL/deploy/set-env.sh" "$DIR/set-env.sh" && chmod +x "$DIR/set-env.sh"
    UNIT=/etc/systemd/system/$SERVICE.service
    if ! sed -e "s#__DIR__#$DIR#g" -e "s#__USER__#$(id -un)#g" "$REL/deploy/invite-exchange.service" | sudo cmp -s - "$UNIT"; then
      sed -e "s#__DIR__#$DIR#g" -e "s#__USER__#$(id -un)#g" "$REL/deploy/invite-exchange.service" | sudo tee "$UNIT" >/dev/null
      sudo systemctl daemon-reload
      sudo systemctl enable "$SERVICE" >/dev/null 2>&1
      echo "已更新 systemd 服务文件"
    fi

    # 4. 切换、重启、检查；不过就回到上一版
    switch_to "$REL"
    if ! healthy; then
      show_logs
      if [ -n "$PREV" ] && [ -d "$PREV" ]; then
        echo "↩️  新版本检查没过，切回上一版 $(basename "$PREV")"
        switch_to "$PREV"
        if healthy; then echo "已回到上一版"; else echo "❌ 上一版也没起来，请登录服务器看日志"; fi
      fi
      echo "❌ 部署失败。数据库备份：$BACKUP"
      exit 1
    fi

    # 5. 清理：只留最近 $KEEP 个版本（当前版和上一版一定保留）
    # shellcheck disable=SC2012 # 版本目录名是自己生成的，没有特殊字符
    ls -1dt "$DIR"/releases/* | tail -n +$((KEEP + 1)) | while read -r old; do
      [ "$old" = "$REL" ] || [ "$old" = "$PREV" ] || rm -rf "$old"
    done
    rm -f "$PKG"
    echo "✅ $TAG 已上线（$NAME）"
    ;;

  rollback)
    NAME=${2:?用法：remote-deploy.sh rollback 版本目录名}
    [[ "$NAME" =~ ^[0-9A-Za-z._-]+$ ]] || { echo "❌ 版本目录名不对"; exit 1; }
    TARGET="$DIR/releases/$NAME"
    [ -d "$TARGET" ] || { echo "❌ 没有这个版本：$TARGET"; exit 1; }
    echo "↩️  切回 $NAME"
    switch_to "$TARGET"
    if healthy; then
      echo "✅ 已回到 $NAME（数据库没有还原）"
    else
      show_logs
      echo "❌ 切回后检查也没过，请登录服务器看日志"
      exit 1
    fi
    ;;

  *)
    echo "用法：remote-deploy.sh deploy 包.tar.gz 标签 | rollback 版本目录名"
    exit 1
    ;;
esac
