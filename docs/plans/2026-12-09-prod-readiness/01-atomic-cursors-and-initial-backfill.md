# 01 — Atomic cursor commits, bounded initial backfill, and T3 archived state

| Field                  | Value                                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `01`                                                                                                                                      |
| **Priority**           | `P0`                                                                                                                                      |
| **Wave**               | `Wave 1`                                                                                                                                  |
| **Risk**               | 🟡 Medium                                                                                                                                 |
| **Depends on**         | `None`                                                                                                                                    |
| **Blocks**             | `06`                                                                                                                                      |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                           |
| **Workers**            | `Sonnet medium` (logic/contracts/tests) + `Haiku high` (adapter test updates) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `fix/atomic-cursors-and-backfill`                                                                                                         |

## Problem & evidence

Three ingestion gaps make first-run and crash recovery unsafe on a real developer machine:

1. **Cursor advances before turns are persisted.** Both source adapters call `ctx.db.cursors.upsert(...)` inside `adapter.ingest(ctx)` before `manager.ts` persists threads and turns. If `persist()` fails or the process crashes between `ingest()` and `persist()`, the cursor is already advanced and the turn batch is permanently lost.
2. **Unbounded initial backfill.** When no cursor exists yet, `t3code.ts` queries from `since = ""` and `claude-code.ts` reads every `.jsonl` file from byte `0`, ingesting months of historical sessions on first startup.
3. **Archived state dropped.** T3 Code tracks `archived_at` on threads, but `t3code.ts` never reads it and `manager.ts` hardcodes `archived: 0`.

**Verified on HEAD (`6cab5d8`):**

- `packages/daemon/src/adapters/t3code.ts:315-325` (`createT3CodeAdapter`): writes cursor via `ctx.db.cursors.upsert(...)` inside `ingest()`.
- `packages/daemon/src/adapters/claude-code.ts:147-156` and `packages/daemon/src/adapters/claude-code.ts:286` (`finish`): writes cursor via `ctx.db.cursors.upsert(...)` inside `ingestFile()`.
- `packages/daemon/src/adapters/manager.ts:71-83` (`persist`) and `packages/daemon/src/adapters/manager.ts:95-96` (`runPass`): persists threads and turns in a transaction only after `adapter.ingest(ctx)` returns; line `165` hardcodes `archived: 0`.
- `packages/daemon/src/__fixtures__/t3-statev2.fixture.ts:19-32`: confirms `orchestration_v2_projection_threads` has column `archived_at TEXT`.

**Concrete failure:** If SQLite write fails in `persist()` (e.g. disk full, trigger error, SIGKILL), the next run skips the lost turns forever because `cursors` already moved forward. On a real machine with 100+ historical threads, first `notekeeper up` ingests the entire history into `turns_buffer`.

## Objective & scope

**Goal:** Commit threads, turns, and cursor updates inside a single atomic SQLite transaction in `manager.ts`, bound first-run ingestion to a configurable lookback window (default 7 days), and propagate T3 Code's `archived_at` flag into `ThreadMeta`.

**In scope:**

- Add `CursorUpdate`, `DEFAULT_INITIAL_LOOKBACK_MS`, `cursors: CursorUpdate[]` on `IngestResult`, and `archived?: boolean` on `ThreadMeta` in `packages/daemon/src/adapters/types.ts`.
- Refactor `t3code.ts` and `claude-code.ts` to push cursor updates into `result.cursors` instead of calling `ctx.db.cursors.upsert(...)` during `ingest()`.
- Update `manager.ts:persist` to upsert `threads`, insert `turns`, and upsert `result.cursors` inside one `db.raw.transaction(...)`, mapping `archived: meta.archived ? 1 : 0`.
- Add `initialLookbackMs?: number` (default `7 * 24 * 60 * 60 * 1000`, `<= 0` = unlimited) and `now?: () => number` options to both adapters.

**Out of scope:**

