-- 记录每个用户对公告/更新日志的查看情况（用于管理员统计已读与未读用户）
CREATE TABLE IF NOT EXISTS changelog_views (
  changelog_id TEXT    NOT NULL,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at    INTEGER NOT NULL,
  PRIMARY KEY (changelog_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_changelog_views_item ON changelog_views(changelog_id, viewed_at DESC);
