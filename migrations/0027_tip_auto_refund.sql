-- 打赏转交失败重试 5 次后自动原路退款记录
ALTER TABLE tips ADD COLUMN refunded_at INTEGER;
ALTER TABLE tips ADD COLUMN refund_error TEXT;
