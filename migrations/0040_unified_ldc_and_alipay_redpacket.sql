-- DO Exchange v5：用户统一 LDC 收款设置（邀请码与拼车共用）+ 支付宝口令红包 AES-256-GCM 加密存储

ALTER TABLE user_prefs ADD COLUMN ldc_receive_target TEXT;

ALTER TABLE carpool_members ADD COLUMN redpacket_cipher TEXT;
ALTER TABLE carpool_members ADD COLUMN redpacket_iv TEXT;
ALTER TABLE carpool_members ADD COLUMN redpacket_submitted_at INTEGER;
ALTER TABLE carpool_members ADD COLUMN redpacket_confirmed_at INTEGER;
