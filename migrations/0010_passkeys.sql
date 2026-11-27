-- Passkey 登录：用户先用 LinuxDO 登录，再在「Passkey 登录」里绑定；之后可以直接用 Passkey 登录。
-- 只存公钥（JWK），私钥一直在用户的设备或密码管理器里。
CREATE TABLE IF NOT EXISTS passkeys (
  id           TEXT    PRIMARY KEY,              -- 凭证 ID（base64url）
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_handle  TEXT    NOT NULL,                 -- 给设备的随机用户标识（base64url），同一个用户的所有 Passkey 共用
  public_key   TEXT    NOT NULL,                 -- 公钥 JWK（JSON）
  alg          INTEGER NOT NULL,                 -- -7 ES256 / -8 EdDSA / -257 RS256
  sign_count   INTEGER NOT NULL DEFAULT 0,
  transports   TEXT,                             -- 逗号分隔，比如 internal,hybrid
  backed_up    INTEGER NOT NULL DEFAULT 0,       -- 是否同步到云端（iCloud 钥匙串、谷歌密码管理器等）
  name         TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);
CREATE INDEX IF NOT EXISTS idx_passkeys_handle ON passkeys(user_handle);

-- 一次性的验证挑战：5 分钟有效，用一次就删。浏览器只拿到随机 token（Cookie），这里存它的 SHA-256。
CREATE TABLE IF NOT EXISTS passkey_challenges (
  token_hash TEXT    PRIMARY KEY,
  purpose    TEXT    NOT NULL CHECK (purpose IN ('register', 'login')),
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  user_handle TEXT,                               -- 注册时发给设备的用户标识，校验通过后存进 passkeys
  challenge  TEXT    NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_passkey_challenges_exp ON passkey_challenges(expires_at);
