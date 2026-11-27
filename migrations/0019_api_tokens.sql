-- 个人 API 令牌：用户在网页上生成，给自己的脚本或 AI 调 /api/v1 用，权限和这个用户登录时一样。
-- 令牌原文只在生成时显示一次，库里只存 SHA-256；prefix 是开头几位，方便用户认出是哪一个。
-- scope：read = 只能读（GET），write = 和网页上一样能做所有操作。
-- rate_window / rate_count：按分钟限流（rate_window 是分钟编号）。
CREATE TABLE api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'write' CHECK (scope IN ('read', 'write')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  last_used_ip TEXT,
  revoked_at INTEGER,
  rate_window INTEGER NOT NULL DEFAULT 0,
  rate_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_api_tokens_user ON api_tokens(user_id, revoked_at);

-- 令牌调用的审计记录：写操作和被拒的请求都记，读操作只更新令牌的最近使用时间。保留 90 天。
CREATE TABLE api_token_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_id INTEGER NOT NULL REFERENCES api_tokens(id),
  user_id INTEGER NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  ip TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX idx_api_token_logs_user ON api_token_logs(user_id, at);
CREATE INDEX idx_api_token_logs_at ON api_token_logs(at);
