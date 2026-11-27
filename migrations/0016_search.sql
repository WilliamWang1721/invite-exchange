-- 站内搜索（由 scripts/gen-search-migration.mjs 生成，别手改）
-- search_refs：每条可搜记录的种类、编号、谁能看；search_fts：全文索引（trigram，中文和码的片段都能搜）

CREATE TABLE search_refs (
  id          INTEGER PRIMARY KEY,
  kind        TEXT    NOT NULL,
  ref         TEXT    NOT NULL,
  scope       TEXT    NOT NULL DEFAULT 'admin',
  owner_id    INTEGER,
  product_key TEXT,
  UNIQUE (kind, ref)
);
CREATE INDEX idx_search_refs_owner ON search_refs(owner_id, kind);
CREATE INDEX idx_search_refs_product ON search_refs(product_key);

CREATE VIRTUAL TABLE search_fts USING fts5(title, body, tokenize = 'trigram');

-- product（products）
CREATE TRIGGER search_product_ai AFTER INSERT ON products BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('product', NEW.key);
  UPDATE search_refs SET scope = CASE WHEN NEW.active = 1 THEN 'public' ELSE 'admin' END, owner_id = NULL, product_key = NEW.key WHERE kind = 'product' AND ref = NEW.key;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'product' AND ref = NEW.key);
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.name, NEW.key || ' ' || COALESCE(NEW.description, '') FROM search_refs WHERE kind = 'product' AND ref = NEW.key;
END;
CREATE TRIGGER search_product_au AFTER UPDATE OF name, description, active ON products WHEN OLD.name IS NOT NEW.name OR OLD.description IS NOT NEW.description OR OLD.active IS NOT NEW.active BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('product', NEW.key);
  UPDATE search_refs SET scope = CASE WHEN NEW.active = 1 THEN 'public' ELSE 'admin' END, owner_id = NULL, product_key = NEW.key WHERE kind = 'product' AND ref = NEW.key;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'product' AND ref = NEW.key);
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.name, NEW.key || ' ' || COALESCE(NEW.description, '') FROM search_refs WHERE kind = 'product' AND ref = NEW.key;
END;
CREATE TRIGGER search_product_ad AFTER DELETE ON products BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'product' AND ref = OLD.key);
  DELETE FROM search_refs WHERE kind = 'product' AND ref = OLD.key;
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'product', t.key, CASE WHEN t.active = 1 THEN 'public' ELSE 'admin' END, NULL, t.key FROM products t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, t.name, t.key || ' ' || COALESCE(t.description, '') FROM products t JOIN search_refs r ON r.kind = 'product' AND r.ref = t.key;

-- user（users）
CREATE TRIGGER search_user_ai AFTER INSERT ON users BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('user', CAST(NEW.id AS TEXT));
  UPDATE search_refs SET scope = 'user', owner_id = NEW.id, product_key = NULL WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT);
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT));
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.username, COALESCE(NEW.name, '') || ' ' || NEW.linuxdo_id FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT);
END;
CREATE TRIGGER search_user_au AFTER UPDATE OF username, name ON users WHEN OLD.username IS NOT NEW.username OR OLD.name IS NOT NEW.name BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('user', CAST(NEW.id AS TEXT));
  UPDATE search_refs SET scope = 'user', owner_id = NEW.id, product_key = NULL WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT);
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT));
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.username, COALESCE(NEW.name, '') || ' ' || NEW.linuxdo_id FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT);
END;
CREATE TRIGGER search_user_ad AFTER DELETE ON users BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'user' AND ref = CAST(OLD.id AS TEXT));
  DELETE FROM search_refs WHERE kind = 'user' AND ref = CAST(OLD.id AS TEXT);
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'user', CAST(t.id AS TEXT), 'user', t.id, NULL FROM users t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, t.username, COALESCE(t.name, '') || ' ' || t.linuxdo_id FROM users t JOIN search_refs r ON r.kind = 'user' AND r.ref = CAST(t.id AS TEXT);

