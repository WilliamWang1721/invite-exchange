-- 码的可用次数、兑换时限、提交格式选项（文件名带 codeopts，和同时开发的其他功能的迁移分开）
--
-- 1. 一次性码可以用 1 次或 2 次：products.max_uses 对一次性码表示「分享者最多能设几次」（默认 1），
--    分享时每个码自己记在 codes.max_uses（这一列早就有）。不用改表结构。
--
-- 2. 兑换时限：领到码后提醒在多长时间内去兑换（不强制，没有押金约束，只提醒）。
--    全站默认 redeem_window_minutes（分钟，0 = 不提醒）；产品可以单独设，NULL = 跟随全站。
--    领取那一刻算好截止时间存进 claims.redeem_by，之后改设置不影响已经领到的。
INSERT OR IGNORE INTO settings (key, value) VALUES ('redeem_window_minutes', '30');
ALTER TABLE products ADD COLUMN redeem_window_minutes INTEGER;
ALTER TABLE claims ADD COLUMN redeem_by INTEGER;

-- 3. 提交格式：用选项（几位、哪些字符、要不要大写、能不能交链接）代替正则，JSON 存在这里。
--    设了 code_format 就按它检查；没设时旧的 code_pattern 正则照旧生效。
ALTER TABLE products ADD COLUMN code_format TEXT;
