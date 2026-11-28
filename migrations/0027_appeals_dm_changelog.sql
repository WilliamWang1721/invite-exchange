-- 二次分享申诉、管理员站内私信与用户回复、网站反馈、更新日志与全站公告

-- 1. 二次分享申诉：用户分享被拦截（已领过/无效/重复）后向管理员说明理由，管理员决定是否允许重新进入号池
CREATE TABLE reshare_appeals (
  id          TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  product_key TEXT    NOT NULL REFERENCES products(key),
  code        TEXT    NOT NULL,
  code_hash   TEXT    NOT NULL,
  uses        INTEGER NOT NULL DEFAULT 1,
  note        TEXT,
  expires_at  INTEGER,
  reason      TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_note  TEXT,
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by INTEGER REFERENCES users(id)
);
CREATE INDEX idx_reshare_appeals_status ON reshare_appeals(status, created_at DESC);
CREATE INDEX idx_reshare_appeals_user ON reshare_appeals(user_id, created_at DESC);

-- 2. 管理员站内私信（支持用户登录弹窗查看并回复反馈给管理员）
CREATE TABLE user_messages (
  id               TEXT    PRIMARY KEY,
  sender_id        INTEGER NOT NULL REFERENCES users(id),
  recipient_id     INTEGER NOT NULL REFERENCES users(id),
  content          TEXT    NOT NULL,
  created_at       INTEGER NOT NULL,
  read_at          INTEGER,
  reply_content    TEXT,
  replied_at       INTEGER,
  reply_handled_at INTEGER,
  reply_handled_by INTEGER REFERENCES users(id)
);
CREATE INDEX idx_user_messages_recipient ON user_messages(recipient_id, read_at, created_at DESC);
CREATE INDEX idx_user_messages_replies ON user_messages(replied_at DESC) WHERE reply_content IS NOT NULL;

-- 3. 网站反馈：表已由 0022_site_feedback 创建；重建以合并两边的列（kind/title 与 category/admin_note/resolved_by）
--    并让 status 允许 'unresolved'
CREATE TABLE site_feedback_new (
  id          TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  kind        TEXT NOT NULL DEFAULT 'suggestion' CHECK (kind IN ('bug', 'suggestion')),
  title       TEXT NOT NULL DEFAULT '',
  category    TEXT NOT NULL DEFAULT 'general',
  content     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'unresolved')),
  admin_note  TEXT,
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by INTEGER REFERENCES users(id)
);
INSERT INTO site_feedback_new (id, user_id, kind, title, category, content, status, created_at, resolved_at)
  SELECT id, user_id, kind, title, kind, content, status, created_at, resolved_at FROM site_feedback;
DROP TABLE site_feedback;
ALTER TABLE site_feedback_new RENAME TO site_feedback;
CREATE INDEX idx_site_feedback_user ON site_feedback(user_id, created_at);
CREATE INDEX idx_site_feedback_status ON site_feedback(status, created_at, id);
-- 重建表会丢掉 0025 里挂在它上面的触发器，这里原样补回
CREATE TRIGGER IF NOT EXISTS dm_feedback_resolved AFTER UPDATE OF status ON site_feedback
WHEN OLD.status = 'open' AND NEW.status = 'resolved' BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'feedback_resolved', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

-- 4. 更新日志与全站公告（支持管理端/AI Agent API 写入，并与代码内置更新日志合并展示）
CREATE TABLE changelogs (
  id         TEXT    PRIMARY KEY,
  version    TEXT    NOT NULL,
  kind       TEXT    NOT NULL DEFAULT 'changelog'
             CHECK (kind IN ('changelog', 'announcement')),
  title      TEXT    NOT NULL,
  content    TEXT    NOT NULL,
  force_show INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_changelogs_active ON changelogs(active, kind, created_at DESC);

-- 5. 报告问题分类（默认 code_invalid 向下兼容旧记录）
ALTER TABLE reports ADD COLUMN category TEXT NOT NULL DEFAULT 'code_invalid';
