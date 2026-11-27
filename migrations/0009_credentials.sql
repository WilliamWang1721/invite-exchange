-- 管理员在后台填的凭证（LinuxDO / LDC 的 Client ID 和 Secret、测试账号密码）。
-- 填了就优先用这里的值，没填才用环境变量。接口只告诉前端设没设，不会把值返回出去。
CREATE TABLE IF NOT EXISTS credentials (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER
);
