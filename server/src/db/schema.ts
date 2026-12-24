export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS wallets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT NOT NULL UNIQUE,
  is_subaccount INTEGER NOT NULL DEFAULT 0 CHECK (is_subaccount IN (0, 1)),
  encrypted_private_key TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS copy_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet_id INTEGER NOT NULL UNIQUE,
  leader_address TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('sync', 'new_only')),
  ratio TEXT NOT NULL,
  max_notional_usd TEXT NOT NULL,
  max_leverage INTEGER NOT NULL,
  max_slippage TEXT NOT NULL,
  sizing_mode TEXT NOT NULL DEFAULT 'fixed_ratio' CHECK (sizing_mode IN ('fixed_ratio', 'equity_ratio')),
  max_total_notional_usd TEXT,
  coin_whitelist TEXT,
  coin_blacklist TEXT,
  max_price_drift_pct TEXT,
  max_drawdown_pct TEXT,
  peak_equity_usd TEXT,
  status TEXT NOT NULL CHECK (status IN ('stopped', 'running', 'paused', 'closing')),
  lock_baseline_ts INTEGER,
  close_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS locked_coins (
  task_id INTEGER NOT NULL,
  coin TEXT NOT NULL,
  locked_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, coin)
);

CREATE TABLE IF NOT EXISTS followed_coins (
  task_id INTEGER NOT NULL,
  coin TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, coin)
);

CREATE TABLE IF NOT EXISTS order_intents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  wallet_id INTEGER NOT NULL,
  coin TEXT NOT NULL,
  cloid TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  trigger_source TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  qty TEXT NOT NULL,
  limit_px TEXT NOT NULL,
  reduce_only INTEGER NOT NULL DEFAULT 0 CHECK (reduce_only IN (0, 1)),
  expected_before TEXT NOT NULL,
  target_pos TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('prepared', 'submitting', 'acked', 'uncertain', 'settled', 'rejected')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  failure_kind TEXT,
  last_probe_at INTEGER,
  order_id INTEGER,
  filled_qty TEXT,
  avg_fill_px TEXT,
  created_at INTEGER NOT NULL,
  submitted_at INTEGER,
  resolved_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_intents_active_coin
  ON order_intents (wallet_id, coin)
  WHERE status IN ('prepared', 'submitting', 'acked', 'uncertain');

CREATE INDEX IF NOT EXISTS idx_order_intents_task_status
  ON order_intents (task_id, status);

CREATE TABLE IF NOT EXISTS execution_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  wallet_id INTEGER NOT NULL,
  wallet_name TEXT NOT NULL,
  trigger_source TEXT NOT NULL,
  coin TEXT NOT NULL,
  pos_before TEXT,
  target_pos TEXT,
  side TEXT,
  order_qty TEXT,
  result TEXT NOT NULL CHECK (result IN ('filled', 'partial', 'failed', 'skipped')),
  reason TEXT,
  leader_px TEXT,
  avg_fill_px TEXT,
  slippage_bps TEXT,
  latency_ms INTEGER,
  cloid TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_execution_logs_task_created
  ON execution_logs (task_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_execution_logs_wallet_created
  ON execution_logs (wallet_id, created_at DESC, id DESC);
`;
