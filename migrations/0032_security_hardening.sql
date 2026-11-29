-- 安全加固：为 user_messages 增加消息来源类型，防止普通用户订单备注冒充管理员官方通知
ALTER TABLE user_messages ADD COLUMN msg_type TEXT NOT NULL DEFAULT 'admin_dm';
