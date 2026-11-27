-- Exchange Trust 信用机制（算法见 worker/trust.ts 开头的注释）
--
-- 1. 用户上缓存的信用分和等级，避免每次请求都重算；管理员的手动加减分和备注也记在这里
ALTER TABLE users ADD COLUMN xt_score INTEGER;
ALTER TABLE users ADD COLUMN xt_level INTEGER;
ALTER TABLE users ADD COLUMN xt_at INTEGER;
ALTER TABLE users ADD COLUMN xt_adjust INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN xt_note TEXT;
ALTER TABLE users ADD COLUMN xt_adjusted_at INTEGER;
ALTER TABLE users ADD COLUMN xt_adjusted_by INTEGER;

-- 2. 信用押金：自愿交，按金额加分，5 天一期，到期自动原路退回。
--    id 就是发给 LINUX DO Credit 的 out_trade_no（以 stk- 开头，和接力押金的 dep- 区分）
--   pending       已下单，还没付
--   paid          已付，正在生效（到期后自动退；有接力码超时没补时先不退）
--   refunding     正在调 LDC 退款
--   refunded      已退回
--   refund_failed 退款失败（管理员可以重试）
--   forfeited     管理员没收
CREATE TABLE IF NOT EXISTS trust_stakes (
  id           TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN
                 ('pending', 'paid', 'refunding', 'refunded', 'refund_failed', 'forfeited')),
  trade_no     TEXT,
  error        TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  paid_at      INTEGER,
  release_at   INTEGER,
  refunded_at  INTEGER,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trust_stakes_user   ON trust_stakes(user_id, status);
CREATE INDEX IF NOT EXISTS idx_trust_stakes_status ON trust_stakes(status, release_at);

-- 3. 协管意见：信用「优秀」的用户可以对待处理的无效反馈给意见，最后由管理员决定
CREATE TABLE IF NOT EXISTS trust_reviews (
  report_id  TEXT    NOT NULL REFERENCES reports(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  opinion    TEXT    NOT NULL CHECK (opinion IN ('fake', 'ok')),
  note       TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (report_id, user_id)
);

-- 4. 算信用要按分享者查反馈
CREATE INDEX IF NOT EXISTS idx_reports_sharer ON reports(sharer_id, status);

-- 5. 开关：1 = 信用等级生效（限制、减免押金、扣奖励），0 = 只计算和展示
INSERT OR IGNORE INTO settings (key, value) VALUES ('trust_enforce', '1');
