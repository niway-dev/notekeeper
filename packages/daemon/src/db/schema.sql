CREATE TABLE IF NOT EXISTS cursors (
  source TEXT NOT NULL,
  cursor_key TEXT NOT NULL,
  file_path TEXT NOT NULL,
  byte_offset INTEGER NOT NULL DEFAULT 0,
  last_timestamp TEXT,
  last_id TEXT,
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (source, cursor_key)
);

CREATE TABLE IF NOT EXISTS threads (
  canonical_thread_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  native_id TEXT NOT NULL,
  repo_key TEXT NOT NULL,
  workspace_path TEXT,
  branch TEXT,
  title TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  last_turn_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS turns_buffer (
  turn_id TEXT PRIMARY KEY,
  canonical_thread_id TEXT NOT NULL REFERENCES threads(canonical_thread_id),
  user_message_id TEXT NOT NULL,
  user_text TEXT NOT NULL,
  assistant_message_id TEXT NOT NULL,
  assistant_text TEXT NOT NULL,
  assistant_model TEXT,
  turn_created_at INTEGER NOT NULL,
  ingested_at INTEGER NOT NULL,
  extracted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_turns_unextracted
  ON turns_buffer (canonical_thread_id, extracted_at, turn_created_at);

CREATE TABLE IF NOT EXISTS memory_cache (
  canonical_thread_id TEXT PRIMARY KEY REFERENCES threads(canonical_thread_id),
  state_json TEXT NOT NULL,
  state_version INTEGER NOT NULL DEFAULT 0,
  last_synced_version INTEGER NOT NULL DEFAULT 0,
  brief_edited_by_human INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_outbox (
  patch_id TEXT PRIMARY KEY,
  canonical_thread_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  synced_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending
  ON sync_outbox (synced_at, next_retry_at);

CREATE TABLE IF NOT EXISTS extractor_runs (
  run_id TEXT PRIMARY KEY,
  canonical_thread_id TEXT NOT NULL,
  status TEXT NOT NULL, -- 'running' | 'succeeded' | 'failed' | 'skipped'
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  turns_count INTEGER NOT NULL,
  duration_ms INTEGER,
  error_message TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);
