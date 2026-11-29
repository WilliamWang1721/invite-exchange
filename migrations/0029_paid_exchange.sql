-- 付费邀请码 P2P 直付交换（不经站长中转，直接向分享者付款）
ALTER TABLE products ADD COLUMN paid_price_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN price_adjust_allowed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN price_adjust_min_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN price_adjust_max_cents INTEGER NOT NULL DEFAULT 0;

ALTER TABLE codes ADD COLUMN price_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE codes ADD COLUMN payment_info TEXT;

CREATE TABLE IF NOT EXISTS paid_orders (
  id            TEXT    PRIMARY KEY,
  product_key   TEXT    NOT NULL REFERENCES products(key),
  code_id       TEXT    NOT NULL REFERENCES codes(id),
  sharer_id     INTEGER NOT NULL REFERENCES users(id),
  buyer_id      INTEGER NOT NULL REFERENCES users(id),
  price_cents   INTEGER NOT NULL CHECK (price_cents > 0),
  payment_info  TEXT    NOT NULL,
  buyer_note    TEXT,
  status        TEXT    NOT NULL DEFAULT 'pending_payment'
                CHECK (status IN ('pending_payment', 'buyer_paid', 'completed', 'canceled', 'disputed')),
  claim_id      TEXT    REFERENCES claims(id),
  expires_at    INTEGER NOT NULL,
  paid_at       INTEGER,
  completed_at  INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_paid_orders_buyer ON paid_orders(buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_paid_orders_sharer ON paid_orders(sharer_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_paid_orders_code_status ON paid_orders(code_id, status);
CREATE INDEX IF NOT EXISTS idx_paid_orders_expire ON paid_orders(status, expires_at);
