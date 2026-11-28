-- 申诉：接力接不上、押金没退等问题，用户附截图申诉，管理员查看后通过（可原路退押金）或驳回。
-- 截图单独一张表，管理员处理完（通过或驳回）立刻删掉，只留申诉文字和处理结果。
CREATE TABLE IF NOT EXISTS appeals (
  id           TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  kind         TEXT    NOT NULL CHECK (kind IN ('relay', 'deposit', 'claim', 'other')),
  deposit_id   TEXT    REFERENCES relay_deposits(id),
  product_key  TEXT    REFERENCES products(key),
  content      TEXT    NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handling', 'approved', 'rejected')),
  resolution   TEXT,                       -- 管理员写给用户的处理结果
  refunded     INTEGER NOT NULL DEFAULT 0, -- 通过时是否原路退了押金
  refund_error TEXT,                       -- 上次点「通过并退押金」没退成的原因（申诉回到待处理）
  image_count  INTEGER NOT NULL DEFAULT 0, -- 提交时附了几张截图（截图本身处理完就删了）
  handled_by   INTEGER REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  handled_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_appeals_user   ON appeals(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_appeals_status ON appeals(status, created_at, id);
CREATE INDEX IF NOT EXISTS idx_appeals_deposit ON appeals(deposit_id);

CREATE TABLE IF NOT EXISTS appeal_images (
  id         TEXT    PRIMARY KEY,
  appeal_id  TEXT    NOT NULL REFERENCES appeals(id) ON DELETE CASCADE,
  mime       TEXT    NOT NULL,
  data       TEXT    NOT NULL,             -- base64，前端已压缩过
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_appeal_images_appeal ON appeal_images(appeal_id);

-- 处理结果用私信告诉本人（worker/dm.ts 的 appeal_resolved）
CREATE TRIGGER IF NOT EXISTS dm_appeal_resolved AFTER UPDATE OF status ON appeals
WHEN OLD.status IN ('open', 'handling') AND NEW.status IN ('approved', 'rejected') BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'appeal_resolved', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
