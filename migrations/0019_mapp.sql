-- LINUX DO 微应用适配（worker/mapp.ts）

-- 微应用里开的付款单：微应用打不开带参数的付款链接，先记在这里，用户到网页版 /api/mapp/pay 再跳过去付。每人只留最近一张。
CREATE TABLE IF NOT EXISTS mapp_pay_links (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id),
  ref_id     TEXT NOT NULL,           -- dep-… / tip-… / stk-…
  url        TEXT NOT NULL,           -- LINUX DO Credit 付款链接
  created_at INTEGER NOT NULL
);

-- 论坛私信提醒许可：用户在微应用里同意后平台给的一次性 token，排到时由服务器交给论坛发私信。一张许可只发一条。
CREATE TABLE IF NOT EXISTS mapp_notify_permits (
  id           TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  token        TEXT,                  -- 用掉或作废后清空
  delivery_url TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  used_at      INTEGER,
  last_status  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mapp_permits_user ON mapp_notify_permits(user_id, used_at, expires_at);

-- 哪些「排到了」已经发过私信，避免重复发
CREATE TABLE IF NOT EXISTS mapp_notified_offers (
  offer_id  TEXT PRIMARY KEY,
  user_id   INTEGER NOT NULL,
  permit_id TEXT NOT NULL,
  sent_at   INTEGER NOT NULL
);
