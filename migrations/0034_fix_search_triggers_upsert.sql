-- 修复 SQLite 在 INSERT ... ON CONFLICT DO UPDATE（如 OAuth 登录 upsertUser）触发 AFTER UPDATE 触发器时，
-- 外层 UPSERT 覆盖触发器内 INSERT OR IGNORE 导致 `UNIQUE constraint failed: search_refs.kind, search_refs.ref` 500 报错的问题。
-- 将所有 search_*_ai / search_*_au 触发器里的 `INSERT OR IGNORE INTO search_refs ... VALUES (...)`
-- 改为 `INSERT INTO search_refs ... SELECT ... WHERE NOT EXISTS (...)`，从根源彻底避免唯一键冲突。

-- product（products）
DROP TRIGGER IF EXISTS search_product_ai;
DROP TRIGGER IF EXISTS search_product_au;
CREATE TRIGGER search_product_ai AFTER INSERT ON products BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'product', NEW.key
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'product' AND ref = NEW.key);
  UPDATE search_refs SET scope = CASE WHEN NEW.active = 1 THEN 'public' ELSE 'admin' END, owner_id = NULL, product_key = NEW.key WHERE kind = 'product' AND ref = NEW.key;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'product' AND ref = NEW.key);
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.name, NEW.key || ' ' || COALESCE(NEW.description, '') FROM search_refs WHERE kind = 'product' AND ref = NEW.key;
END;
CREATE TRIGGER search_product_au AFTER UPDATE OF name, description, active ON products WHEN OLD.name IS NOT NEW.name OR OLD.description IS NOT NEW.description OR OLD.active IS NOT NEW.active BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'product', NEW.key
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'product' AND ref = NEW.key);
  UPDATE search_refs SET scope = CASE WHEN NEW.active = 1 THEN 'public' ELSE 'admin' END, owner_id = NULL, product_key = NEW.key WHERE kind = 'product' AND ref = NEW.key;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'product' AND ref = NEW.key);
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.name, NEW.key || ' ' || COALESCE(NEW.description, '') FROM search_refs WHERE kind = 'product' AND ref = NEW.key;
END;

-- user（users）
DROP TRIGGER IF EXISTS search_user_ai;
DROP TRIGGER IF EXISTS search_user_au;
CREATE TRIGGER search_user_ai AFTER INSERT ON users BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'user', CAST(NEW.id AS TEXT)
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT));
  UPDATE search_refs SET scope = 'user', owner_id = NEW.id, product_key = NULL WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT);
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT));
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.username, COALESCE(NEW.name, '') || ' ' || NEW.linuxdo_id FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT);
END;
CREATE TRIGGER search_user_au AFTER UPDATE OF username, name ON users WHEN OLD.username IS NOT NEW.username OR OLD.name IS NOT NEW.name BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'user', CAST(NEW.id AS TEXT)
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT));
  UPDATE search_refs SET scope = 'user', owner_id = NEW.id, product_key = NULL WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT);
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT));
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.username, COALESCE(NEW.name, '') || ' ' || NEW.linuxdo_id FROM search_refs WHERE kind = 'user' AND ref = CAST(NEW.id AS TEXT);
END;

-- code（codes）
DROP TRIGGER IF EXISTS search_code_ai;
DROP TRIGGER IF EXISTS search_code_au;
CREATE TRIGGER search_code_ai AFTER INSERT ON codes BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'code', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'code' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.sharer_id, product_key = NEW.product_key WHERE kind = 'code' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'code' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', COALESCE(NEW.code, '') || ' ' || COALESCE(NEW.note, '') || ' ' || NEW.id FROM search_refs WHERE kind = 'code' AND ref = NEW.id;
END;
CREATE TRIGGER search_code_au AFTER UPDATE OF code, note ON codes WHEN OLD.code IS NOT NEW.code OR OLD.note IS NOT NEW.note BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'code', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'code' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.sharer_id, product_key = NEW.product_key WHERE kind = 'code' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'code' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', COALESCE(NEW.code, '') || ' ' || COALESCE(NEW.note, '') || ' ' || NEW.id FROM search_refs WHERE kind = 'code' AND ref = NEW.id;
END;

-- claim（claims）
DROP TRIGGER IF EXISTS search_claim_ai;
DROP TRIGGER IF EXISTS search_claim_au;
CREATE TRIGGER search_claim_ai AFTER INSERT ON claims BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'claim', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'claim' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'claim' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'claim' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.code || ' ' || NEW.id FROM search_refs WHERE kind = 'claim' AND ref = NEW.id;
END;
CREATE TRIGGER search_claim_au AFTER UPDATE OF code ON claims WHEN OLD.code IS NOT NEW.code BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'claim', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'claim' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'claim' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'claim' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.code || ' ' || NEW.id FROM search_refs WHERE kind = 'claim' AND ref = NEW.id;
END;