- Global extraction concurrency limits (Issue `03`).
- Syncing `archived` over HTTP to Convex (Issues `04`, `06`).
- CLI flag wiring for `--backfill` (Issue `09`).

## Solution design

### Files to touch

| Action | Path                                               | Responsibility                                                                                                              |
| ------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Modify | `packages/daemon/src/adapters/types.ts`            | Add `CursorUpdate`, `DEFAULT_INITIAL_LOOKBACK_MS`, `IngestResult.cursors`, `ThreadMeta.archived`                            |
| Modify | `packages/daemon/src/adapters/t3code.ts`           | Emit cursor in `result.cursors`, read `t.archived_at`, apply `initialLookbackMs` on empty cursor                            |
| Modify | `packages/daemon/src/adapters/claude-code.ts`      | Emit cursors in `result.cursors`, skip files older than `now() - initialLookbackMs` on empty cursor                         |
| Modify | `packages/daemon/src/adapters/manager.ts`          | Commit `threads`, `turns`, and `result.cursors` in one transaction; persist `archived`                                      |
| Modify | `packages/daemon/src/adapters/manager.test.ts`     | Update mock adapters with `cursors: []`; add rollback and `archived` tests                                                  |
| Modify | `packages/daemon/src/adapters/t3code.test.ts`      | Persist `result.cursors` in `buffer()`, pass `initialLookbackMs: 0` in historical tests, add lookback & `archived_at` tests |
| Modify | `packages/daemon/src/adapters/claude-code.test.ts` | Persist `result.cursors` in helper, add `initialLookbackMs` test                                                            |

### Contracts, interfaces and options

```ts
// packages/daemon/src/adapters/types.ts
import type { CursorRow, NotekeeperDb } from "../db/client";

export const DEFAULT_INITIAL_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
export type CursorUpdate = Omit<CursorRow, "updated_at"> & { updated_at?: number };

export interface IngestResult {
  turns: NormalizedTurn[];
  threads: ThreadMeta[];
  cursors: CursorUpdate[];
}

export interface ThreadMeta {
  canonicalThreadId: string;
  source: NormalizedTurn["source"];
  nativeId: string;
  repoKey: string;
  workspacePath: string | null;
  branch: string | null;
  title: string;
  lastTurnAt: number;
  archived?: boolean;
}
```

- Clamp lookback in both adapters: `const initialLookbackMs = Math.max(0, options.initialLookbackMs ?? DEFAULT_INITIAL_LOOKBACK_MS);` and `const now = options.now ?? Date.now;`.
- `t3code.ts`:
  - When `cursor === null && initialLookbackMs > 0`, compute `since = new Date(now() - initialLookbackMs).toISOString()` (compared against `MAX(MAX(m.updated_at), COALESCE(r.completed_at, '')) >= $since` in the existing query at lines `216-233`).
  - Select `t.archived_at AS archived_at` in `threadStmt` and set `archived: Boolean(info.archived_at)` on `ThreadMeta`.
  - Push cursor to `result.cursors` whenever `maxUpdated !== since` OR when `cursor === null && initialLookbackMs > 0` (emitting `{ source: SOURCE, cursor_key: CURSOR_KEY, file_path: dbPath, byte_offset: 0, last_timestamp: maxUpdated, last_id: maxRunId, mtime_ms: 0 }`).
- `claude-code.ts`:
  - Replace `ctx.db.cursors.upsert(...)` in `save(...)` with `result.cursors.push(...)`.
  - When `cursor === null && initialLookbackMs > 0` and `statMtime(path) < now() - initialLookbackMs`, read `size` via `fstatSync`, skip parsing, and push `{ source: SOURCE, cursor_key: path, file_path: path, byte_offset: size, last_timestamp: null, last_id: null, mtime_ms: Math.floor(mtimeMs) }`. If a file disappears between `listSessionFiles` and open (`ENOENT`), existing per-file `try/catch` in `ingest` (`claude-code.ts:294-300`) handles it cleanly.
