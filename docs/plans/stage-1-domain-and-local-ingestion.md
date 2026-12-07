# Stage 1 Plan — Domain Contracts, Local SQLite (Reylo) & Passive Ingestion

- **Layer:** Layer 1 (`@notekeeper/domain`) + Layer 2 (`@notekeeper/daemon` ingestion & local store)
- **Prerequisite:** `docs/00-architecture`
- **Goal:** Passively capture completed coding turns from **T3 Code** and **Claude Code** on the local machine with zero hooks, zero duplicates, and durable local SQLite persistence (cursors + turn buffer + local cache + outbox tables) verified against synthetic fixtures.

---

## 1. Domain Package (`packages/domain`)

Keep `@notekeeper/domain` pure TypeScript + Zod (`catalog:`) with zero I/O or Node/Bun runtime imports.

### Core Contracts (`packages/domain/src/working-memory/`)

- `ids.ts`:
  - `ThreadSource = "t3code" | "claude-code" | "codex"`
  - `canonicalThreadId(source, nativeId): string` → `` `${source}:${nativeId}` ``
  - `normalizeRepoKey(remoteUrlOrPath: string): string` → strips `.git`, converts SSH/HTTPS git remotes (`git@github-csdev:niway-dev/notekeeper.git` → `github.com/niway-dev/notekeeper`, stripping custom SSH host aliases via hostname normalization when known, or fallback `local:<basename>`).
- `turn.ts`:
  - `NormalizedTurnSchema`:
    - `turnId: string` (idempotency key)
    - `canonicalThreadId: string`
    - `source: ThreadSource`
    - `repoKey: string`
    - `branch: string | null`
    - `threadTitle: string`
    - `userMessage: { id: string; text: string; createdAt: number }`
    - `assistantMessage: { id: string; text: string; model?: string; createdAt: number }`
- `memory.ts`:
  - `MemoryItemKind = "decision" | "open_question" | "next_step" | "parked_topic"`
  - `DecisionStatus = "confirmed" | "proposed" | "superseded"`
  - `QuestionStatus = "open" | "resolved"`
  - `StepStatus = "pending" | "done"`
  - `TopicStatus = "parked" | "revisited"`
  - `SourceRefSchema`: `{ messageId: string; quote: string (max 280 chars); turnOrdinal?: number }`
  - `MemoryItemSchema`: `{ id, kind, status, text (max 240 chars), sourceRef, editedByHuman, createdAt, updatedAt }`
  - `WorkingMemoryStateSchema`: `{ canonicalThreadId, brief (max 500 chars), items, stateVersion, updatedAt }`
- `patch.ts`:
  - `PatchOpSchema` discriminated union (`set_brief`, `add`, `update`, `resolve`, `remove`)
  - `MemoryPatchSchema`: `{ patchId, canonicalThreadId, actor: "extractor" | "human", ops, sourceTurnIds, createdAt }`
- `reducer.ts`:
  - `applyMemoryPatch(state, patch): { nextState, appliedOps, skippedOps }`
  - Enforces:
    1. When `actor === "extractor"`, ops targeting any item with `editedByHuman === true` are moved to `skippedOps` and never applied.
    2. When `actor === "human"`, modified/added items receive `editedByHuman = true`.
    3. Active item cap guard (soft cap 20 active items; prevents unbounded bloat).
    4. `stateVersion` increments monotonically on every non-empty state change.

---

## 2. Local SQLite Store (`packages/daemon/src/db/`)

Use `bun:sqlite` in WAL mode (`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;`) with typed `.sql` query modules via **Reylo** (`reylo`).

Default DB location: `${XDG_STATE_HOME ?? ~/.local/state}/notekeeper/notekeeper.sqlite` (overridable via `NOTEKEEPER_DB_PATH` for tests).

### Schema (`packages/daemon/src/db/schema.sql`)

```sql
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
```

---

## 3. Passive Adapters (`packages/daemon/src/adapters/`)

### Adapter A — T3 Code (`t3code.ts`)

