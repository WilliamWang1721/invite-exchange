# 邀请码交换

分享多余的产品邀请码（Muse、ChatterFly、小豆……），用 LinuxDO 账号登录后每个产品领一个。码池里的码对所有人隐藏，只有领取人和分享者能看到；分享者能看到是谁用了、有没有点感谢。

- **产品由管理员添加**（`ADMIN_USERNAMES` 里的 LinuxDO 用户名），用户分享时只能选已有产品。
- **广场固定排序**：按产品添加时间从早到晚排列，同一时间按产品 key 排列；分享、领取、库存变化和产品改名都不会重新排序。
- **两种模式**：一次性码（如 ChatterFly，每个码只给一个人，每人可放几个）；多人可用码（如 Muse，每人一个码、最多 N 人用，显示剩余次数）。
- **随机轮流发**：领取时优先发给被领得最少的分享者，同样少的随机挑，每个分享者都能被用到。
- **LDC 奖励**：通过 LINUX DO Credit 从站长的商户账户给分享者发 LDC。贡献奖励（每个码首次被领）和领取奖励（每被领一次）可在管理页设置，单个产品可覆盖；领取后先过观察期，没人反馈无效才发；全站 24 小时有上限。管理员可以对单笔奖励或某个用户的全部待发奖励「立即发放」，跳过观察期（被反馈无效扣下的不发，24 小时上限照样算）。
- **无效反馈**：领取人可以反馈码用不了，管理员确认后撤下码、取消奖励，反馈人可以再领一个。
- **接力押金**：管理员可以把产品标成「需要接力」并在「管理 → 接力押金」里开启。领这类产品前，用户先通过 LINUX DO Credit 付押金；领到后把自己的同产品邀请码放回分享，等它被别人领走、过了观察期没人反馈无效，押金自动原路退回。没用上的押金（没领到、领到的码被确认无效）用户可以自己退；放回的码被确认无效则要重新放回。管理员可以手动退回或没收，也可以「全部退回」或「按状态退回」（勾选已付未用、等放回、待退回、退回失败、已没收中的一种或几种）批量原路退回：先弹确认写明笔数和合计 LDC，已退或正在退的不会重复退，失败的单独列出原因可以重试。每个接力产品可以单独设押金，并按 LinuxDO 信任等级分档减免（比如 3 级减半、4 级免押金）。
- **预约排队**：接力产品暂时没码时，用户可以付「正常押金 + 排队加价（默认 200 LDC，管理员可改）」排队。有人排队时，每放回 3 个码，2 个留给现领的人、1 个按付款先后自动发给排队的人；码放回 10 分钟没人现领也直接发给排队的人。网页开着时排到会响铃、弹系统通知和弹窗。排到的码接力完成后，排队押金全部退回；没排到可以随时取消，全部退回。接力产品卡片上显示当前有几条接力链（池里能领的码 + 已领走还没放回的）。
- **接力链图**：点接力产品的卡片，弹出每条正在运作的接力链，从最早分享的人到链现在走到的地方（码在池子里，或在某人手里等 TA 放回）。链上的人只显示头像，头像走本站匿名地址 `/api/avatars/{随机编号}`，不带 LinuxDO 用户名。
- **自己退还用不了的码**：领到 24 小时内，领取人可以自己退还（30 天内最多 3 次）。一次性码直接作废、不再发给别人，分享者拿不到这个码的奖励；多人可用码只作废这一次领取，码留给管理员判断。付过押金的话押金回到「已付」，可以再领一个或退回。管理员在无效反馈里能看到哪些是自己退还的。
- **重复码校验**：分享时把码规范化（去空白、转小写）后存一个 SHA-256 指纹，码被领走、撤回、作废后也保留。被领过或被确认无效的码不能再分享，防止一个码在两个号之间来回倒；池子里已有的码算重复跳过；自己撤回、没人领过的码可以重新放回。
- **每个产品的最低领取等级**：可以给单个产品设 LinuxDO 信任等级要求（0 到 4），不设就用全站的 `MIN_TRUST_LEVEL`。
- **申请新产品**：普通用户可以申请广场上还没有的产品（每人同时最多 3 条待审核），管理员在「管理 → 产品」里通过（可改设置，通过后直接上架）或拒绝并说明理由。
- **新手引导**：用户第一次登录时弹出 6 页引导，讲清楚广场领码、分享放码、接力押金和排队、守信用、打赏和排行榜。看完或关掉后不再自动弹出，右上角「?」随时可以重看。
- **贡献排行榜**：按分享的码被别人领走的次数排名（作废的领取不算），可看全部或近 30 天，前 50 名。只展示自己同意展示的用户（引导最后一页或排行榜页里选，默认不展示），取消后马上从榜上消失。
- **感谢打赏**：贡献者在「我的 → 我分享的 → 接受打赏」开启并填写自己的 LDC 在线收款链接（`https://credit.linux.do/paying/online?token=…`）。默认关闭，关闭时领取弹窗和「我领到的」都不显示贡献者打赏入口；开启后领取者直接去贡献者的 LDC 收款页付款，金额以该页为准，不经过站长账户，本站不确认付款状态。收款链接由贡献者自行确认归属，本站不收取其商户密钥。打赏服务商仍使用本站商户，金额 1–10000 LDC，回调 `/api/ldc/notify`、单号 `tip-…`。升级前的历史中转打赏继续转交和重试，管理员仍能处理。测试账号不能开启接受打赏。

