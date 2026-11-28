# 部署流程（正式环境 exchange.fshark.cloud）

> 任何人或 AI 会话（Claude、Codex 等）部署前都必须先读完本文并照做。

## 一、禁止事项（先看这里）

下面这些操作**一律禁止**，它们会重新创建 `exchange.fshark.cloud/*` 的 Workers 路由，让整站重新经过前门 Worker：

- 运行 `scripts/deploy-edge.sh`
- 运行 `npm run deploy:edge`
- 任何形式的 `wrangler deploy`（包括 `-c wrangler.edge.jsonc`、`-c wrangler.jsonc`）
- 推送任何 `v*` 开头的 Git tag（会触发 `.github/workflows/release.yml`，见第七节）
- 在 GitHub Actions 页面手动运行 Deploy 工作流

前门一旦重建，Cloudflare 免费版每天 10 万次 Workers 请求很快会用完，之后整站所有 `/api/*` 都返回 **Cloudflare Error 1027**（登录、商品列表、付款回调全部不可用）。
路由上的 `request_limit_fail_open: true` **实际不起作用**，超额后仍然返回 1027。

**要恢复前门，必须同时满足：**
1. 用户明确同意；
2. 先解决额度问题（例如升级 Workers 付费版，或大幅减少请求量），并由用户确认。

## 二、现状

- `exchange.fshark.cloud` 整站（网页和 `/api`）经 **Cloudflare Tunnel** 直连 oracle 服务器：
  - systemd 服务：`invite-exchange`，监听 `127.0.0.1:8787`
  - 部署目录：`~/invite-exchange`（`current` → `releases/<版本>`，配置在 `.env`）
  - 数据库：SQLite，`~/invite-exchange/data/invite-exchange.sqlite`
  - 备份目录：`~/invite-exchange/backups/`
  - Node 服务同时提供前端页面（包里的 `client/` 目录）和 `/api`。
- 前门 Worker `invite-exchange-edge` **已停用**：`fshark.cloud` 区里没有任何 Worker 路由。Worker 脚本本身还在，但没有流量。
  - 停用原因：免费版每天 10 万次请求会用完，整站报 1027（2026-11-28 发生过两次，第二次是因为有会话跑了 `deploy-edge.sh`，把路由重建了）。
- 访客 IP：直连时服务端用 `cf-connecting-ip` 识别（见 `worker/client-ip.ts`），按 IP 限流照常有效。

### 线上代码和 `main` 不一致（重要）

截至 2026-11-28，线上运行的代码来自 `feat/admin-product-modes` 分支（release `20261128-125216`，对应提交 `5fb9cda`），**不在 `main` 里**：

- `main` 的迁移只到 `0022_mapp_profile_links.sql`；线上数据库已经有 29 条迁移，最后一条是 `0029_expiry_mode.sql`，线上的 0022 是另一个文件 `0022_site_feedback.sql`。
- 线上已经同时存在 `0027_appeals.sql` 和 `0027_appeals_dm_changelog.sql` 两个 0027（历史遗留，已经都跑过了）。
- 所以**不能直接部署 `main`**：会把线上功能退回去，还会多跑一个线上从没跑过的 `0022_mapp_profile_links.sql`。
- 部署前必须确认新提交包含线上当前提交（见第三节第 0 步）。不确定线上是哪个提交时，先问用户。

## 三、服务器部署步骤

### 0. 准备部署工作区（不要在开发目录里部署）

开发目录（例如 `~/invite-exchange` 本地仓库）里经常有别人未提交的改动，**不要在那里切分支或打包**。用单独的 git worktree：

```bash
# 第一次：在开发仓库里建一个独立的部署工作区（只读检出，不影响开发目录）
git -C ~/invite-exchange worktree add ~/invite-exchange-deploy <提交>
# 之后每次：
cd ~/invite-exchange-deploy
git fetch origin
git checkout --detach <要上线的提交>
git log -1 --format='%h %s'      # 确认 HEAD 是要上线的提交
```

上线前确认：
- 这个提交**包含线上当前版本的全部内容**（`git merge-base --is-ancestor <线上提交> <新提交>`），否则会把线上已有的功能退回去；
- 新增迁移的编号**不能和已有迁移重复**：用 `ls migrations | cut -c1-4 | uniq -d` 检查，输出里除了历史遗留的 `0027` 之外不能有别的编号；
- 把包里的迁移文件名和线上 `d1_migrations` 表里的 `name` 逐个对比：线上已有的必须都在包里（否则说明这个提交不包含线上版本），包里多出来的就是这次要新跑的，记下来，第 5 步核对。