- Verified: only `t3code.ts`, `claude-code.ts`, and `manager.test.ts` construct `IngestResult` in the repo (`dedup.test.ts` calls adapters directly and may need `initialLookbackMs: 0` if fixture dates are > 7 days old).
- `db.cursors.upsert` already defaults `updated_at: row.updated_at ?? now()` (`packages/daemon/src/db/client.ts:204`), so `manager.ts:persist` passes each `CursorUpdate` directly to `db.cursors.upsert(c)`.
- `archived` reflects T3 Code's `archived_at` whenever turns for a thread are ingested (updating dormant threads with 0 new turns is out of scope; Issues `05`/`08` provide UI archive toggling).

### Edge cases

| Case                                                                                                                          | Expected behavior                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `persist()` throws mid-transaction (simulated via SQLite `BEFORE INSERT ON turns_buffer` `RAISE(ABORT, 'disk full')` trigger) | SQLite rolls back threads, turns, and all `result.cursors`; `cursors` table stays at prior value |
| Adapter returns `cursors` with 0 turns (skipped internal session or old file)                                                 | `persist()` still commits `result.cursors` in the transaction                                    |
| `initialLookbackMs <= 0` (zero or negative)                                                                                   | Clamped to `0`; performs full unbounded scan (`since = ""`, reads all `.jsonl` from byte `0`)    |
| Existing cursor already in SQLite                                                                                             | `initialLookbackMs` ignored; adapter resumes strictly from persisted cursor                      |
| `t.archived_at` is `NULL`, `""`, or ISO timestamp                                                                             | `Boolean(info.archived_at)` maps `NULL`/`""` -> `false` (`0`), timestamp -> `true` (`1`)         |

### Existing code to reuse

- `packages/daemon/src/db/client.ts:11-20` (`CursorRow`) and `packages/daemon/src/db/client.ts:136-139` (`db.cursors`): exact cursor column contract (`source`, `cursor_key`, `file_path`, `byte_offset`, `last_timestamp`, `last_id`, `mtime_ms`, `updated_at`).
- `packages/daemon/src/adapters/manager.ts:71-83` (`persist`): existing `db.raw.transaction(...)` wrapper.
- `packages/daemon/src/adapters/t3code.test.ts:28-55` (`buffer`): test helper mirroring manager persistence.

## Decisions

