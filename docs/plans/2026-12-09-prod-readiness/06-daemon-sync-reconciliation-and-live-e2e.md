# 06 — Daemon sync reconciliation, refresh ack, pipeline wiring, and live Convex E2E check

| Field                  | Value                                                                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `06`                                                                                                                                                              |
| **Priority**           | `P0`                                                                                                                                                              |
| **Wave**               | `Wave 2`                                                                                                                                                          |
| **Risk**               | 🟡 Medium                                                                                                                                                         |
| **Depends on**         | `01`, `03`, `04`                                                                                                                                                  |
| **Blocks**             | `09`, `10`                                                                                                                                                        |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                                                   |
| **Workers**            | `Sonnet medium` (sync client/worker, SQLite cache columns, CLI wiring) + `Haiku high` (test fixtures) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `fix/daemon-sync-reconciliation-and-ack`                                                                                                                          |

## Problem & evidence

Following Issues `01`, `03`, and `04`, the daemon sync worker and CLI pipeline must consume the hardened contracts:

1. **Refresh ack never called.** `packages/daemon/src/sync/client.ts` only exposes `sync()` and `pendingRefreshes()`. When `onRefreshRequested(id)` runs and produces no patch (`no_turns` or 0 ops), `worker.ts` never calls `POST /api/ack-refresh`, leaving `refreshRequestedAt` stuck.
2. **Human removals & human-edited briefs ignored locally.** `worker.ts:mergeHumanEdits` only merges `humanEditedItems`; it ignores `humanRemovedItemIds` and `humanBrief`, and `cli.ts:buildPipeline` does not pass `initialLookbackMs` to adapters.
3. **Inaccurate `knownStateVersion`.** `packages/daemon/src/sync/worker.ts:162` computes `Math.max(0, (cached?.state_version ?? 0) - 1)` instead of persisting the last Convex `stateVersion` acknowledged by sync.
4. **Live Convex deployment unverified.** Nothing has been verified end-to-end against a real Convex deployment (`@notekeeper/domain` bundling in Convex, real `.convex.site` HTTP routes, and `notekeeper init` → `notekeeper up`).

**Verified on HEAD (`6cab5d8`):**

- `packages/daemon/src/sync/client.ts:25-30` (`SyncResponseSchema`) and `packages/daemon/src/sync/client.ts:59-62` (`SyncClient`): omits `humanRemovedItemIds`, `humanBrief`, and `ackRefresh()`.
- `packages/daemon/src/sync/worker.ts:140-198` (`buildRequest`, `mergeHumanEdits`) and `packages/daemon/src/sync/worker.ts:277-299` (`checkRefreshes`): omits `thread.archived`, computes `knownStateVersion` heuristically, only merges `humanEditedItems`, and ignores refresh outcome.
- `packages/daemon/src/cli.ts:52-86` (`buildPipeline`): does not pass `initialLookbackMs` from `config.cadence.initialLookbackDays`, and `onRefreshRequested` returns `void`.
- `packages/daemon/src/db/schema.sql:42-47` (`memory_cache`): stores `state_json`, `state_version`, `updated_at` only (no `last_synced_version` or `brief_edited_by_human`).

**Concrete failure:** Removing an item in the Web App leaves it in local `memory_cache`; editing the brief in the Web App lets local `memory_cache.brief` drift; requesting refresh on an idle thread loops every 15s.

## Objective & scope

**Goal:** Wire full bidirectional reconciliation (`humanEditedItems`, `humanRemovedItemIds`, `humanBrief`, `last_synced_version`), call `ackRefresh` on no-patch refreshes, forward `archived` + `initialLookbackDays` in `cli.ts`, and verify live against a real Convex deployment.

**In scope:**

- Add `last_synced_version INTEGER NOT NULL DEFAULT 0` and `brief_edited_by_human INTEGER NOT NULL DEFAULT 0` to `memory_cache` in `schema.sql` with idempotent `PRAGMA table_info(memory_cache)` `ALTER TABLE` upgrades in `db/client.ts:migrate()`.
- Update `sync/client.ts`: extend `SyncResponseSchema` with `humanRemovedItemIds: z.array(z.string()).default([])` and `humanBrief: z.object({ brief: z.string(), editedByHuman: z.literal(true) }).nullable().default(null)`, add `archived?: boolean` on `SyncThreadMeta`, and add `ackRefresh(canonicalThreadId: string, machineId: string): Promise<boolean>` calling `POST /api/ack-refresh`.
- Update `sync/worker.ts`: send `knownStateVersion: cached?.last_synced_version ?? 0` and `archived: thread.archived === 1`; reconcile `humanRemovedItemIds`, `humanEditedItems`, `humanBrief`, and `last_synced_version` in `mergeHumanEdits`; update `onRefreshRequested` to return `{ enqueuedPatch: boolean } | void` and call `client.ackRefresh(id, machineId)` when `enqueuedPatch === false`.
- Update `cli.ts:buildPipeline` to pass `initialLookbackMs` (from `config.cadence.initialLookbackDays`) to both adapters and return `{ enqueuedPatch: outcome.status === "succeeded" && outcome.appliedOps > 0 }` from `onRefreshRequested`.
- Run live Convex E2E check (`npx convex dev --once` + HTTP endpoint smoke check) if a logged-in Convex session is present, without modifying `packages/convex-api/` files (keeping Wave 2 disjoint from Issue `05`).