- **网站反馈**：右上角「问题反馈」可提交错误报告和问题建议，需要登录，每人每 24 小时最多 5 条；管理员在「管理 → 网站反馈」分页查看并标记已处理，内容不公开。

- 前端：React + Vite + shadcn/ui 官方组件（黑白灰 neutral 主题）
- 后端：Cloudflare Worker（Hono），和前端在同一个 Worker 里，`/api/*` 走接口，其他走静态页面
- 数据库：Cloudflare D1
- 登录：LinuxDO Connect OAuth2

## 规则（默认值，可在 `wrangler.jsonc` 的 `vars` 里改）

| 规则 | 默认 |
| --- | --- |
| 领码需要的 LinuxDO 信任等级 | 1 级（`MIN_TRUST_LEVEL`，0 = 不限制） |
| 每人每个产品 | 只能领 1 个 |
| 每人 24 小时最多领 | 5 个（`MAX_CLAIMS_PER_DAY`） |
| 每人 24 小时最多分享 | 30 个（`MAX_SHARES_PER_DAY`），一次最多 20 个 |
| 自己分享的码 | 自己领不到 |
| 被禁言或未激活的 LinuxDO 账号 | 不能登录 |

领取是一条 D1 `INSERT … SELECT … RETURNING` 语句完成的，挑码、确认没领过、确认没超限、记一次领取在同一步里，码用满时由触发器标记，所以同时点也不会超发（`test/api.test.mjs` 里有 20 人抢 5 个码、20 人抢一个 5 次码的测试）。

## shadcn/ui 组件

`src/components/ui/` 里的组件全部由 shadcn 官方命令行安装，代码里只 import，不手写。
`npm run build` / `npm run dev` 会先跑 `scripts/ensure-ui.mjs`：缺哪个组件就执行 `npx shadcn add …` 装哪个（需要能访问 ui.shadcn.com）。
第一次装好后建议把 `src/components/ui/` 提交进仓库，之后构建就不用再联网。

## 部署到 Cloudflare（旧方式，留作参考）

### 1. 在 LinuxDO 建 OAuth 应用

到 https://connect.linux.do 新建应用：

- 回调地址：`https://你的域名/api/auth/callback`
  （还没绑域名就先用 `https://invite-exchange.<你的子域>.workers.dev/api/auth/callback`，之后再改）
- 记下 Client ID 和 Client Secret

### 2. 建 D1 数据库

```bash
npm install
npx wrangler login
npx wrangler d1 create invite-exchange
```

把输出里的 `database_id` 填进 `wrangler.jsonc` 的 `REPLACE_WITH_YOUR_D1_DATABASE_ID`，然后建表：

```bash
npm run db:migrate:remote
```

### 3. 设置机密

```bash
npx wrangler secret put LINUXDO_CLIENT_ID
npx wrangler secret put LINUXDO_CLIENT_SECRET

# 可选：要发 LDC 奖励时，填 LINUX DO Credit 商户应用的 Client ID / Secret
npx wrangler secret put LDC_CLIENT_ID
npx wrangler secret put LDC_CLIENT_SECRET
```

可选：要不用 LinuxDO 也能登录试网站，设一个测试账号密码（自己想一个长一点的）：