- **Source file:** `${T3_USERDATA_DIR ?? ~/.t3/userdata}/statev2.sqlite` opened with `new Database(path, { readonly: true })`.
- **Schema check on startup:** verify required tables exist before querying; log a clear warning and disable only the T3 adapter if the file does not exist or schema drifted.
- **Queries (verified against T3 Code v2 schema):**
  1. **Owned provider sessions (for cross-adapter dedup):**
     `SELECT provider_session_id FROM orchestration_v2_projection_provider_sessions WHERE provider_session_id IS NOT NULL`
  2. **Subagent child threads (to exclude):**
     `SELECT child_thread_id FROM orchestration_v2_projection_subagents WHERE child_thread_id IS NOT NULL`
  3. **Active top-level threads + project root:**
     Join `orchestration_v2_projection_threads t` with `projection_projects p ON t.project_id = p.project_id`, excluding `t.deleted_at IS NOT NULL` and `t.thread_id IN (subagent child_thread_ids)`.
  4. **Completed turns since cursor:**
     Read `orchestration_v2_projection_messages m` joined with `orchestration_v2_projection_runs r ON m.run_id = r.run_id` where `m.streaming = 0` and `m.updated_at > :lastTimestamp`, pairing user + final assistant text per run (falling back to `search_text` or extracted text blocks from `payload_json`, stripping tool-call/result payloads).
- **Watcher:** `fs.watch` on `~/.t3/userdata/` filtering for `statev2.sqlite` / `statev2.sqlite-wal` + 20-second poll fallback.

### Adapter B — Claude Code (`claude-code.ts`)

- **Source directory:** `${CLAUDE_CONFIG_DIR ?? ~/.claude}/projects/<slug>/*.jsonl`.
- **Incremental tailing:** read from `cursors.byte_offset` up to the last complete `\n` byte (never parse a partial trailing line being written).
- **Filtering rules:**
  1. Skip any file inside `subagents/` or records with `isSidechain === true`.
  2. Skip any `sessionId` present in T3 Code's `ownedProviderSessionIds` set.
  3. Skip any session whose `cwd` equals the Notekeeper worker sandbox path (`worker-sandbox`) or whose content contains `[NOTEKEEPER_INTERNAL_EXTRACT_V1]`.
  4. Strip tool-use / tool-result blocks; keep only human text + assistant final text blocks; pair consecutive user→assistant completions into `NormalizedTurn`s.
  5. Derive `repoKey` via cached `git remote get-url origin` on session `cwd` (cached in memory with TTL so git isn't spawned repeatedly).

---

## 4. Planned File Map

```text
packages/domain/src/working-memory/
  ids.ts
  turn.ts
  memory.ts
  patch.ts
  reducer.ts
  reducer.test.ts

packages/daemon/src/
  config.ts
  db/
    schema.sql
    queries/
      cursors.sql
      threads.sql
      turns.sql
      memory.sql
      outbox.sql
    client.ts
  adapters/
    types.ts
    repo-key.ts
    t3code.ts
    claude-code.ts
    manager.ts
  __fixtures__/
    t3-statev2.fixture.ts
    claude-session.jsonl
  adapters/t3code.test.ts
  adapters/claude-code.test.ts
  adapters/dedup.test.ts
```

---

## 5. Verification & Acceptance Criteria

- [ ] `packages/domain` unit tests cover `applyMemoryPatch` invariants (`editedByHuman` lock, `confirmed` vs `proposed`, `stateVersion`, item caps, `normalizeRepoKey` SSH/HTTPS variants).
- [ ] T3 Code adapter test builds a synthetic `statev2.sqlite` with WAL enabled, verifies:
  - multi-model runs inside one `thread_id` stay under one `canonicalThreadId`,
  - `streaming = 1` messages are skipped until `streaming = 0`,
  - subagent `child_thread_id` rows are excluded,
  - restarts resume cleanly from `cursors` without duplicating turns.
- [ ] Claude Code adapter test verifies byte-offset partial-line safety, tool-output stripping, sidechain exclusion, anti-recursion sentinel filtering, and zero duplicate ingestion when a `sessionId` is claimed by T3 Code.
- [ ] `bun run verify` passes 100% cleanly (`oxlint`, `oxfmt --check .`, `env:check`, `build`, `check-types`, `test`).
