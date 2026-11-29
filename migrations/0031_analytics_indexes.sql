-- 管理员交换热力图与时间轴 SQL 聚合复合索引（兼顾全站时间范围与单产品精准筛选）
CREATE INDEX IF NOT EXISTS idx_codes_created_product ON codes(created_at, product_key);
CREATE INDEX IF NOT EXISTS idx_codes_product_created ON codes(product_key, created_at);
CREATE INDEX IF NOT EXISTS idx_claims_claimed_product ON claims(claimed_at, product_key) WHERE void_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_claims_product_claimed ON claims(product_key, claimed_at) WHERE void_at IS NULL;