-- code（codes）
CREATE TRIGGER search_code_ai AFTER INSERT ON codes BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('code', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.sharer_id, product_key = NEW.product_key WHERE kind = 'code' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'code' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', COALESCE(NEW.code, '') || ' ' || COALESCE(NEW.note, '') || ' ' || NEW.id FROM search_refs WHERE kind = 'code' AND ref = NEW.id;
END;
CREATE TRIGGER search_code_au AFTER UPDATE OF code, note ON codes WHEN OLD.code IS NOT NEW.code OR OLD.note IS NOT NEW.note BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('code', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.sharer_id, product_key = NEW.product_key WHERE kind = 'code' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'code' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', COALESCE(NEW.code, '') || ' ' || COALESCE(NEW.note, '') || ' ' || NEW.id FROM search_refs WHERE kind = 'code' AND ref = NEW.id;
END;
CREATE TRIGGER search_code_ad AFTER DELETE ON codes BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'code' AND ref = OLD.id);
  DELETE FROM search_refs WHERE kind = 'code' AND ref = OLD.id;
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'code', t.id, 'owner', t.sharer_id, t.product_key FROM codes t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, '', COALESCE(t.code, '') || ' ' || COALESCE(t.note, '') || ' ' || t.id FROM codes t JOIN search_refs r ON r.kind = 'code' AND r.ref = t.id;

-- claim（claims）
CREATE TRIGGER search_claim_ai AFTER INSERT ON claims BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('claim', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'claim' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'claim' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.code || ' ' || NEW.id FROM search_refs WHERE kind = 'claim' AND ref = NEW.id;
END;
CREATE TRIGGER search_claim_au AFTER UPDATE OF code ON claims WHEN OLD.code IS NOT NEW.code BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('claim', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'claim' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'claim' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.code || ' ' || NEW.id FROM search_refs WHERE kind = 'claim' AND ref = NEW.id;
END;
CREATE TRIGGER search_claim_ad AFTER DELETE ON claims BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'claim' AND ref = OLD.id);
  DELETE FROM search_refs WHERE kind = 'claim' AND ref = OLD.id;
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'claim', t.id, 'owner', t.user_id, t.product_key FROM claims t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, '', t.code || ' ' || t.id FROM claims t JOIN search_refs r ON r.kind = 'claim' AND r.ref = t.id;

-- request（product_requests）
CREATE TRIGGER search_request_ai AFTER INSERT ON product_requests BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('request', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'request' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'request' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.name, NEW.product_key || ' ' || COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.admin_note, '') || ' ' || NEW.id FROM search_refs WHERE kind = 'request' AND ref = NEW.id;
END;
CREATE TRIGGER search_request_au AFTER UPDATE OF name, description, admin_note ON product_requests WHEN OLD.name IS NOT NEW.name OR OLD.description IS NOT NEW.description OR OLD.admin_note IS NOT NEW.admin_note BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('request', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'request' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'request' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.name, NEW.product_key || ' ' || COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.admin_note, '') || ' ' || NEW.id FROM search_refs WHERE kind = 'request' AND ref = NEW.id;
END;
CREATE TRIGGER search_request_ad AFTER DELETE ON product_requests BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'request' AND ref = OLD.id);
  DELETE FROM search_refs WHERE kind = 'request' AND ref = OLD.id;
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'request', t.id, 'owner', t.user_id, t.product_key FROM product_requests t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, t.name, t.product_key || ' ' || COALESCE(t.description, '') || ' ' || COALESCE(t.admin_note, '') || ' ' || t.id FROM product_requests t JOIN search_refs r ON r.kind = 'request' AND r.ref = t.id;

-- report（reports）
CREATE TRIGGER search_report_ai AFTER INSERT ON reports BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('report', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.reporter_id, product_key = NEW.product_key WHERE kind = 'report' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'report' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', COALESCE(NEW.reason, '') || ' ' || NEW.id || ' ' || NEW.claim_id FROM search_refs WHERE kind = 'report' AND ref = NEW.id;
END;
CREATE TRIGGER search_report_au AFTER UPDATE OF reason ON reports WHEN OLD.reason IS NOT NEW.reason BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('report', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.reporter_id, product_key = NEW.product_key WHERE kind = 'report' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'report' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', COALESCE(NEW.reason, '') || ' ' || NEW.id || ' ' || NEW.claim_id FROM search_refs WHERE kind = 'report' AND ref = NEW.id;
END;
CREATE TRIGGER search_report_ad AFTER DELETE ON reports BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'report' AND ref = OLD.id);
  DELETE FROM search_refs WHERE kind = 'report' AND ref = OLD.id;
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'report', t.id, 'owner', t.reporter_id, t.product_key FROM reports t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, '', COALESCE(t.reason, '') || ' ' || t.id || ' ' || t.claim_id FROM reports t JOIN search_refs r ON r.kind = 'report' AND r.ref = t.id;

-- deposit（relay_deposits）
CREATE TRIGGER search_deposit_ai AFTER INSERT ON relay_deposits BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('deposit', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'deposit' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id;
END;
CREATE TRIGGER search_deposit_au AFTER UPDATE OF trade_no ON relay_deposits WHEN OLD.trade_no IS NOT NEW.trade_no BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('deposit', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'deposit' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id;
END;
CREATE TRIGGER search_deposit_ad AFTER DELETE ON relay_deposits BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'deposit' AND ref = OLD.id);
  DELETE FROM search_refs WHERE kind = 'deposit' AND ref = OLD.id;
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'deposit', t.id, 'owner', t.user_id, t.product_key FROM relay_deposits t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, '', t.id || ' ' || COALESCE(t.trade_no, '') FROM relay_deposits t JOIN search_refs r ON r.kind = 'deposit' AND r.ref = t.id;

-- payout（payouts）
CREATE TRIGGER search_payout_ai AFTER INSERT ON payouts BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('payout', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.sharer_id, product_key = NEW.product_key WHERE kind = 'payout' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'payout' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') || ' ' || NEW.claim_id FROM search_refs WHERE kind = 'payout' AND ref = NEW.id;
END;
CREATE TRIGGER search_payout_au AFTER UPDATE OF trade_no ON payouts WHEN OLD.trade_no IS NOT NEW.trade_no BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('payout', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.sharer_id, product_key = NEW.product_key WHERE kind = 'payout' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'payout' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') || ' ' || NEW.claim_id FROM search_refs WHERE kind = 'payout' AND ref = NEW.id;
END;
CREATE TRIGGER search_payout_ad AFTER DELETE ON payouts BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'payout' AND ref = OLD.id);
  DELETE FROM search_refs WHERE kind = 'payout' AND ref = OLD.id;
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'payout', t.id, 'owner', t.sharer_id, t.product_key FROM payouts t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, '', t.id || ' ' || COALESCE(t.trade_no, '') || ' ' || t.claim_id FROM payouts t JOIN search_refs r ON r.kind = 'payout' AND r.ref = t.id;

-- tip（tips）
CREATE TRIGGER search_tip_ai AFTER INSERT ON tips BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('tip', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.from_user_id, product_key = NEW.product_key WHERE kind = 'tip' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'tip' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') || ' ' || COALESCE(NEW.forward_trade_no, '') FROM search_refs WHERE kind = 'tip' AND ref = NEW.id;
END;
CREATE TRIGGER search_tip_au AFTER UPDATE OF trade_no, forward_trade_no ON tips WHEN OLD.trade_no IS NOT NEW.trade_no OR OLD.forward_trade_no IS NOT NEW.forward_trade_no BEGIN
  INSERT OR IGNORE INTO search_refs (kind, ref) VALUES ('tip', NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.from_user_id, product_key = NEW.product_key WHERE kind = 'tip' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'tip' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') || ' ' || COALESCE(NEW.forward_trade_no, '') FROM search_refs WHERE kind = 'tip' AND ref = NEW.id;
END;
CREATE TRIGGER search_tip_ad AFTER DELETE ON tips BEGIN
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'tip' AND ref = OLD.id);
  DELETE FROM search_refs WHERE kind = 'tip' AND ref = OLD.id;
END;
INSERT INTO search_refs (kind, ref, scope, owner_id, product_key)
  SELECT 'tip', t.id, 'owner', t.from_user_id, t.product_key FROM tips t;
INSERT INTO search_fts (rowid, title, body)
  SELECT r.id, '', t.id || ' ' || COALESCE(t.trade_no, '') || ' ' || COALESCE(t.forward_trade_no, '') FROM tips t JOIN search_refs r ON r.kind = 'tip' AND r.ref = t.id;
