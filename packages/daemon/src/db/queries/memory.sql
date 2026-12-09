-- name: getMemoryCache
SELECT canonical_thread_id, state_json, state_version, updated_at
FROM memory_cache
WHERE canonical_thread_id = :canonical_thread_id;

-- name: putMemoryCache
INSERT INTO memory_cache (canonical_thread_id, state_json, state_version, updated_at)
VALUES (:canonical_thread_id, :state_json, :state_version, :updated_at)
ON CONFLICT (canonical_thread_id) DO UPDATE SET
  state_json = excluded.state_json,
  state_version = excluded.state_version,
  updated_at = excluded.updated_at;

-- name: insertExtractorRun
INSERT INTO extractor_runs (run_id, canonical_thread_id, status, provider, model, turns_count, started_at)
VALUES (:run_id, :canonical_thread_id, :status, :provider, :model, :turns_count, :started_at);

-- name: finishExtractorRun
UPDATE extractor_runs
SET status = :status, duration_ms = :duration_ms, error_message = :error_message, finished_at = :finished_at
WHERE run_id = :run_id;

-- name: getExtractorRun
SELECT run_id, canonical_thread_id, status, provider, model, turns_count, duration_ms,
       error_message, started_at, finished_at
FROM extractor_runs
WHERE run_id = :run_id;
