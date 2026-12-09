-- name: getCursor
SELECT source, cursor_key, file_path, byte_offset, last_timestamp, last_id, mtime_ms, updated_at
FROM cursors
WHERE source = :source AND cursor_key = :cursor_key;

-- name: upsertCursor
INSERT INTO cursors (source, cursor_key, file_path, byte_offset, last_timestamp, last_id, mtime_ms, updated_at)
VALUES (:source, :cursor_key, :file_path, :byte_offset, :last_timestamp, :last_id, :mtime_ms, :updated_at)
ON CONFLICT (source, cursor_key) DO UPDATE SET
  file_path = excluded.file_path,
  byte_offset = excluded.byte_offset,
  last_timestamp = excluded.last_timestamp,
  last_id = excluded.last_id,
  mtime_ms = excluded.mtime_ms,
  updated_at = excluded.updated_at;
