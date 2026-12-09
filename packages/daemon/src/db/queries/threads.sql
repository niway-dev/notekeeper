-- name: getThread
SELECT canonical_thread_id, source, native_id, repo_key, workspace_path, branch, title,
       machine_id, archived, last_turn_at, updated_at
FROM threads
WHERE canonical_thread_id = :canonical_thread_id;

-- name: upsertThread
INSERT INTO threads (canonical_thread_id, source, native_id, repo_key, workspace_path, branch, title,
                     machine_id, archived, last_turn_at, updated_at)
VALUES (:canonical_thread_id, :source, :native_id, :repo_key, :workspace_path, :branch, :title,
        :machine_id, :archived, :last_turn_at, :updated_at)
ON CONFLICT (canonical_thread_id) DO UPDATE SET
  source = excluded.source,
  native_id = excluded.native_id,
  repo_key = excluded.repo_key,
  workspace_path = excluded.workspace_path,
  branch = excluded.branch,
  title = excluded.title,
  machine_id = excluded.machine_id,
  archived = excluded.archived,
  last_turn_at = MAX(threads.last_turn_at, excluded.last_turn_at),
  updated_at = excluded.updated_at;