### 1. 打包

```bash
npm install
LC_ALL=en_US.UTF-8 COPYFILE_DISABLE=1 bash scripts/package-server.sh
# 产物：dist/invite-exchange-server.tar.gz
```

- **不要在这台 8GB 内存的 Mac 上跑 `npm run build:mapp`**（微应用打包）。
- 已知问题：macOS 自带的 bash 3.2 跑到脚本最后一行的 `echo` 时会报 `OUT…: unbound variable`，退出码为 1。这只影响最后的提示，`tar` 已经打好包。用 `tar tzf dist/invite-exchange-server.tar.gz | grep migrations/` 确认包里的迁移就行。
- 在 oracle 上解包时出现 `Ignoring unknown extended header keyword 'LIBARCHIVE.xattr…'` 是 macOS 扩展属性，无害。

### 2. 上传

```bash
scp dist/invite-exchange-server.tar.gz oracle:~/invite-exchange-server.tar.gz
```

### 3. 先单独备份数据库

`install.sh` 自己也会备份，但部署前必须**先单独备份一份并做完整性检查**，结果必须是 `ok`：

```bash
ssh oracle 'cd ~/invite-exchange && node --disable-warning=ExperimentalWarning -e "
const { DatabaseSync, backup } = require(\"node:sqlite\");
const db = new DatabaseSync(process.argv[1]);
backup(db, process.argv[2]).then(() => {
  const b = new DatabaseSync(process.argv[2], { readOnly: true });
  console.log(\"integrity:\", b.prepare(\"PRAGMA integrity_check\").get().integrity_check,
    \"; migrations:\", JSON.stringify(b.prepare(\"SELECT count(*) c, max(name) m FROM d1_migrations\").get()));
}, e => { console.error(\"BACKUP FAILED\", e); process.exit(1); });
" data/invite-exchange.sqlite backups/before-<说明>.sqlite'
```

同时记下当前版本，回滚要用：`ssh oracle 'readlink ~/invite-exchange/current'`。

### 4. 安装

```bash
ssh oracle 'rm -rf ~/ie-pkg && mkdir ~/ie-pkg && tar xzf ~/invite-exchange-server.tar.gz -C ~/ie-pkg \
  && bash ~/ie-pkg/deploy/install.sh ~/invite-exchange-server.tar.gz'
```

`install.sh` 会：备份数据库到 `backups/before-<版本>.sqlite` → 解包到新的 `releases/<版本>` → 把 `current` 指过去 → 重启服务。**服务启动时会自动应用还没跑过的迁移**（日志里是 `已应用迁移 xxxx.sql`）。只保留最近 5 个版本。

**不要**给 `install.sh` 传第二个参数（那是第一次安装时导入 `.sql` 用的）。

### 5. 核对迁移

```bash
ssh oracle 'journalctl -u invite-exchange --since "-3min" --no-pager -o cat | grep -E "迁移|Error"'
ssh oracle 'cd ~/invite-exchange && node --disable-warning=ExperimentalWarning -e "
const { DatabaseSync } = require(\"node:sqlite\");
const b = new DatabaseSync(process.argv[1], { readOnly: true });
for (const r of b.prepare(\"SELECT name, applied_at FROM d1_migrations ORDER BY id DESC LIMIT 5\").all()) console.log(r.name, r.applied_at);
" data/invite-exchange.sqlite'
```

- 只应该出现预期的迁移，条数要对得上；迁移编号不能重复。
- **多跑、少跑、报错或服务起不来**：立刻按第五节回滚代码，然后停下，告诉用户。不要自己修数据库。

## 四、上线后检查

```bash
for u in / /api/products /api/mapp/health; do
  printf "%s " $u; curl -sS -o /dev/null -w '%{http_code}\n' https://exchange.fshark.cloud$u
done                                                  # 都应是 200
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://exchange.fshark.cloud/api/auth/login
                                                      # 应是 302，跳到 https://connect.linux.do/...（只看域名，不要真的登录）
ssh oracle 'journalctl -u invite-exchange --since "-5min" --no-pager -o cat | grep -cE "Error|SQLITE|server_error"'
                                                      # 应是 0
```

