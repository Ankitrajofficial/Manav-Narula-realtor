-- The owner admin signs in with a one-time email code, not a password or PIN.
-- realtormanavnarula@gmail.com is that account (also enforced in src/db/admins.ts on every start).
-- Existing sessions for that account stop here, so an old password or Google cookie cannot skip the code.
-- The row is created on startup when it does not exist yet (a password hash has to be generated in code).
UPDATE users
SET role = 'admin', status = 'active', must_reset = false, sessions_valid_from = now()
WHERE lower(email) = 'realtormanavnarula@gmail.com';

CREATE TABLE IF NOT EXISTS admin_login_codes (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_login_codes_user_idx ON admin_login_codes (user_id, created_at DESC);