**Out of scope:**

- Editing `packages/daemon/src/extractor/scheduler.ts` or `prompt.ts` (Convex enforces `briefEditedByHuman` server-side; `memory_cache.brief_edited_by_human` is persisted here for follow-up local prompt hints).
- Committing `_generated/api.d.ts` changes (owned by Issues `04`/`05` in `packages/convex-api`).

## Solution design

### Files to touch

| Action | Path                                        | Responsibility                                                                                     |
| ------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Modify | `packages/daemon/src/db/schema.sql`         | Add `last_synced_version` and `brief_edited_by_human` columns on `memory_cache`                    |
| Modify | `packages/daemon/src/db/queries/memory.sql` | Select/upsert `last_synced_version` and `brief_edited_by_human` with `COALESCE` preservation       |
| Modify | `packages/daemon/src/db/client.ts`          | Add idempotent `ALTER TABLE` migration in `migrate()`; update `MemoryCacheRow` and `db.memory.put` |
| Modify | `packages/daemon/src/db/client.test.ts`     | Test legacy 4-column `memory_cache` migration and `COALESCE` preservation                          |
| Modify | `packages/daemon/src/sync/client.ts`        | Extend `SyncResponseSchema`, `SyncThreadMeta.archived`, add `ackRefresh()`                         |
| Modify | `packages/daemon/src/sync/worker.ts`        | Reconcile removals/brief, persist `last_synced_version`, call `ackRefresh`, send `archived`        |
| Modify | `packages/daemon/src/sync/worker.test.ts`   | Test removals, brief sync, `ackRefresh`, `knownStateVersion`, and `archived`                       |
| Modify | `packages/daemon/src/cli.ts`                | Wire `initialLookbackDays` to adapters and `{ enqueuedPatch }` in `onRefreshRequested`             |

### Contracts, interfaces and options

```sql
-- packages/daemon/src/db/queries/memory.sql (putMemoryCache, strict `:param` binding)
INSERT INTO memory_cache (canonical_thread_id, state_json, state_version, last_synced_version, brief_edited_by_human, updated_at)
VALUES (:canonical_thread_id, :state_json, :state_version, COALESCE(:last_synced_version, 0), COALESCE(:brief_edited_by_human, 0), :updated_at)
ON CONFLICT (canonical_thread_id) DO UPDATE SET
  state_json = excluded.state_json,
  state_version = excluded.state_version,
  last_synced_version = COALESCE(:last_synced_version, memory_cache.last_synced_version),
  brief_edited_by_human = COALESCE(:brief_edited_by_human, memory_cache.brief_edited_by_human),
  updated_at = excluded.updated_at;
```