| Decision                          | Chosen                                                                               | Rejected                                            | Owner         | Status       |
| --------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------- | ------------- | ------------ |
| Default first-run lookback window | `7` days (`DEFAULT_INITIAL_LOOKBACK_MS`) when cursor is missing; `0` disables        | Unbounded scan on first run (causes backfill storm) | agent-default | review-in-PR |
| Cursor commit location            | Returned in `IngestResult.cursors` and committed in `manager.ts:persist` transaction | Passing a transaction handle into adapters          | agent-default | settled      |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Update adapter contract & atomic manager persistence (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/db/client.ts:11-25`, `packages/daemon/src/db/client.ts:132-145`, `packages/daemon/src/adapters/types.ts:1-41`, `packages/daemon/src/adapters/manager.ts:1-185`, `packages/daemon/src/adapters/manager.test.ts:1-302`
- **TDD first:** In `manager.test.ts`, add a test installing `CREATE TRIGGER fail_turns BEFORE INSERT ON turns_buffer BEGIN SELECT RAISE(ABORT, 'disk full'); END`, returning 1 thread, 1 turn, and 1 cursor in `IngestResult.cursors`, running `manager.runOnce()`, and asserting `db.cursors.get(...)` is `null`; also assert `meta.archived: true` persists `archived: 1`. Confirm failure before editing.
- **Edit:** Update `types.ts` and `manager.ts` (`persist` + `toThreadRow`), and add `cursors: []` to mock adapter returns in `manager.test.ts`.
- **Check:** `bun run build --filter=@notekeeper/domain --filter=@notekeeper/application && bun test packages/daemon/src/adapters/manager.test.ts` → exit `0`.
- **Stop & escalate if:** `manager.ts:persist` does not use `db.raw.transaction` or `db.cursors.upsert` signature differs from `packages/daemon/src/db/client.ts:138`.

### U2 — Refactor T3 Code & Claude Code adapters (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/adapters/t3code.ts:1-360`, `packages/daemon/src/adapters/claude-code.ts:1-339`, `packages/daemon/src/__fixtures__/t3-statev2.fixture.ts:1-90`, `packages/daemon/src/adapters/t3code.test.ts:1-352`, `packages/daemon/src/adapters/claude-code.test.ts:1-214`
- **TDD first:** Add failing tests in `t3code.test.ts` and `claude-code.test.ts` asserting: (a) `adapter.ingest(ctx)` does NOT write `db.cursors` directly and emits entries in `result.cursors`; (b) with `initialLookbackMs: 7 * 86_400_000` and fixed `now`, runs/files older than 7 days are skipped (emitting an anchor cursor) while recent ones are ingested; (c) T3 thread with `archived_at` set produces `archived: true`.
- **Edit:** Refactor `t3code.ts` and `claude-code.ts` per `## Solution design`.
- **Check:** `bun test packages/daemon/src/adapters/t3code.test.ts packages/daemon/src/adapters/claude-code.test.ts` → exit `0`.
- **Stop & escalate if:** `orchestration_v2_projection_threads` in `t3-statev2.fixture.ts` lacks `archived_at`, or `claude-code.ts` reads a cursor written earlier in the same `ingest()` pass across two files.

### U3 — Update existing adapter test helpers & verify suite (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `packages/daemon/src/adapters/t3code.test.ts:1-352`, `packages/daemon/src/adapters/claude-code.test.ts:1-214`, `packages/daemon/src/adapters/dedup.test.ts:1-57`
- **TDD first:** Run `bun test packages/daemon/src/adapters/` to identify any historical-date (`2026-02-01`) or direct-cursor tests failing after U2.
- **Edit:** Update helpers in `t3code.test.ts` and `claude-code.test.ts` (plus `dedup.test.ts` if its fixture dates are > 7 days old) to commit `result.cursors` and pass `initialLookbackMs: 0` where historical fixture dates are intentional.
- **Check:** `bun test packages/daemon/src/adapters/ && bun run verify` → exit `0`.
- **Stop & escalate if:** any failure points to a logic bug in `t3code.ts` or `claude-code.ts` rather than fixture date/helper setup.

## Acceptance criteria

- [ ] **AC1** Calling `t3code` or `claude-code` `adapter.ingest(ctx)` never writes directly to `ctx.db.cursors`; all cursor updates are returned in `IngestResult.cursors`.
- [ ] **AC2** `manager.ts:persist` commits threads, turns, and `result.cursors` in one SQLite transaction; any failure leaves `cursors` unchanged.
- [ ] **AC3** On an empty cursor with default options, runs/files older than 7 days are not ingested into `turns_buffer` (an anchor cursor is emitted instead), while `initialLookbackMs: 0` ingests full history.
- [ ] **AC4** T3 Code threads with non-null `archived_at` persist `archived = 1` in local SQLite `threads`.

## Verification

Run from repo root:

```sh
bun install
bun run build --filter=@notekeeper/domain --filter=@notekeeper/application
bun test packages/daemon/src/adapters/
bun run verify
```

- **Before fix:** Rollback test fails because `IngestResult` lacks `cursors` and adapters mutate `db.cursors` before `persist()`.
- **After fix:** All adapter tests and `bun run verify` exit `0`.

## Risks & gotchas

- **Existing fixture timestamps:** `t3code.test.ts` uses `2026-02-01` timestamps and `claude-code.test.ts` creates temp files with current `mtime`. Pass `initialLookbackMs: 0` in historical T3 fixture tests and use `utimesSync` for old-file Claude Code lookback tests.
