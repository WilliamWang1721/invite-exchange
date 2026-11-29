-- DO Exchange 拼车 v3：车主社区信任等级门槛 + 自动分批付款计划（按周/双周/月/自定义期数自动生成付款金额、时间与链接）

ALTER TABLE carpool_products ADD COLUMN min_driver_trust_level INTEGER NOT NULL DEFAULT 2;

ALTER TABLE carpool_rides ADD COLUMN payment_plan_type TEXT NOT NULL DEFAULT 'full';
ALTER TABLE carpool_rides ADD COLUMN installment_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE carpool_rides ADD COLUMN payment_schedule TEXT NOT NULL DEFAULT '[]';