```bash
npx wrangler secret put TEST_LOGIN_SECRET
```

设好后登录按钮旁会出现「测试账号」，输入密码可以用「测试用户」登录。它是普通账号，永远不是管理员，不能进管理页。测试账号不会收到 LDC。删掉这个机密（`npx wrangler secret delete TEST_LOGIN_SECRET`）入口就关了。

测试账号的接力押金、排队押金、信用押金和打赏使用模拟付款：在原有弹窗点「模拟付款」即可完成，无需 LinuxDO OAuth 或 LDC 商户凭证。模拟押金持久标记为 `simulated=1`，后续退款只改变站内状态，不调用 LDC；模拟打赏不创建真实收款单，也不转给贡献者，不计入打赏收入。测试账号领取不会产生真实 LDC 奖励，不占用尚有真实押金待退的接力码，也不能作为提前退真实押金的接力证明；模拟信用加分不开放协管权限。真实账号不能通过提交 `simulated` 参数绕过付款。

接力押金用同一套 LDC 凭证收款和退款。要在 LINUX DO Credit 商户应用里把**回调地址（notify_url）**设成 `https://你的域名/api/ldc/notify`，付款成功后 LDC 会通知这个地址，网站验签、核对金额后才记为已付。

没设 LDC 凭证时奖励功能不会发任何东西。设好后还要在网站「管理 → LDC 奖励」里点开启。定时任务每 10 分钟发一次到期的奖励，每笔用固定的订单号（`share-<码>` / `claim-<领取>`），重试不会重复到账。发放没成功时（比如 LDC 已经到账但回应丢了，重试时回「订单号重复」），会先用易支付查单接口（`GET /epay/api.php?act=order`）按单号查一下，查到已成功、金额一致就直接记为已发，不会一直卡在失败。打赏转交也是这样。

### 4. 部署

> 现在的正式部署方式已经换了：数据、登录和定时任务在自己的 Linux 服务器上（见下面「部署到自己的 Linux 服务器」），Cloudflare Workers 只做前门，发网页、缓存公开列表、服务器挂了时兜底（见 `deploy/edge.md`）。`wrangler.jsonc` 只留给本地开发和测试，不再部署，`npm run deploy` 会直接报错。GitHub Actions 只跑测试，不部署。

前门部署：`npm run deploy:edge`（先构建，再 `wrangler deploy -c wrangler.edge.jsonc`）。

### 5. 绑定自己的域名（国内访问建议做）

`*.workers.dev` 在国内经常打不开。在 Worker 的 Settings → Domains & Routes 加一个自定义域名，然后把 LinuxDO 应用里的回调地址改成这个域名。

## 数据库读取量

D1 免费版每天最多读 500 万行。广场列表的公共部分（产品、库存、排队人数、总数）放在边缘缓存 30 秒，期间所有访问共用一次查询；个人部分只按自己的用户 ID 走索引查。任何写操作成功后会清掉缓存。排队提醒只在排队中才轮询，网页在后台时 1 分钟查一次。

## 本地开发

```bash
cp .dev.vars.example .dev.vars   # 填 LinuxDO 的 id/secret，或者只留 DEV_LOGIN=1
npm run db:migrate:local
npm run dev
```

`DEV_LOGIN=1` 时可以打开 `http://localhost:5173/api/auth/dev-login?u=alice` 直接以 alice 登录，方便测试。线上不要设这个变量。

## 接口测试

```bash
npm test   # 自动起本地 wrangler dev、跑 test/api.test.mjs，跑完关掉
```

`test/*.api.test.mjs` 是各功能的测试（社区、Passkey、站内搜索、信用），在同一个服务器上接着跑；`npm run test:node` 用 Node + SQLite 版跑同一套。

`npm run test:payments` 用隔离内存数据库验证模拟付款、退款、奖励隔离及真实账号不能绕过付款，并断言没有外部付款请求。

覆盖：LinuxDO OAuth 全流程（用本地假服务）、分享去重、码对外隐藏、原子领取和并发、感谢、撤回、各项限额。

## 接力排队（即时链 / 排队链）和断链兜底

**比例**：管理页「接力押金 → 排队和即时的比例」里给每个接力产品设「即时 : 排队」（默认 2 : 1，排队填 0 = 不开排队）。
实际按当前有效链数自动分（`worker/relay-queue.ts`）：

