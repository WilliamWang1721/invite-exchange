-- 管理员操作审计日志与用户轻量站外通知渠道配置

-- 1. 管理员操作审计日志
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id          TEXT    PRIMARY KEY,
  admin_id    INTEGER NOT NULL REFERENCES users(id),
  method      TEXT    NOT NULL,
  path        TEXT    NOT NULL,
  action      TEXT    NOT NULL,
  detail      TEXT,
  status_code INTEGER NOT NULL DEFAULT 200,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_time ON admin_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_admin ON admin_audit_logs(admin_id, created_at DESC);

-- 2. 用户轻量站外通知渠道（Webhook / Bark / Telegram Bot，自愿配置）
CREATE TABLE IF NOT EXISTS user_notify_channels (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled      INTEGER NOT NULL DEFAULT 0,
  webhook_url  TEXT,
  bark_url     TEXT,
  tg_bot_token TEXT,
  tg_chat_id   TEXT,
  updated_at   INTEGER NOT NULL
);
