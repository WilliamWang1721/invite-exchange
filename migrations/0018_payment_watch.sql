-- 付款核对的看护：主动查单轮着查，不总卡在最早那几张单上
--   pay_checked_at  最近一次按单号问 LDC 的时间（还在「待付款」的单才会被查）
ALTER TABLE relay_deposits ADD COLUMN pay_checked_at INTEGER;
ALTER TABLE trust_stakes ADD COLUMN pay_checked_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_relay_deposits_pay_check ON relay_deposits(status, pay_checked_at, created_at);
