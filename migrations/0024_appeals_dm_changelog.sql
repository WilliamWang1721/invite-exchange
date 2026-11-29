-- 统一工单/反馈/申诉表、管理员站内私信与用户回复、更新日志与全站公告、报告问题分类

-- 1. 统一工单表（合并二次分享申诉、网站问题反馈、功能建议等，减少表与索引占用）
CREATE TABLE IF NOT EXISTS tickets (
  id          TEXT    PRIMARY KEY,
  kind        TEXT    NOT NULL CHECK (kind IN ('appeal', 'feedback')),
  category    TEXT    NOT NULL DEFAULT 'general',
  user_id     INTEGER NOT NULL REFERENCES users(id),
  product_key TEXT    REFERENCES products(key),
  ref_hash    TEXT,
  content     TEXT    NOT NULL,
  payload     TEXT,
  status      TEXT    NOT NULL DEFAULT 'open'
              CHECK (status IN ('open', 'approved', 'rejected', 'resolved', 'unresolved')),
  admin_note  TEXT,
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_tickets_kind_status ON tickets(kind, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id, created_at DESC);

-- 2. 管理员站内私信（支持用户登录弹窗查看并回复反馈给管理员）
CREATE TABLE IF NOT EXISTS user_messages (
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
CREATE INDEX IF NOT EXISTS idx_user_messages_recipient ON user_messages(recipient_id, read_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_messages_replies ON user_messages(replied_at DESC) WHERE reply_content IS NOT NULL;

-- 3. 更新日志与全站公告（支持管理端/AI Agent API 写入，并与代码内置更新日志合并展示）
CREATE TABLE IF NOT EXISTS changelogs (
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
CREATE INDEX IF NOT EXISTS idx_changelogs_active ON changelogs(active, kind, created_at DESC);

-- 4. 报告问题分类（默认 code_invalid 向下兼容旧记录）
ALTER TABLE reports ADD COLUMN category TEXT NOT NULL DEFAULT 'code_invalid';
