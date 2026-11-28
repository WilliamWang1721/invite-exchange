# 打 Tag 自动部署（GitHub Actions）

工作流：`.github/workflows/release.yml`。在 main 上打一个 `v` 开头的 Tag 并推上去，就会自动部署：

```bash
git checkout main && git pull
git tag v1.4.0
git push origin v1.4.0
```

也可以在 GitHub 仓库的 **Actions → Deploy → Run workflow** 里填一个已有的 Tag 手动运行：重新部署同一版，或者退回到旧 Tag。

## 它做什么

1. 检查 Tag 指向的提交已经合进 main（没合进的不部署）。
2. 跑和平时一样的测试，打包（`scripts/package-server.sh`，在 GitHub 的机器上构建，不占服务器资源）。
3. 用 SSH 把包传到 oracle，运行 `deploy/remote-deploy.sh`：
   - 备份数据库到 `~/invite-exchange/backups/before-<版本>.sqlite`，并检查备份完整；
   - 用新代码跑迁移，迁移失败就停下，线上不动；
   - 切换 `current`、重启 `invite-exchange` 服务、在服务器本机检查 `/api/products`；检查不过自动切回上一版。
4. 部署 Workers 前门（`scripts/deploy-edge.sh`，会自动把 Fail open 改回来）。
5. 从公网检查首页、`/api/products` 和首页引用的脚本；不过就把前门（`wrangler rollback`）和源站都退回上一版。

回滚只退代码，不还原数据库：还原会丢掉部署后新写入的数据。需要时用 backups 里的备份手动恢复。

同一时间只会跑一次部署（GitHub 并发锁 + 服务器上的文件锁），后来的会排队。

## 要在 GitHub 填的密钥

仓库 **Settings → Secrets and variables → Actions → New repository secret**，逐个添加：

| 名字 | 填什么 | 去哪拿 |
| --- | --- | --- |
| `SSH_HOST` | oracle 的公网 IP | Mac 终端：`ssh -G oracle \| grep '^hostname'` |
| `SSH_USER` | 登录用户名 | Mac 终端：`ssh -G oracle \| grep '^user '`（应该是 ubuntu） |
| `SSH_PRIVATE_KEY` | 专门给部署用的私钥全文 | 见下面「生成部署专用密钥」 |
| `SSH_KNOWN_HOSTS` | 服务器的指纹，防止连到假服务器 | Mac 终端：`ssh-keyscan 公网IP`，把输出全文贴进去 |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API 令牌 | 见下面「Cloudflare 令牌」 |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账户 ID | Cloudflare 面板 **Workers 和 Pages** 页右侧的「账户 ID」，或 Mac 上 `npx wrangler whoami` |
| `SSH_PORT`（可选） | SSH 端口 | 不是 22 才需要填 |

### 生成部署专用密钥

不要用 Mac 自己的私钥，单独生成一把，以后不想用了在服务器上删掉这一行就行：

```bash
ssh-keygen -t ed25519 -N "" -C github-deploy -f ~/.ssh/invite_exchange_deploy
ssh-copy-id -i ~/.ssh/invite_exchange_deploy.pub oracle
cat ~/.ssh/invite_exchange_deploy        # 把输出全文（含 BEGIN/END 两行）贴进 SSH_PRIVATE_KEY
```

### Cloudflare 令牌

Cloudflare 面板右上角头像 → **我的个人资料 → API 令牌 → 创建令牌**，用「编辑 Cloudflare Workers」模板：

- 账户资源：选你的账户；
- 区域资源：选 `fshark.cloud`；
- 再加一条权限：**区域 → 区域 → 读取**（`deploy-edge.sh` 要按域名找区域，再把路由的 Fail open 改回来）。

11 月 26 日给旧的自动部署建过一个 `CLOUDFLARE_API_TOKEN`，如果它已经在仓库密钥里，并且有上面这些权限，可以继续用。

## 服务器这边要满足

- GitHub 的机器要能连到 oracle 的 SSH 端口（甲骨文云默认对外开 22；如果安全列表只放了自己的 IP，要放开）。
- 登录用户能免密 sudo（重启服务要用），现在的 ubuntu 用户就是。
- 第一次安装仍用 `deploy/install.sh`；这个工作流只做更新。

## 注意

- 手动部署（Mac 上 `install.sh`）和自动部署最好不要同时做；`install.sh` 不认文件锁。
- 部署日志在 Actions 页面，每次运行底下有摘要：源站新版本、上一版、备份文件名。
