-- DO Exchange: 拼车独立产品池、协议区块链存证、拼车支付链接（LDC/自定义）与邀请码疑难解答 QA

CREATE TABLE IF NOT EXISTS carpool_products (
  id TEXT PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'AI',
  driver_fee_cents INTEGER NOT NULL DEFAULT 0,
  rider_fee_cents INTEGER NOT NULL DEFAULT 0,
  standard_agreement TEXT NOT NULL DEFAULT '',
  param_schema TEXT NOT NULL DEFAULT '[]',
  min_trust_pick INTEGER NOT NULL DEFAULT 60,
  default_currency TEXT NOT NULL DEFAULT 'LDC',
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS carpool_product_requests (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  key TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  suggested_params TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT,
  reviewed_by INTEGER,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_carpool_req_status ON carpool_product_requests(status, created_at DESC);

CREATE TABLE IF NOT EXISTS carpool_rides (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  driver_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  total_seats INTEGER NOT NULL,
  occupied_seats INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  custom_params TEXT NOT NULL DEFAULT '{}',
  standard_agreement_snapshot TEXT NOT NULL DEFAULT '',
  agreement_text TEXT NOT NULL DEFAULT '',
  agreement_diff TEXT NOT NULL DEFAULT '[]',
  agreement_modified INTEGER NOT NULL DEFAULT 0,
  driver_agreed_at INTEGER NOT NULL,
  driver_fee_cents INTEGER NOT NULL DEFAULT 0,
  rider_fee_cents INTEGER NOT NULL DEFAULT 0,
  price_per_seat TEXT NOT NULL DEFAULT '',
  price_currency TEXT NOT NULL DEFAULT 'LDC',
  payment_method TEXT NOT NULL DEFAULT 'ldc',
  payment_target TEXT NOT NULL DEFAULT '',
  payment_link TEXT NOT NULL DEFAULT '',
  contact_info TEXT NOT NULL DEFAULT '',
  period_start TEXT NOT NULL DEFAULT '',
  period_end TEXT NOT NULL DEFAULT '',
  subscription_cycle TEXT NOT NULL DEFAULT '',
  delivery_method TEXT NOT NULL DEFAULT '',
  credit_score_snapshot INTEGER NOT NULL DEFAULT 0,
  credit_grade_snapshot TEXT NOT NULL DEFAULT 'B',
  departed_at INTEGER,
  departure_block_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_carpool_rides_product_status ON carpool_rides(product_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_carpool_rides_driver ON carpool_rides(driver_id, created_at DESC);

CREATE TABLE IF NOT EXISTS carpool_members (
  id TEXT PRIMARY KEY,
  ride_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  seat_no INTEGER NOT NULL,
  match_mode TEXT NOT NULL DEFAULT 'random',
  status TEXT NOT NULL DEFAULT 'joined',
  agreed_at INTEGER NOT NULL,
  agreed_agreement_hash TEXT NOT NULL,
  rider_fee_cents INTEGER NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  payment_ref TEXT,
  payment_amount TEXT,
  contact_note TEXT NOT NULL DEFAULT '',
  joined_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(ride_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_carpool_members_ride ON carpool_members(ride_id, seat_no ASC);
CREATE INDEX IF NOT EXISTS idx_carpool_members_user ON carpool_members(user_id, joined_at DESC);

CREATE TABLE IF NOT EXISTS agreement_chain_blocks (
  block_index INTEGER PRIMARY KEY AUTOINCREMENT,
  block_hash TEXT UNIQUE NOT NULL,
  prev_hash TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  ride_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  actor_id INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  signature_hmac TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_agreement_chain_ride ON agreement_chain_blocks(ride_id, block_index ASC);

CREATE TABLE IF NOT EXISTS product_faqs (
  id TEXT PRIMARY KEY,
  product_key TEXT,
  product_name TEXT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_product_faqs_key ON product_faqs(product_key, active, sort_order ASC, created_at DESC);