- Separate `PutMemoryCacheInput` from `MemoryCacheRow` in `packages/daemon/src/db/client.ts`: `MemoryCacheRow` requires `last_synced_version: number` and `brief_edited_by_human: number` (returned by `db.memory.get`), whereas `PutMemoryCacheInput` makes `updated_at?`, `last_synced_version?`, and `brief_edited_by_human?` optional (passed as `?? null` to SQL so `scheduler.ts` preserves existing values).
- In `cli.ts:buildPipeline`: compute `const initialLookbackMs = config.cadence.initialLookbackDays !== undefined ? config.cadence.initialLookbackDays * 86_400_000 : undefined;` (preserving `0`!) and pass `{ userdataDir, initialLookbackMs }` / `{ configDir, initialLookbackMs }` to both adapters. (`cli.ts:60` already passes `cadence: config.cadence`, forwarding `maxConcurrent` from Issue `03` automatically.)
- `mergeHumanEdits(canonicalThreadId, response)` runs inside `sendRow`'s transaction on EVERY 200 sync response:
  1. Loads `row = db.memory.get(canonicalThreadId)`.
  2. If `row === null` and `response.humanEditedItems.length === 0 && response.humanRemovedItemIds.length === 0 && response.humanBrief === null`, returns without creating a synthetic row.
  3. Starts from `state = row ? JSON.parse(row.state_json) : emptyWorkingMemory(canonicalThreadId, now())` and `let changed = false`.
  4. Removes any item whose `id` is in `response.humanRemovedItemIds` (setting `changed = true` only when `items.length` actually shrinks); merges `response.humanEditedItems` with `editedByHuman: true` (setting `changed = true` only when inserted or `JSON.stringify` differs); if `response.humanBrief !== null && response.humanBrief.brief !== state.brief`, sets `brief = response.humanBrief.brief`, `briefEdited = 1`, and `changed = true`.
  5. Computes `nextSyncedVersion = Math.max(row?.last_synced_version ?? 0, response.stateVersion)`.
  6. If `changed === true`: sets `nextVersion = Math.max((row?.state_version ?? 0) + 1, response.stateVersion)` and calls `db.memory.put({ canonical_thread_id, state_json: JSON.stringify({ ...state, brief, items, stateVersion: nextVersion, updatedAt: at }), state_version: nextVersion, last_synced_version: nextSyncedVersion, brief_edited_by_human: briefEdited ?? (row?.brief_edited_by_human ?? 0), updated_at: at })`.
  7. If `changed === false` and `row !== null && nextSyncedVersion > row.last_synced_version`: calls `db.memory.put({ ...row, last_synced_version: nextSyncedVersion })` without bumping `state_version`.
- Inside `checkRefreshes()`: wrap `await client.ackRefresh(id, machineId)` inside the per-thread `try/catch`; if `ackRefresh` throws a `401` `SyncError`, pause sync (`paused = true`), else log warning and continue remaining threads.

### Edge cases

| Case                                                                  | Expected behavior                                                                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Legacy `notekeeper.sqlite` with 4-column `memory_cache`               | `db.migrate()` runs `PRAGMA table_info(memory_cache)` and executes `ALTER TABLE` only for missing columns      |
| `onRefreshRequested` returns `{ enqueuedPatch: false }`               | `checkRefreshes()` calls `await client.ackRefresh(id, machineId)` so Convex clears `refreshRequestedAt`        |
| `onRefreshRequested` returns `{ enqueuedPatch: true }` or `undefined` | `checkRefreshes()` does NOT call `ackRefresh` (the enqueued patch push clears `refreshRequestedAt`)            |
| `onRefreshRequested` throws an error                                  | Worker logs warning, does NOT call `ackRefresh` (so refresh retries on next poll), and continues loop          |
| `response.humanRemovedItemIds` contains an id not present locally     | No-op for that id; `last_synced_version` still advances to `response.stateVersion`                             |
| `response.humanBrief` differs from local `state.brief`                | Updates `state.brief`, sets `brief_edited_by_human = 1`, bumps `state_version`, advances `last_synced_version` |

### Existing code to reuse

- `packages/daemon/src/sync/client.ts:69-101` (`call`): reuse directly for `ackRefresh` with `z.object({ cleared: z.boolean() })`.
- `packages/daemon/src/sync/worker.ts:167-198` (`mergeHumanEdits`): extend in place inside the existing `db.raw.transaction(...)`.
- `packages/daemon/src/sync/worker.test.ts:22-45` (`ok`, `item`, `patch`): extend `ok()` helper with `removedIds` and `humanBrief`.

## Decisions

