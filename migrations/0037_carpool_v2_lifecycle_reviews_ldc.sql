-- DO Exchange 拼车机制完善 v2：
-- 1. 协议防偷梁换柱（版本号 + 成员重签标记）
-- 2. 退车双重违约金（平台违约金 + 车主协商违约金）、踢出占坑、取消车次
-- 3. 交付验收、周期完结、双向评价（carpool_reviews）
-- 4. LDC 手续费/违约金/低信用保证金实收订单（carpool_ldc_orders）
-- 5. 周期到期前 3 天自动提醒（expiry_reminded_at）

ALTER TABLE carpool_products ADD COLUMN platform_penalty_cents INTEGER NOT NULL DEFAULT 500;
ALTER TABLE carpool_products ADD COLUMN low_credit_bond_cents INTEGER NOT NULL DEFAULT 2000;

ALTER TABLE carpool_rides ADD COLUMN agreement_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE carpool_rides ADD COLUMN delivery_note TEXT NOT NULL DEFAULT '';
ALTER TABLE carpool_rides ADD COLUMN delivered_at INTEGER;
ALTER TABLE carpool_rides ADD COLUMN completed_at INTEGER;
ALTER TABLE carpool_rides ADD COLUMN expiry_reminded_at INTEGER;
ALTER TABLE carpool_rides ADD COLUMN driver_bond_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE carpool_rides ADD COLUMN driver_bond_status TEXT NOT NULL DEFAULT 'none';

ALTER TABLE carpool_members ADD COLUMN needs_reconsent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE carpool_members ADD COLUMN delivery_confirmed_at INTEGER;
ALTER TABLE carpool_members ADD COLUMN driver_penalty_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE carpool_members ADD COLUMN platform_penalty_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE carpool_members ADD COLUMN penalty_note TEXT NOT NULL DEFAULT '';
ALTER TABLE carpool_members ADD COLUMN left_at INTEGER;

CREATE TABLE IF NOT EXISTS carpool_reviews (
  id             TEXT    PRIMARY KEY,
  ride_id        TEXT    NOT NULL,
  reviewer_id    INTEGER NOT NULL,
  target_user_id INTEGER NOT NULL,
  role           TEXT    NOT NULL CHECK (role IN ('rider_to_driver', 'driver_to_rider')),
  rating         INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  tags           TEXT    NOT NULL DEFAULT '[]',
  comment        TEXT    NOT NULL DEFAULT '',
  created_at     INTEGER NOT NULL,
  UNIQUE(ride_id, reviewer_id, target_user_id)
);
CREATE INDEX IF NOT EXISTS idx_carpool_reviews_target ON carpool_reviews(target_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_carpool_reviews_ride ON carpool_reviews(ride_id, created_at DESC);

CREATE TABLE IF NOT EXISTS carpool_ldc_orders (
  id           TEXT    PRIMARY KEY,
  kind         TEXT    NOT NULL CHECK (kind IN ('driver_fee', 'rider_fee', 'driver_bond', 'platform_penalty')),
  user_id      INTEGER NOT NULL,
  ride_id      TEXT    NOT NULL,
  product_id   TEXT    NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'refunded', 'forfeited')),
  trade_no     TEXT,
  meta_json    TEXT    NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL,
  paid_at      INTEGER,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_carpool_ldc_ride ON carpool_ldc_orders(ride_id, kind, status);
CREATE INDEX IF NOT EXISTS idx_carpool_ldc_user ON carpool_ldc_orders(user_id, created_at DESC);
