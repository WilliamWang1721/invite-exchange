-- 高频查询复合索引与后时分载延迟补跑任务队列

-- 1. 复合索引：加速 12 小时冷静期查询、临期优先发码（EDF）及全局未读角标统计
CREATE INDEX IF NOT EXISTS idx_reports_cooldown
  ON reports(reporter_id, product_key, category, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_codes_expiry_pool
  ON codes(product_key, status, expires_at) WHERE status = 'available';

CREATE INDEX IF NOT EXISTS idx_user_messages_unread
  ON user_messages(recipient_id, read_at) WHERE read_at IS NULL;

-- 2. 后时分载延迟补跑队列：高峰期将非紧急任务入队，低峰期按优先级与退避策略自动补跑
CREATE TABLE IF NOT EXISTS deferred_jobs (
  id           TEXT    PRIMARY KEY,
  kind         TEXT    NOT NULL,
  dedupe_key   TEXT,
  payload      TEXT    NOT NULL DEFAULT '{}',
  priority     INTEGER NOT NULL DEFAULT 0,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  run_after    INTEGER NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'running', 'done', 'failed')),
  last_error   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deferred_jobs_due
  ON deferred_jobs(status, run_after, priority DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deferred_jobs_dedupe
  ON deferred_jobs(dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running');
