-- DO Exchange 拼车 v4：车主审查开关 + 自选上车审查押金
ALTER TABLE carpool_products ADD COLUMN apply_deposit_cents INTEGER NOT NULL DEFAULT 500;
ALTER TABLE carpool_rides ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 0;
