// SQL 查询中的邀请码表统一使用别名 c；过期只停止发码，保留原始业务记录。
export const CODE_UNEXPIRED = `(c.expires_at IS NULL OR c.expires_at > CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))`
