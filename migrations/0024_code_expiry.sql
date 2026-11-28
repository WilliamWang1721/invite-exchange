ALTER TABLE products ADD COLUMN allow_code_expiry INTEGER NOT NULL DEFAULT 0 CHECK (allow_code_expiry IN (0, 1));
ALTER TABLE codes ADD COLUMN expires_at INTEGER;
ALTER TABLE claims ADD COLUMN expires_at INTEGER;
CREATE INDEX idx_codes_expiry ON codes(expires_at) WHERE status = 'available' AND expires_at IS NOT NULL;
