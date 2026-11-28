-- 论坛私信通知（worker/dm.ts）：站内发生的事都可以用 LINUX DO 私信告诉本人。
-- 事件由下面的触发器在原有表变化时自动记一笔（不用改原来的业务代码，哪条路径改的都能记上），
-- 定时任务和每次写操作之后由 dm.ts 按用户合并成一条私信发出去。

-- 每个人的私信设置。没有记录 = 全部按默认（总开关开，各类默认开）。types 只存和默认不一样的类别，如 {"claimed":false}
CREATE TABLE IF NOT EXISTS dm_prefs (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled    INTEGER NOT NULL DEFAULT 1,
  types      TEXT    NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);

-- 待发 / 已发的通知事件。同一件事（kind + ref）给同一个人只记一次
CREATE TABLE IF NOT EXISTS dm_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  kind       TEXT    NOT NULL,
  ref        TEXT    NOT NULL,
  body       TEXT,                        -- 只有管理员消息用：正文
  created_at INTEGER NOT NULL,
  status     TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  channel    TEXT,                        -- forum = 站点私信账号；mapp = 微应用一次性提醒许可
  done_at    INTEGER,
  note       TEXT,                        -- 没发的原因（关了、过时了、论坛拒收……）
  UNIQUE (kind, ref, user_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_events_pending ON dm_events(status, user_id, created_at);

-- 每个人一个私信会话：第一次新建，之后都回复在同一个会话里（论坛对「新建私信」每天有上限，回复没有）
CREATE TABLE IF NOT EXISTS dm_threads (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  topic_id      INTEGER,
  created_at    INTEGER,
  last_sent_at  INTEGER,
  blocked_until INTEGER,                  -- 论坛拒收（对方关了私信等）时先停一阵
  last_error    TEXT
);

-- 每发一条私信记一笔，用来算频率上限
CREATE TABLE IF NOT EXISTS dm_sends (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  at         INTEGER NOT NULL,
  new_thread INTEGER NOT NULL DEFAULT 0,
  events     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_dm_sends_at ON dm_sends(at);
CREATE INDEX IF NOT EXISTS idx_dm_sends_user ON dm_sends(user_id, at);

-- ---------- 触发器：原有表变化时记事件 ----------

CREATE TRIGGER IF NOT EXISTS dm_queue_turn AFTER INSERT ON relay_queue_offers WHEN NEW.status = 'offered' BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'queue_turn', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_queue_missed AFTER UPDATE OF status ON relay_queue_offers
WHEN OLD.status = 'offered' AND NEW.status = 'expired' BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'queue_missed', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_deposit_status AFTER UPDATE OF status ON relay_deposits
WHEN NEW.status <> OLD.status
 AND ((OLD.status = 'pending' AND NEW.status = 'paid') OR NEW.status IN ('refunded', 'refund_failed', 'forfeited')) BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'deposit_' || NEW.status, NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_chain_broken AFTER UPDATE OF chain_broken_at ON relay_deposits
WHEN OLD.chain_broken_at IS NULL AND NEW.chain_broken_at IS NOT NULL BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'chain_broken', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

-- 系统自动退押金、付款金额对不上（late_paid 和「押金已到账」是同一件事，不重复记）
CREATE TRIGGER IF NOT EXISTS dm_deposit_notice AFTER INSERT ON relay_notices
WHEN NEW.kind IN ('paid_mismatch', 'chains_dead', 'idle') BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'deposit_notice', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_code_claimed AFTER INSERT ON claims WHEN NEW.sharer_id <> NEW.user_id BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.sharer_id, 'code_claimed', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_claim_thanked AFTER UPDATE OF thanked_at ON claims
WHEN OLD.thanked_at IS NULL AND NEW.thanked_at IS NOT NULL AND NEW.sharer_id <> NEW.user_id BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.sharer_id, 'claim_thanked', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_code_reported AFTER INSERT ON reports WHEN NEW.self_return = 0 BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.sharer_id, 'code_reported', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_report_resolved AFTER UPDATE OF status ON reports
WHEN OLD.status = 'open' AND NEW.status IN ('confirmed', 'dismissed') AND NEW.self_return = 0 BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.reporter_id, 'report_resolved', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.sharer_id, 'report_resolved', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_reward_sent AFTER UPDATE OF status ON payouts
WHEN NEW.status = 'sent' AND OLD.status <> 'sent' BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.sharer_id, 'reward_sent', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_tip_received AFTER UPDATE OF status ON tips
WHEN NEW.status = 'forwarded' AND OLD.status <> 'forwarded' AND NEW.to_user_id IS NOT NULL BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.to_user_id, 'tip_received', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_request_resolved AFTER UPDATE OF status ON product_requests
WHEN OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'request_resolved', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_stake_status AFTER UPDATE OF status ON trust_stakes
WHEN NEW.status <> OLD.status
 AND ((OLD.status = 'pending' AND NEW.status = 'paid') OR NEW.status IN ('refunded', 'refund_failed', 'forfeited')) BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'stake_' || NEW.status, NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS dm_feedback_resolved AFTER UPDATE OF status ON site_feedback
WHEN OLD.status = 'open' AND NEW.status = 'resolved' BEGIN
  INSERT OR IGNORE INTO dm_events (user_id, kind, ref, created_at)
  VALUES (NEW.user_id, 'feedback_resolved', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
