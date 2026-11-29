-- 管理员全站数据面板每日缓存快照表（默认 24 小时刷新一次，支持管理员手动刷新）
CREATE TABLE IF NOT EXISTS admin_stats_snapshots (
  key            TEXT    PRIMARY KEY,
  payload_json   TEXT    NOT NULL,
  computed_at    INTEGER NOT NULL,
  computed_by    INTEGER,
  trigger_source TEXT    NOT NULL DEFAULT 'auto'
);