| Decision                             | Chosen                                                                                                                                        | Rejected                                                         | Owner         | Status  |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------- | ------- |
| Backwards-compatible `db.memory.put` | Optional `last_synced_version` & `brief_edited_by_human` preserved via `COALESCE`                                                             | Requiring every caller (`scheduler.ts`) to pass new columns      | agent-default | settled |
| Live Convex E2E run inside execution | Verify live `npx convex dev --once` + `.convex.site` routes if logged-in Convex session exists; otherwise note in PR `Not verified` for owner | Blocking PR creation on interactive browser login in headless CI | agent-default | settled |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Add `memory_cache` sync columns with safe SQLite migration (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/db/schema.sql:1-73`, `packages/daemon/src/db/queries/memory.sql:1-27`, `packages/daemon/src/db/client.ts:50-261`, `packages/daemon/src/db/client.test.ts:1-80`
- **TDD first:** Add a test in `client.test.ts` creating the legacy 4-column `memory_cache` table, inserting a row, calling `db.migrate()`, verifying `db.memory.get(id)` returns `last_synced_version: 0` and `brief_edited_by_human: 0`, and asserting `db.memory.put` without those fields preserves previously stored values. Confirm failure before edits.
- **Edit:** Update `schema.sql`, `queries/memory.sql` (exact `COALESCE` SQL above), and `client.ts`.
- **Check:** `bun run build --filter='@notekeeper/*' && bun test packages/daemon/src/db/client.test.ts` → exit `0`.
- **Stop & escalate if:** `db.memory.put` breaks any existing test in `packages/daemon/src/extractor/scheduler.test.ts`.

### U2 — Wire sync client/worker reconciliation, `ackRefresh`, and `cli.ts` (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/sync/client.ts:1-115`, `packages/daemon/src/sync/worker.ts:1-340`, `packages/daemon/src/sync/worker.test.ts:1-258`, `packages/daemon/src/cli.ts:1-125`, `packages/daemon/src/cli.test.ts:1-193`, `packages/daemon/src/extractor/scheduler.ts:29-40`, `packages/domain/src/working-memory/memory.ts:44-63`
- **TDD first:** Add failing tests in `worker.test.ts` for: (1) `humanRemovedItemIds: ["d1"]` removes `"d1"` from local `memory_cache` and bumps `state_version`; (2) `humanBrief: { brief: "Edited", editedByHuman: true }` updates local `memory_cache` brief and sets `brief_edited_by_human: 1`; (3) `checkRefreshes()` calls `POST /api/ack-refresh` when `onRefreshRequested` returns `{ enqueuedPatch: false }`, skips it on `{ enqueuedPatch: true }` or throw, and logs/continues if `ackRefresh` fails; (4) `knownStateVersion` sends persisted `last_synced_version` and `threadMeta.archived` reflects `thread.archived === 1`.
- **Edit:** Update `sync/client.ts`, `sync/worker.ts`, and `cli.ts`.
- **Check:** `bun run build --filter='@notekeeper/*' && bun test packages/daemon/src/sync/worker.test.ts packages/daemon/src/cli.test.ts` → exit `0`.
- **Stop & escalate if:** `SyncResponse` shape in `packages/convex-api/convex/patches.ts` differs from Issue `04`'s contract.

### U3 — Run full verification & optional live Convex smoke check (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/cli/init.ts:48-147`
- **TDD first:** Run `bun run verify` and confirm green.
- **Edit:** Check non-interactively whether Convex auth exists (`test -f ~/.convex/config.json` or `CONVEX_DEPLOY_KEY` set) AND `~/.config/notekeeper/config.json` has `convexSiteUrl`/`token`. If absent, skip live network step and record in PR `Not verified`. If present, run `bun run build --filter=@notekeeper/domain && npx --prefix packages/convex-api convex dev --once`, verify `curl` against `${convexSiteUrl}/api/pending-refreshes?machineId=smoke` and `POST ${convexSiteUrl}/api/ack-refresh`, then run `git checkout -- packages/convex-api` so no untracked/generated files leak into this PR.
- **Check:** `bun run verify` → exit `0`.
- **Stop & escalate if:** `npx convex dev --once` fails to bundle `@notekeeper/domain/working-memory` (escalate with exact Convex bundler error).

## Acceptance criteria

- [ ] **AC1** Local `memory_cache` migrates cleanly on existing SQLite DBs and tracks `last_synced_version` and `brief_edited_by_human`.
- [ ] **AC2** `OutboxSyncWorker` removes `humanRemovedItemIds`, applies `humanBrief`, updates `last_synced_version`, and forwards `threadMeta.archived`.
- [ ] **AC3** `OutboxSyncWorker.checkRefreshes()` calls `POST /api/ack-refresh` when `onRefreshRequested` returns `{ enqueuedPatch: false }` and skips it on `{ enqueuedPatch: true }` or thrown error.
- [ ] **AC4** `cli.ts` wires `initialLookbackDays` and `maxConcurrent` from `config.json` and passes `bun run verify`.

## Verification

Run from repo root:

```sh
bun run build --filter='@notekeeper/*'
bun test packages/daemon/src/db/client.test.ts packages/daemon/src/sync/worker.test.ts packages/daemon/src/cli.test.ts
bun run verify
```

- **Before fix:** `worker.test.ts` fails on `humanRemovedItemIds`, `humanBrief`, and `POST /api/ack-refresh`.
- **After fix:** All unit tests and `bun run verify` exit `0`.

## Risks & gotchas

- **Convex workspace bundling:** Convex bundles imports from `packages/convex-api/convex/*` using its own esbuild pipeline; verify during U3's live check that `@notekeeper/domain/working-memory` resolves cleanly.