- 1 条链（或 0 条）：不开排队，全部靠手速抢，也不能加入排队
- 2 条链：固定 1 : 1
- 3 条以上：排队链 = 链数 × 排队权重 /（两者之和），四舍五入（正好 .5 偏向即时），至少 1 条即时、1 条排队。例：设 2 : 1、实际 4 条 → 3 即时 1 排队
- 发码时按轮次实现：有人排队时每发一个即时码记「排队条数」，轮次够「即时条数」就把下一个码留给排队的人。长期结果等于上面的比例；链断了、链变多都会自动重算

**排到之后**：码不直接发，而是**留给**排第一的人（别人看不到、领不走），TA 要在「排到后领取时限」（默认 30 分钟）内点「领取」。
网页响铃 + 系统通知 + 弹窗倒计时，剩三分之一时间再提醒一次。排队领到的码，兑换时限多给「排队兑换多给」的分钟数（默认 15，兑换时限功能读 `queue_redeem_extra_minutes`）。

**兜底**（目标是没人看着也不会卡住。定时任务每 10 分钟跑一次，访问相关接口时也会顺手处理过期的留码，重复跑结果一样）：

| 情况 | 处理 |
|---|---|
| 排到了超时没领 | 码转给下一位。第 1 次排回队尾，第 2 次移出队列（押金不扣，还是「已付」，可以现领或自己退，一直没用上会自动退）。`relay_deposits.queue_misses` 记次数，信用功能可以读 |
| 领了接力码超过「放回码时限」（默认 24 小时）没放回 | 判定断链：不再算进链数，比例自动重算，管理员告警。押金不自动退也不自动没收，管理员可在押金列表没收；TA 之后放回码，链和告警自动恢复 |
| 放回的码被举报、管理员确认是假码 | 原有逻辑不变（放码的人要重新放、押金不退）；另外领到假码的人押金回到「已付」并**排到队首**，下一个轮到排队的码先给 TA |
| 留给排队的人的码被撤回 / 押金退了 | 留码取消，轮次还回去，下一位接着排 |
| 一个产品的接力链全断了（0 条），还有没用上的押金（排队的、付了准备现领的） | 先通知管理员。「链全断自动退款」时间（默认 60 分钟）内恢复了（有人放回码、分享了新码）就撤掉；没恢复就把这些押金**全部原路自动退回**，每人一条站内通知（弹窗写明为什么退、退多少、退到哪、退好了没，「我的 → 押金」里也标着原因），管理员只在「最近自动处理」里看到结果。断链的人押金不动 |
| 付了押金一直没用上（不在排队、没领码，比如两次超时被移出队列） | 超过「没用上的押金自动退」时间（默认 72 小时）自动退回并发站内通知 |
| 退款失败 | 自动重试（同一 LDC 单号）：前 5 次每 30 分钟，之后每 6 小时，共 20 次（约 4 天）；失败 3 次起通知管理员，20 次都失败才需要手动退 |
| 退款中途断了（一直停在「退款中」超过 1 小时） | 告警，不自动重退（不知道 LDC 那边退没退，避免重复退），请到 LDC 后台核对 |

**还要管理员动手的**：没收断链人的押金（扣钱，故意不自动）、确认或驳回「码用不了」的反馈（决定谁的押金退不退，放回假码那条链的押金在反馈处理完之前不会退）、退款 20 次都失败、退款中途断了。

管理页「立即检查」= `POST /api/admin/relay-queue/run`，马上跑一遍兜底和排队发码。

## 站内搜索

右上角放大镜进搜索页：输入关键词（多个词用空格隔开，要同时包含），结果按相关度排，命中的词高亮，每页 20 条，最多 10 页。

| 谁 | 能搜到 |
| --- | --- |
| 没登录 | 上架的产品（设了「未登录不可查看」的只给名字和说明，不查库存）、上了排行榜的用户（只按用户名） |
| 登录用户 | 上面这些 + 自己的码、领取记录、产品申请、反馈、押金、LDC 奖励、打赏 |
| 管理员 | 全部：含下架产品、所有用户（可按昵称、LinuxDO 编号搜）、所有码、领取、申请、反馈、押金、奖励、打赏，点开看全部字段 |

