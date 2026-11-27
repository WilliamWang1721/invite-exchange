-- 产品开关「未登录不可查看」：开了以后，没登录的人在广场上只看到产品名和说明，
-- 看不到库存、领取数、接力链等数据；服务器也不为没登录的人查这些数据（边缘缓存里已有的除外）。
ALTER TABLE products ADD COLUMN login_required INTEGER NOT NULL DEFAULT 0;
