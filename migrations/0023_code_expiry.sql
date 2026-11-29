-- 邀请码有效期模式与每个码的有效期截止时间
--
-- 1. products.expiry_mode：
--    'none'     = 不设有效期（默认）
--    'optional' = 可提供：分享者提交时可以选填有效期，展示给领取人参考
--    'required' = 强制提供：分享者提交时必须填有效期，过了有效期系统自动销毁该码
ALTER TABLE products ADD COLUMN expiry_mode TEXT NOT NULL DEFAULT 'none'
  CHECK (expiry_mode IN ('none', 'optional', 'required'));

-- 2. codes.expires_at：邀请码有效期截止时间戳（毫秒）；NULL = 没设有效期
ALTER TABLE codes ADD COLUMN expires_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_codes_expires ON codes(status, expires_at) WHERE expires_at IS NOT NULL;
