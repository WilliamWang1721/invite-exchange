# Workers 前门 + oracle 源站

```
浏览器 ──> Cloudflare ──> Worker「invite-exchange-edge」（路由 exchange.fshark.cloud/*）
                           ├─ 网页、JS、CSS、图片：Workers 静态资源直接发（免费、不限量）
                           └─ /api/*：转给同域名背后的源站 ──> Cloudflare Tunnel ──> oracle 上的 Node + SQLite
```

| 谁 | 管什么 |
| --- | --- |
| Workers 前门 | 发网页；没登录的人看广场列表、接力链图缓存 30 秒，头像缓存 1 天；oracle 连不上时兜底 |
| oracle | 唯一的数据库（SQLite）、登录、领码、分享、押金等所有接口、定时任务（每 10 分钟发奖励/退押金，每天清过期会话） |
| D1 | 不再使用 |

## 容错

- **oracle 挂了 / Tunnel 断了**：网页照常打开；广场显示最近一次拿到的列表（响应头 `x-edge-cache: STALE`，最多保留 7 天）；其他接口回 503 和中文提示「服务器暂时连不上，稍后再试」。
- **Workers 免费额度（每天 10 万次 /api 请求）用完**：路由设成 Fail open 后，请求绕过 Worker 直接到 oracle，网站不停，只是暂时没有边缘缓存。网页请求走静态资源，不算次数。
- **前门代码自己出错**：`passThroughOnException`，请求直接交给 oracle。
- 所以 oracle 上也保留一份前端文件（`scripts/package-server.sh` 照旧打包），绕过前门时由 oracle 发网页。

## 部署

前端改动要两边一起发：oracle 那份（绕过前门时用）和前门这份。

1. `bash scripts/package-server.sh`，照旧把包装到 oracle（生成的 `dist/client` 两边共用，不用再构建）。
2. `bash scripts/deploy-edge.sh`：部署前门 Worker，并检查首页和 `/api/products` 是否带 `x-edge-cache` 头。
3. `wrangler deploy` 每次都会把路由删掉重建，**Request limit failure mode** 会回到关闭。`deploy-edge.sh` 部署完会用 wrangler 的登录（或环境变量 `CLOUDFLARE_API_TOKEN`）自动把它改回 **Fail open**；打印「没能自动打开 Fail open」时，就在 Cloudflare 面板 Workers Routes 里手动设一下。

DNS 不用动：`exchange.fshark.cloud` 继续是指向 Tunnel 的 CNAME。LinuxDO 和 LDC 的回调地址也不用改。

## 回退

在 Cloudflare 面板删掉 `exchange.fshark.cloud/*` 路由，或者 `npx wrangler delete -c wrangler.edge.jsonc`，网站马上回到「直接由 oracle 服务」的样子。

## 测试

`bash scripts/test-edge.sh`：用假源站和内存缓存测转发、缓存、登录用户不共享缓存、写操作清缓存、302 登录回调、oracle 挂掉时的兜底。不需要 wrangler，不需要装依赖。