实现：迁移 `0016_search.sql` 建 `search_refs`（每条记录谁能看）和 FTS5 全文索引 `search_fts`（trigram 分词，中文、英文、码的片段都能搜），各数据表上的触发器自动同步，迁移时把已有数据全部补进索引。三个字以上的词走索引，一两个字的词在索引表里筛。改索引范围时改 `scripts/gen-search-migration.mjs` 再生成一个新迁移。

省资源：没登录的结果在 Workers 前门和源站内存里各缓存 60 秒；限流每分钟没登录 40 次（按 IP）、登录 60 次、管理员 150 次；前端停止输入 0.4 秒后才搜。

注意：触发器改的行也会算进 D1 / SQLite 的 `meta.changes`，所以 `meta.changes` 只用来判断「改没改」，要数行数时按语句数。

## 接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/auth/login` | 跳转 LinuxDO 授权 |
| GET | `/api/auth/callback` | LinuxDO 回调 |
| POST | `/api/auth/logout` | 退出 |
| GET | `/api/me` | 当前用户和限额 |
| GET | `/api/products` | 广场：每个产品可领数量、已送出数量 |
| POST | `/api/codes` | 分享 `{product_key, codes(一行一个), note, uses?}` |
| DELETE | `/api/codes/:id` | 撤回自己还在池里的码（码内容会清空） |
| PATCH | `/api/codes/:id` | 多人码改剩余次数 `{remaining}` |
| POST | `/api/claim` | 领一个 `{product_key}` |
| POST | `/api/claims/:id/thanks` | 感谢分享者 |
| POST | `/api/claims/:id/report` | 反馈码无效 `{reason}` |
| POST | `/api/product-requests` | 申请新产品 `{name, mode, max_uses?, description?}` |
| GET | `/api/my/product-requests` | 我的产品申请 |
| DELETE | `/api/product-requests/:id` | 撤回待审核的申请 |
| GET | `/api/my/shared` | 我分享的（含用的人、剩余次数、LDC 奖励） |
| GET | `/api/my/claimed` | 我领到的（含押金状态） |
| POST | `/api/products/:key/deposit` | 接力产品付押金，返回 LINUX DO Credit 付款链接；带 `{"queue": true}` 是没码时付排队押金 |
| GET | `/api/my/queue` | 我在排的队（排第几）、留给我等领取的码、超时没领的记录、最近排到的码、系统自动退押金的未读通知（`notices`） |
| POST | `/api/my/notices/:id/read` | 自动退押金的通知标为已读 |
| POST | `/api/queue-offers/:id/claim` | 排到后领取留给我的码 |
| GET | `/api/products/:key/chains` | 接力链图（只有匿名头像） |
| GET | `/api/avatars/:key` | 匿名头像 |
| GET | `/api/search?q=&kind=&page=` | 站内搜索（见下面「站内搜索」）；管理员点开结果看全部字段：`GET /api/admin/search/:kind/:ref` |
| POST | `/api/claims/:id/return` | 领取人自己退还用不了的码 |
| GET | `/api/ldc/notify` | LINUX DO Credit 付款成功回调（验签） |
| GET | `/api/my/deposits` | 我的押金 |
| POST | `/api/deposits/:id/refund` | 退回还没用上的押金 |
| * | `/api/admin/*` | 管理员：产品、产品申请、所有码、用户、无效反馈、LDC 设置和发放记录、接力押金、接力排队比例和告警（`/api/admin/relay-queue*`） |

## 标准 API（给脚本和 AI 用）

网页能做的事都能通过 `/api/v1/...` 调用，和网页用的 `/api/...` 是同一套接口（`/api/v1` 是对外承诺稳定的写法）。

