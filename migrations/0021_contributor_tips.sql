ALTER TABLE user_prefs ADD COLUMN accept_tips INTEGER NOT NULL DEFAULT 0 CHECK (accept_tips IN (0, 1));
ALTER TABLE user_prefs ADD COLUMN tip_url TEXT;
