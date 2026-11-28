-- 微应用通知做成完整的第二条私信渠道（worker/dm.ts）

-- 许可分模板：queueTurn 是「排到了」专用（worker/mapp.ts 发），notice 是通用模板，什么通知都能用
ALTER TABLE mapp_notify_permits ADD COLUMN template TEXT NOT NULL DEFAULT 'queueTurn';

-- 用户选的发送方式：auto 先用通知号、发不了用微应用；mapp 先用微应用；forum 只用通知号
ALTER TABLE dm_prefs ADD COLUMN channel TEXT NOT NULL DEFAULT 'auto';

-- 每条是走哪条渠道发的（每天新建会话的上限只算通知号的）
ALTER TABLE dm_sends ADD COLUMN channel TEXT NOT NULL DEFAULT 'forum';
