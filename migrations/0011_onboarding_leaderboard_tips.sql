-- 新手引导、贡献排行榜、感谢打赏（只加新表，不改已有的表）

-- 每个用户的偏好
--   onboarded_at         看完（或关掉）首次登录引导的时间；NULL = 还没看过，登录后弹引导
--   show_on_leaderboard  1 = 允许在贡献排行榜展示用户名和头像；默认 0，不展示
CREATE TABLE user_prefs (
  user_id             INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  onboarded_at        INTEGER,
  show_on_leaderboard INTEGER NOT NULL DEFAULT 0,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX idx_user_prefs_board ON user_prefs(show_on_leaderboard);

-- 感谢打赏。id 就是发给 LINUX DO Credit 的 out_trade_no（tip-<uuid>）
--   target    sharer：打赏贡献者（领到的码的分享者），付到站长商户后由本站转给分享者
--             platform：打赏服务商（站长），付到站长商户就结束
--   status    pending 已下单还没付   paid 已付（给服务商的到这里就结束；给贡献者的等转交）
--             forwarding 正在转给贡献者   forwarded 已转给贡献者   forward_failed 转交失败（定时重试，管理员也可重试）
CREATE TABLE tips (
  id               TEXT    PRIMARY KEY,
  from_user_id     INTEGER NOT NULL REFERENCES users(id),
  target           TEXT    NOT NULL CHECK (target IN ('sharer', 'platform')),
  to_user_id       INTEGER REFERENCES users(id),
  claim_id         TEXT    REFERENCES claims(id),
  product_key      TEXT    REFERENCES products(key),
  amount_cents     INTEGER NOT NULL CHECK (amount_cents >= 100),
  status           TEXT    NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'paid', 'forwarding', 'forwarded', 'forward_failed')),
  trade_no         TEXT,
  forward_trade_no TEXT,
  error            TEXT,
  attempts         INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  paid_at          INTEGER,
  forwarded_at     INTEGER,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX idx_tips_status ON tips(status, updated_at);
CREATE INDEX idx_tips_from   ON tips(from_user_id, created_at);
CREATE INDEX idx_tips_to     ON tips(to_user_id, status);
