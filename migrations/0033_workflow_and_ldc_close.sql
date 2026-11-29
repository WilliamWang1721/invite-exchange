-- 0033_workflow_and_ldc_close.sql
-- 1. reports 增加处理结果类型与「处理中 / 已要求补充信息 / 已通知」状态时间
-- 2. tickets（申诉与网站反馈）增加「处理中 / 已要求补充信息 / 已通知」状态时间
-- 3. relay_deposits / trust_stakes / tips 增加 closed_at（管理员手动关闭异常 LDC 订单后不再自动重试/告警）
-- 4. products 增加 expiry_duration_hours（固定有效期时长，小时；用户填写启动时间后自动推算到期时间）

ALTER TABLE reports ADD COLUMN resolution TEXT;
ALTER TABLE reports ADD COLUMN in_progress_at INTEGER;
ALTER TABLE reports ADD COLUMN more_info_requested_at INTEGER;
ALTER TABLE reports ADD COLUMN notified_at INTEGER;

ALTER TABLE tickets ADD COLUMN in_progress_at INTEGER;
ALTER TABLE tickets ADD COLUMN more_info_requested_at INTEGER;
ALTER TABLE tickets ADD COLUMN notified_at INTEGER;

ALTER TABLE relay_deposits ADD COLUMN closed_at INTEGER;
ALTER TABLE trust_stakes ADD COLUMN closed_at INTEGER;
ALTER TABLE tips ADD COLUMN closed_at INTEGER;

ALTER TABLE products ADD COLUMN expiry_duration_hours INTEGER;
