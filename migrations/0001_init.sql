-- URL2MCP D1 initial schema
-- All queries filter by status/day_utc/trigger_source before applying LIMIT.

CREATE TABLE IF NOT EXISTS mcp_servers (
  slug TEXT PRIMARY KEY,
  target_url TEXT NOT NULL,
  domain TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  is_preset INTEGER NOT NULL DEFAULT 0,
  tools_json TEXT NOT NULL,
  alexandria_tools_json TEXT NOT NULL DEFAULT '[]',
  skipped_auth_routes INTEGER NOT NULL DEFAULT 0,
  skill_markdown TEXT NOT NULL,
  verification_receipt_json TEXT NOT NULL,
  credits_used INTEGER NOT NULL DEFAULT 0,
  monitor_id TEXT,
  status TEXT NOT NULL DEFAULT 'verified',
  version INTEGER NOT NULL DEFAULT 1,
  last_healed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_servers_status_preset
  ON mcp_servers (status, is_preset DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS tool_cache (
  cache_key TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  scrape_id TEXT,
  execution_mode TEXT NOT NULL,
  credits_used INTEGER NOT NULL DEFAULT 0,
  cached_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tool_cache_slug
  ON tool_cache (slug, cached_at DESC);

CREATE TABLE IF NOT EXISTS drift_events (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  trigger_source TEXT NOT NULL,
  monitor_check_id TEXT,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  defer_reason TEXT,
  diff_summary TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  heal_depth INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  processed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_drift_events_status_created
  ON drift_events (status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_drift_events_slug_created
  ON drift_events (slug, created_at DESC);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  day_utc TEXT NOT NULL,
  trigger_source TEXT NOT NULL,
  slug TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  credits_used INTEGER NOT NULL,
  used_byok INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_day_byok
  ON credit_ledger (day_utc, used_byok);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_trigger_day
  ON credit_ledger (trigger_source, day_utc);
