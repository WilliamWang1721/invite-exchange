CREATE TABLE site_feedback (
  id          TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  kind        TEXT NOT NULL CHECK (kind IN ('bug', 'suggestion')),
  title       TEXT NOT NULL,
  content     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX idx_site_feedback_user ON site_feedback(user_id, created_at);
CREATE INDEX idx_site_feedback_status ON site_feedback(status, created_at, id);
