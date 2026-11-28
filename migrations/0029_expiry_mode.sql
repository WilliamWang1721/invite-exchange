-- 有效期模式（来自 patch；expires_at 列已由 0024_code_expiry 提供）
ALTER TABLE products ADD COLUMN expiry_mode TEXT NOT NULL DEFAULT 'none'
  CHECK (expiry_mode IN ('none', 'optional', 'required'));

-- 与 0024 的 allow_code_expiry 并存：旧开关打开的产品视为「可提供」，之后由 expiry_mode 驱动 allow_code_expiry
UPDATE products SET expiry_mode = 'optional' WHERE allow_code_expiry = 1;

CREATE TRIGGER products_expiry_mode_sync_ins AFTER INSERT ON products BEGIN
  UPDATE products SET allow_code_expiry = CASE WHEN NEW.expiry_mode = 'none' THEN 0 ELSE 1 END WHERE key = NEW.key;
END;
CREATE TRIGGER products_expiry_mode_sync_upd AFTER UPDATE OF expiry_mode ON products BEGIN
  UPDATE products SET allow_code_expiry = CASE WHEN NEW.expiry_mode = 'none' THEN 0 ELSE 1 END WHERE key = NEW.key;
END;
