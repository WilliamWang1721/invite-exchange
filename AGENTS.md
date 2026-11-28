# AGENTS.md

本仓库给 AI 会话（Codex、Claude 等）的规则写在 [`CLAUDE.md`](CLAUDE.md)，请先完整阅读并遵守。

要点（详见 CLAUDE.md）：

- **禁止**运行 `scripts/deploy-edge.sh`、`npm run deploy:edge`、任何 `wrangler deploy`，**禁止**推送 `v*` tag。
- 部署前必须先读 [`deploy/DEPLOY.md`](deploy/DEPLOY.md) 并照做。
- 所有回复一律用中文。