- 如果返回 Cloudflare 的 HTML 页面且正文里有 `1027`，说明请求又经过了 Worker：先查路由。
- 注意：未登录访问 `/api/me` 返回 **200** 和 `{"user":null,...}` 是正常设计，不是 401。

**确认 `fshark.cloud` 区没有任何 Worker 路由**（只读）：

```bash
TOK=$(grep -E '^oauth_token' ~/Library/Preferences/.wrangler/config/default.toml | cut -d'"' -f2)
curl -s -H "Authorization: Bearer $TOK" \
  https://api.cloudflare.com/client/v4/zones/0c112373aaf8a675511fcace4256b9f8/workers/routes
# 期望："result": []
```

- wrangler 的 OAuth 访问令牌大约 1 小时过期，过期会返回 `10000 Authentication error`。先跑一次只读的 `npx wrangler whoami` 刷新（不是新建令牌），再查。
- **如果查到路由**：先把上面的 JSON 保存到 `~/invite-exchange-deploy/backups/workers-routes-<UTC 时间>.json`，**确认文件里 `success: true` 且包含这条路由后**，再只删除这条路由：
  ```bash
  curl -s -X DELETE -H "Authorization: Bearer $TOK" \
    https://api.cloudflare.com/client/v4/zones/0c112373aaf8a675511fcace4256b9f8/workers/routes/<路由 id>
  ```
  备份没成功就不要删。不要删 Worker 脚本，不要动 DNS 和 Tunnel。

## 五、回滚

**代码回滚**（不动数据库）：

```bash
ssh oracle 'ls -1t ~/invite-exchange/releases | head -5'          # 找上一个版本
ssh oracle 'ln -sfn ~/invite-exchange/releases/<上一个版本> ~/invite-exchange/current \
  && sudo systemctl restart invite-exchange && sleep 3 \
  && curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8787/api/products'
```

- 代码回滚**不会撤销已经跑过的迁移**。迁移一般只加表或加列，旧代码通常仍能运行；有疑问先问用户。
- **从备份恢复数据库，必须先问用户**：恢复会丢掉备份之后新写入的数据（订单、付款、领取记录等）。

## 六、部署时不能做的事

- 改 `.env` 或任何密钥
- 改站点设置，或改 Cloudflare 规则（WAF、Bot Fight Mode、缓存规则等）
- 调用对账（reconcile）、cron（`node server.mjs cron`）、退款、发奖励、打赏、付款相关接口
- 用管理员账号登录
- 建真实的 API 令牌（网站的 API token，或 Cloudflare API token）
- 动 DNS 和 Cloudflare Tunnel
- 升级 Cloudflare 付费套餐
- 以及第一节里的全部禁止事项

## 七、打 tag 现在会做什么（目前禁止打 tag）

`.github/workflows/release.yml`（工作流名 Deploy）在推送 `v*` tag 时自动运行，也可以在 Actions 页面手动运行。按顺序：

1. 检查 tag 名格式，检出 tag 指向的提交，确认它已经合进 `main`；
2. 检查仓库密钥（`SSH_HOST`、`SSH_USER`、`SSH_PRIVATE_KEY`、`SSH_KNOWN_HOSTS`、`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`）都已填写；
3. `npm ci`，跑类型检查、构建和全部测试；
4. 用 `scripts/package-server.sh` 打包，上传到 oracle 的 `~/invite-exchange/incoming/`；
5. 在 oracle 上运行 `deploy/remote-deploy.sh deploy`：备份数据库（含完整性检查）→ **先用新代码跑迁移，失败就不切换** → 更新 systemd 服务文件 → 切换 `current` 并重启 → 本机检查 `/api/products`，不通过就自动切回上一版；
6. **运行 `scripts/deploy-edge.sh` 部署 Workers 前门，这一步会重建 `exchange.fshark.cloud/*` 路由**，导致上面说的 1027 问题；
7. 公网检查 `/`、`/api/products` 和首页引用的 JS；失败就用 `wrangler rollback` 回退前门，并把源站切回上一版；
8. 写部署摘要。

**目前禁止推送 `v*` tag，也禁止手动运行这个工作流**，原因有两个：

- 第 6 步会重建前门路由；
- 第 1 步要求提交已合进 `main`，而 `main` 远落后于线上（见第二节），部署 `main` 上的提交会把线上功能退回去，还会多跑迁移。

要恢复使用，必须等工作流去掉前门这一步、`main` 追上线上版本，并经用户确认。
