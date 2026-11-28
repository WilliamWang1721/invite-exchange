-- 管理员在微应用里点击用户头像跳到该用户的 LINUX DO 主页：
-- 微应用打不开带动态用户名的外链，先记在这里，由网页版 /api/mapp/profile 跳转。每人只留最近一次。
CREATE TABLE IF NOT EXISTS mapp_profile_links (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id),
  username   TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
