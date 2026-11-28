# 给 AI 会话（Claude、Codex 等）的规则

## 禁止事项（最重要）

- **禁止**运行 `scripts/deploy-edge.sh`、`npm run deploy:edge`、任何 `wrangler deploy`。
- **禁止**推送 `v*` 开头的 Git tag，也禁止在 GitHub Actions 里手动运行 Deploy 工作流（`.github/workflows/release.yml`）。
- 这些操作会重建 `exchange.fshark.cloud/*` 的 Workers 路由，Cloudflare 免费额度用完后整站会报 1027。要恢复前门，必须用户明确同意，并先解决额度问题。
- 部署时不要改 `.env` 或密钥，不要改站点设置或 Cloudflare 规则，不要调用对账、cron、退款、奖励、打赏、付款接口，不要用管理员登录，不要建真实 API 令牌，不要动 DNS 和 Tunnel，不要升级付费套餐。

## 部署

任何部署（包括只部署服务器、只换代码）之前，**必须先完整阅读 [`deploy/DEPLOY.md`](deploy/DEPLOY.md) 并严格照做**。不要在有别人未提交改动的开发目录里切分支或打包，用单独的部署工作区。

注意：线上代码目前**不在 `main` 里**，`main` 远落后于线上，不能直接部署 `main`（详见 DEPLOY.md 第二节）。

## 沟通

用户看不懂英文。**所有回复一律用中文**，包括总结、报错说明和提问。