- **文档**：`/api/v1/openapi.json`（OpenAPI 3.1）、`/api/v1/docs`（网页版）、`/api/v1/llms.txt`（给 AI 看的简版）。都由 `worker/api-catalog.ts` 生成，`npm run test:catalog` 检查目录和代码里的路由一一对上，新加接口时要在目录里补一条。
- **鉴权**：登录后在右上角菜单「API 令牌」生成令牌，请求带 `Authorization: Bearer iex_...`。令牌原文只显示一次，库里只存 SHA-256，可以随时撤销、可以设有效期。用令牌时写操作不需要 Origin 头。
- **权限**：和这个用户登录网页时一样。管理员的令牌才能调管理接口；Exchange Trust、「未登录不可查看」、限额照常生效。
- **令牌额外的限制**（`worker/api-tokens.ts`）：
  - 只读令牌只能 GET。
  - 登录、Passkey、令牌管理、站点凭证、开发测试、付款回调只能在网页上用，令牌调用回 403 `token_not_allowed`。
  - 会把钱发出去或决定押金去向的接口（目录里 `money: true`：退押金、发奖励、没收押金等）要带 `X-Confirm-Money: yes`，否则 428 `confirm_required`。
  - 付押金、打赏、信用押金只建单并返回付款链接，钱要用户自己在 LINUX DO Credit 页面付。
  - 每个令牌每分钟最多 120 次请求，超了 429 和 `Retry-After`。
  - 写操作和被拒的请求记在 `api_token_logs`（保留 90 天），用户在「API 令牌」里能看到。
- **前门**：带 `Authorization` 的请求不进边缘共享缓存。

## LINUX DO 微应用

论坛里的微应用只是另一个前端：界面和网页版是同一套，接口、数据库、LDC 付款和定时任务都还在源站，网页版照常用。

**怎么连上的**

- 微应用里的请求走论坛平台转发，到源站的 `POST /api/mapp/rpc`。平台带一个 ES256 签名的令牌，源站用论坛的公钥（`/mini-app-api/jwks`）核对签名、应用 ID、有效期和请求地址，对上了就当作这个论坛用户。没登录论坛的人也能逛，只是不能领、不能分享。
- 只转发普通用户的接口（白名单在 `worker/mapp.ts`），管理后台、登录、Passkey 都不在里面；微应用里永远不是管理员。
- 第一次从微应用来的用户，用户名到论坛公开资料核对编号后才用，核对不了先叫 `ld<编号>`，以后在网页版登录一次就会改成真名。

**付款**

微应用里不能直接打开 LDC 付款页，所以付款跳出去：点付款后，源站把这张单的 LDC 付款地址记在服务器上，微应用打开固定的 `https://站点/api/mapp/pay`。浏览器里没登录网页版就先走一次 LinuxDO 登录，登录完自动回到付款页，再跳到 LDC。付完 LDC 照常回调源站记账，微应用每 5 秒查一次，到账后自动刷新。押金付款和回调本身的代码没动。

**排到时私信提醒**

「我的」里有「排到时私信提醒我」：点一下向论坛要一次提醒许可交给源站。排队轮到你时（定时任务每 10 分钟、以及每次有人操作后），源站让论坛给你发一条私信，点开回到「我的」。一张许可只发一条、最长 30 天，用掉了再点一次。

**上线步骤**

1. 在 LINUX DO 个人主页的「应用」里建应用，拿到应用 ID。
2. 源站 `.env` 加上 `MAPP_APP_ID=应用ID`（其他 `MAPP_*` 见 `deploy/env.example`，一般不用改），重启。新表在迁移 `0020_mapp.sql` 里，服务启动时自动建。
3. 打包：`MAPP_APP_ID=应用ID MAPP_VERSION=1.0.0 npm run build:mapp`，得到 `dist/mapp/package/app.zip`。打包器是开发手册仓库里固定版本的 `sdk/pack.mjs`，第一次会下载并核对校验值。`MAPP_SITE` 默认 `https://exchange.fshark.cloud`。
4. 在论坛上传 `app.zip`，先在沙盒里试（沙盒令牌要源站设 `MAPP_ALLOW_SANDBOX=1` 才认），没问题再提审。

**连不上或认不出论坛账号时**

浏览器打开 `https://站点/api/mapp/health` 自检：`enabled` 是入口开没开，`audience` 必须是 `https://exchange.fshark.cloud`，`jwks.ok` 是服务器能不能取到论坛的验证公钥。微应用里的报错也会带上原因（比如「服务器取不到论坛的验证公钥」）。

如果 `jwks.ok` 是 false（linux.do 前面的防护可能挡住服务器直接访问），在自己浏览器打开 `https://linux.do/mini-app-api/jwks`，把整段 JSON 原样填进 `.env` 的 `MAPP_JWKS`（用单引号包住）再重启。公钥轮换时要重新填。

**已知限制**

- 第一次付款要在浏览器里登录一次网页版。
- 分享里的外部链接在微应用里打不开，会改成复制到剪贴板。
- 平台令牌里的用户编号默认和 LinuxDO 登录的用户编号是同一个，要在沙盒里确认一下。

