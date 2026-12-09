-- name: enqueueOutbox
INSERT INTO sync_outbox (patch_id, canonical_thread_id, payload_json, created_at)
VALUES (:patch_id, :canonical_thread_id, :payload_json, :created_at)
ON CONFLICT (patch_id) DO NOTHING;

-- name: listDueOutbox
SELECT patch_id, canonical_thread_id, payload_json, attempts, next_retry_at, last_error, created_at, synced_at
FROM sync_outbox
WHERE synced_at IS NULL AND next_retry_at <= :now
ORDER BY created_at ASC, patch_id ASC
LIMIT :limit;

-- name: markOutboxSynced
UPDATE sync_outbox SET synced_at = :synced_at, last_error = NULL WHERE patch_id = :patch_id;

-- name: markOutboxFailed
UPDATE sync_outbox
SET attempts = attempts + 1, last_error = :last_error, next_retry_at = :next_retry_at
WHERE patch_id = :patch_id;

-- name: getOutbox
SELECT patch_id, canonical_thread_id, payload_json, attempts, next_retry_at, last_error, created_at, synced_at
FROM sync_outbox
WHERE patch_id = :patch_id;