-- request（product_requests）
DROP TRIGGER IF EXISTS search_request_ai;
DROP TRIGGER IF EXISTS search_request_au;
CREATE TRIGGER search_request_ai AFTER INSERT ON product_requests BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'request', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'request' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'request' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'request' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.name, NEW.product_key || ' ' || COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.admin_note, '') || ' ' || NEW.id FROM search_refs WHERE kind = 'request' AND ref = NEW.id;
END;
CREATE TRIGGER search_request_au AFTER UPDATE OF name, description, admin_note ON product_requests WHEN OLD.name IS NOT NEW.name OR OLD.description IS NOT NEW.description OR OLD.admin_note IS NOT NEW.admin_note BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'request', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'request' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'request' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'request' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, NEW.name, NEW.product_key || ' ' || COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.admin_note, '') || ' ' || NEW.id FROM search_refs WHERE kind = 'request' AND ref = NEW.id;
END;

-- report（reports）
DROP TRIGGER IF EXISTS search_report_ai;
DROP TRIGGER IF EXISTS search_report_au;
CREATE TRIGGER search_report_ai AFTER INSERT ON reports BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'report', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'report' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.reporter_id, product_key = NEW.product_key WHERE kind = 'report' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'report' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', COALESCE(NEW.reason, '') || ' ' || NEW.id || ' ' || NEW.claim_id FROM search_refs WHERE kind = 'report' AND ref = NEW.id;
END;
CREATE TRIGGER search_report_au AFTER UPDATE OF reason ON reports WHEN OLD.reason IS NOT NEW.reason BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'report', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'report' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.reporter_id, product_key = NEW.product_key WHERE kind = 'report' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'report' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', COALESCE(NEW.reason, '') || ' ' || NEW.id || ' ' || NEW.claim_id FROM search_refs WHERE kind = 'report' AND ref = NEW.id;
END;

-- deposit（relay_deposits）
DROP TRIGGER IF EXISTS search_deposit_ai;
DROP TRIGGER IF EXISTS search_deposit_au;
CREATE TRIGGER search_deposit_ai AFTER INSERT ON relay_deposits BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'deposit', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'deposit' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id;
END;
CREATE TRIGGER search_deposit_au AFTER UPDATE OF trade_no ON relay_deposits WHEN OLD.trade_no IS NOT NEW.trade_no BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'deposit', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.user_id, product_key = NEW.product_key WHERE kind = 'deposit' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') FROM search_refs WHERE kind = 'deposit' AND ref = NEW.id;
END;

-- payout（payouts）
DROP TRIGGER IF EXISTS search_payout_ai;
DROP TRIGGER IF EXISTS search_payout_au;
CREATE TRIGGER search_payout_ai AFTER INSERT ON payouts BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'payout', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'payout' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.sharer_id, product_key = NEW.product_key WHERE kind = 'payout' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'payout' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') || ' ' || NEW.claim_id FROM search_refs WHERE kind = 'payout' AND ref = NEW.id;
END;
CREATE TRIGGER search_payout_au AFTER UPDATE OF trade_no ON payouts WHEN OLD.trade_no IS NOT NEW.trade_no BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'payout', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'payout' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.sharer_id, product_key = NEW.product_key WHERE kind = 'payout' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'payout' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') || ' ' || NEW.claim_id FROM search_refs WHERE kind = 'payout' AND ref = NEW.id;
END;

-- tip（tips）
DROP TRIGGER IF EXISTS search_tip_ai;
DROP TRIGGER IF EXISTS search_tip_au;
CREATE TRIGGER search_tip_ai AFTER INSERT ON tips BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'tip', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'tip' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.from_user_id, product_key = NEW.product_key WHERE kind = 'tip' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'tip' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') || ' ' || COALESCE(NEW.forward_trade_no, '') FROM search_refs WHERE kind = 'tip' AND ref = NEW.id;
END;
CREATE TRIGGER search_tip_au AFTER UPDATE OF trade_no, forward_trade_no ON tips WHEN OLD.trade_no IS NOT NEW.trade_no OR OLD.forward_trade_no IS NOT NEW.forward_trade_no BEGIN
  INSERT INTO search_refs (kind, ref)
  SELECT 'tip', NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM search_refs WHERE kind = 'tip' AND ref = NEW.id);
  UPDATE search_refs SET scope = 'owner', owner_id = NEW.from_user_id, product_key = NEW.product_key WHERE kind = 'tip' AND ref = NEW.id;
  DELETE FROM search_fts WHERE rowid = (SELECT id FROM search_refs WHERE kind = 'tip' AND ref = NEW.id);
  INSERT INTO search_fts (rowid, title, body) SELECT id, '', NEW.id || ' ' || COALESCE(NEW.trade_no, '') || ' ' || COALESCE(NEW.forward_trade_no, '') FROM search_refs WHERE kind = 'tip' AND ref = NEW.id;
END;
