-- Per-visitor anonymous daily free trial ledger (stores rotating daily HMAC hash only, never raw IPs)

CREATE TABLE IF NOT EXISTS visitor_trial_usage (
  reservation_id TEXT PRIMARY KEY,
  day_utc TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  credits_used INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visitor_trial_day_hash
  ON visitor_trial_usage (day_utc, visitor_hash);