## 部署到自己的 Linux 服务器（Node + SQLite）

同一份 `worker/index.ts` 也能在 Linux 服务器上跑：`server/` 用 Node 自带的 SQLite（`node:sqlite`）模拟 D1，数据库是一个本地文件，没有每天的读取上限。需要 Node 22.13 以上。

1. 在开发机上打包：`bash scripts/package-server.sh`，得到 `dist/invite-exchange-server.tar.gz`（前端、`server.mjs`、迁移、部署脚本）。
2. 从 D1 导出数据：`npx wrangler d1 export invite-exchange --remote --output export.sql`。
3. 把包和导出文件传到服务器，在服务器上：`bash deploy/install.sh 包.tar.gz export.sql`（先把包解开一份拿到 `deploy/install.sh`，或者 `tar -xzf 包.tar.gz deploy/install.sh`）。第一次会导入数据、生成 `~/invite-exchange/.env`、装好 systemd 服务 `invite-exchange` 并启动，网站只监听 `127.0.0.1:8787`。以后更新只要 `bash install.sh 新包.tar.gz`，会先备份数据库再换代码。
4. 密钥在服务器上自己输入：`~/invite-exchange/set-env.sh LINUXDO_CLIENT_SECRET`（不回显，写进 `.env`，自动重启）。`LINUXDO_CLIENT_ID`、`LDC_CLIENT_ID`、`LDC_CLIENT_SECRET`、`TEST_LOGIN_SECRET` 同理。
   也可以直接在网站上填：用管理员登录 → 管理 → **凭证**。填的值只存在服务器数据库里，页面不会再显示原值，后台填的优先于 `.env`；点「清除」回到 `.env` 里的值。
5. 域名：用 Cloudflare Tunnel（`cloudflared`）把 `exchange.fshark.cloud` 指到 `http://127.0.0.1:8787`，服务器不用开端口、不用证书。`.env` 里的 `PUBLIC_ORIGIN` 要是对外地址，登录回调和同源检查靠它。

定时任务（发奖励、退押金、排队发码、清过期会话）由服务端进程自己每 10 分钟跑一次，不需要 crontab。

服务使用 systemd/cgroup v2 做资源隔离，安装脚本会检查 cpu、memory、pids 控制器：CPU 最多半个逻辑核；内存超过主机 20% 时回收，25% 为硬上限；不允许使用交换空间；最多 128 个任务、4096 个文件句柄。达到内存上限时只终止本站服务及子进程，10 秒后重启；5 分钟内启动失败 5 次后停止自动重启，避免崩溃风暴。日志限制每 30 秒 200 条。这限制的是本站服务，其他服务仍需各自设置资源上限，不能保证宿主机永不故障。

更新安装包后运行现有 `install.sh` 才会应用这些限制。可用 `systemctl show invite-exchange -p CPUQuotaPerSecUSec -p MemoryHigh -p MemoryMax -p MemorySwapMax -p TasksMax -p OOMPolicy` 检查实际值；需要调整时用 `sudo systemctl edit invite-exchange` 添加 `[Service]` 下的覆盖，再重启服务。连续失败后排查日志，再运行 `sudo systemctl reset-failed invite-exchange && sudo systemctl start invite-exchange` 恢复。

- 测试 Node 版本：`npm run test:node`（同一套接口测试，跑在 Node + SQLite 上）
- 日志：`journalctl -u invite-exchange -f`
- 手动备份：`install.sh` 每次更新前会备份到 `~/invite-exchange/backups/`

### 用户问题处理与邀请码有效期

管理员进入「管理 → 问题处理」，输入完整用户名会自动展开站内账号、实时信用和业务历史；模糊匹配时选择账号。领取、分享、押金、排队、奖励、打赏、申请与反馈可分页查看，领取记录可追溯本站保留的实际接力上下游和分支。退款、作废和下架记录仍可查询，登录凭证不在查询结果中。

「管理 → 产品」可分别开启「允许分享者填写邀请码有效期」（默认关闭）。开启后分享者可选失效日期和时间，留空不设有效期，批量提交共用同一时间。过期码停止领取和排队发放、不计入可领库存，领取记录保留原始有效期；关闭开关不取消已有有效期。部署时需先应用 `0024_code_expiry.sql`，Node 服务会在启动时自动迁移。
