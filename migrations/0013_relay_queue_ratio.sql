-- 接力产品：排队链和即时链的比例、排到后限时领取、断链兜底
-- （文件名带功能名，和同时在做的其他功能的迁移区分开）

-- 每个产品的「即时 : 排队」比例。没有这一行 = 默认 2 : 1。queue_weight = 0 表示这个产品不开排队。
CREATE TABLE relay_queue_config (
  product_key    TEXT    PRIMARY KEY REFERENCES products(key),
  instant_weight INTEGER NOT NULL DEFAULT 2 CHECK (instant_weight BETWEEN 1 AND 20),
  queue_weight   INTEGER NOT NULL DEFAULT 1 CHECK (queue_weight BETWEEN 0 AND 20),
  updated_at     INTEGER NOT NULL
);

-- 排到了：给排队的人留一个码，限时点「领取」。超时没领，码转给下一位。
--   offered  留着等 TA 领
--   claimed  领了（claim_id）
--   expired  超时没领
--   canceled 码被撤下 / 押金退了 / 管理员处理
-- credit_cost：这次排队发码用掉的轮次，超时或取消时还回去，让下一位排队的人接着用
CREATE TABLE relay_queue_offers (
  id          TEXT    PRIMARY KEY,
  product_key TEXT    NOT NULL REFERENCES products(key),
  deposit_id  TEXT    NOT NULL REFERENCES relay_deposits(id),
  user_id     INTEGER NOT NULL REFERENCES users(id),
  code_id     TEXT    NOT NULL REFERENCES codes(id),
  status      TEXT    NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'claimed', 'expired', 'canceled')),
  credit_cost INTEGER NOT NULL DEFAULT 0,
  offered_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  claim_id    TEXT,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_rq_offers_code   ON relay_queue_offers(code_id, status, expires_at);
CREATE INDEX idx_rq_offers_user   ON relay_queue_offers(user_id, status, offered_at);
CREATE INDEX idx_rq_offers_status ON relay_queue_offers(status, expires_at);
-- 一笔押金同一时间最多留一个码
CREATE UNIQUE INDEX idx_rq_offers_live ON relay_queue_offers(deposit_id) WHERE status = 'offered';

-- queue_order_at  排队顺序（空 = 按付款时间）；超时没领排回队尾、举报假码的人排到队首都改这个
-- queue_misses    排到了没领的次数（第 2 次移出队列，信用模块也可以读这个）
-- chain_broken_at 领了接力码却一直没放回自己的码：这条链判定断开的时间（放回后清空）
ALTER TABLE relay_deposits ADD COLUMN queue_order_at INTEGER;
ALTER TABLE relay_deposits ADD COLUMN queue_misses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE relay_deposits ADD COLUMN chain_broken_at INTEGER;
CREATE INDEX idx_relay_deposits_broken ON relay_deposits(status, chain_broken_at, updated_at);

-- 给管理员的接力告警和通知：断链、链全断后自动退款、退款一直失败。同一件事只记一条（kind + ref_id）。
CREATE TABLE relay_alerts (
  id          TEXT    PRIMARY KEY,
  kind        TEXT    NOT NULL,
  ref_id      TEXT    NOT NULL,
  product_key TEXT,
  detail      TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER,
  UNIQUE (kind, ref_id)
);
CREATE INDEX idx_relay_alerts_open ON relay_alerts(resolved_at, created_at);

-- 系统自动退押金时给用户的站内通知：为什么退、退多少、退到哪（退款进度看押金本身的状态）。
-- 同一笔押金同一个原因只通知一次。
CREATE TABLE relay_notices (
  id          TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL,
  deposit_id  TEXT    NOT NULL,
  product_key TEXT    NOT NULL,
  kind        TEXT    NOT NULL,
  amount_cents INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  read_at     INTEGER,
  UNIQUE (kind, deposit_id)
);
CREATE INDEX idx_relay_notices_user ON relay_notices(user_id, read_at, created_at);

-- 排到后多久内要点领取；排队领到的码兑换时限多给几分钟；领了接力码多久不放回算断链；
-- 一个产品的接力链全断了，多少分钟内没恢复就自动退还所有没用上的押金；
-- 付了押金却一直没用上（不在排队、没领码），多少小时后自动退
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('queue_offer_minutes', '30'),
  ('queue_redeem_extra_minutes', '15'),
  ('relay_return_hours', '24'),
  ('dead_chain_refund_minutes', '60'),
  ('idle_deposit_refund_hours', '72');
