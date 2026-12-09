# 04 — Convex sync contract hardening: refresh ack, human-edit/delete propagation, and deploy scripts

| Field                  | Value                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `04`                                                                                                                                              |
| **Priority**           | `P0`                                                                                                                                              |
| **Wave**               | `Wave 1`                                                                                                                                          |
| **Risk**               | 🟡 Medium                                                                                                                                         |
| **Depends on**         | `None`                                                                                                                                            |
| **Blocks**             | `05`, `06`, `10`                                                                                                                                  |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                                   |
| **Workers**            | `Sonnet medium` (Convex schema/mutations/HTTP/tests) + `Haiku high` (package scripts) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `fix/convex-sync-contract-hardening`                                                                                                              |

## Problem & evidence

Three sync-protocol defects exist in `@notekeeper/convex-api`:

1. **Infinite refresh loop on no-op refresh.** `threads.requestRefresh` sets `refreshRequestedAt = Date.now()`, and `patches.applyFromDaemonCore` is the only place that clears it (`refreshRequestedAt: undefined`). When the daemon handles a refresh for a thread with no new turns (`no_turns`) or 0 applied ops, no patch is pushed, so `refreshRequestedAt` stays set forever and the daemon re-polls and re-triggers it every 15s.
2. **Human deletions and human-edited briefs are not returned to the daemon.** `store.ts:applyPatchToThread` physically deletes removed rows from `memoryItems`, and `SyncResult` returns only `humanEditedItems`. As a result, the daemon's local `memory_cache` never learns that a human removed an item or edited the brief (`briefEditedByHuman`).
3. **Missing Convex production deploy/codegen scripts and `archived` sync field.** `packages/convex-api/package.json` only has `dev` and `dev:setup` (no `deploy` or `codegen`), and `ThreadMetaSchema` omits `archived`.

**Verified on HEAD (`6cab5d8`):**

- `packages/convex-api/convex/threads.ts:53-71` (`requestRefresh`, `pendingRefreshIds`): sets and queries `refreshRequestedAt > 0`; no `ackRefresh` mutation exists.
- `packages/convex-api/convex/patches.ts:112-114` and `packages/convex-api/convex/patches.ts:156-160` (`applyFromDaemonCore`): only clears `refreshRequestedAt` on patch push; returns `{ status, stateVersion, humanEditedItems }` only.
- `packages/convex-api/convex/store.ts:48-55` (`humanEditedItemsSince`) and `packages/convex-api/convex/store.ts:131-142` (`applyPatchToThread`): deletes removed items with `ctx.db.delete(row._id)` and sets `briefEditedByHuman: true` on `threads`.
- `packages/convex-api/convex/http.ts:18-52`: exposes only `POST /api/sync` and `GET /api/pending-refreshes`.
- `packages/convex-api/src/syncContract.ts:8-19` (`ThreadMetaSchema`): lacks `archived`.
- `packages/convex-api/package.json:6-11`: lacks `deploy` and `codegen` scripts.

**Concrete failure:** Clicking Refresh on an up-to-date thread spins forever; dismissing a decision in the Web App leaves it in the daemon's local cache; deploying prod requires ad-hoc CLI commands.

## Objective & scope

**Goal:** Add `POST /api/ack-refresh` to clear `refreshRequestedAt`, return `humanRemovedItemIds` and `humanBrief` in `SyncResult` for full bidirectional reconciliation, accept optional `archived` in `ThreadMeta`, and add `deploy`/`codegen` scripts.

**In scope:**

- Add `POST /api/ack-refresh` HTTP route (`{ canonicalThreadId, machineId }`) + `threads.ackRefreshInternal` internal mutation that clears `refreshRequestedAt` when the thread belongs to `machineId`.
- Add optional `stateVersion: v.optional(v.number())` to `memoryPatches` and optional `briefEditedAtVersion: v.optional(v.number())` to `threads` in `schema.ts`.
- Persist `stateVersion: outcome.stateVersion` on human `memoryPatches` inserts in `memory.ts` and `briefEditedAtVersion: next.stateVersion` on human `set_brief` in `store.ts`.
- Export `humanRemovedItemIdsSince(ctx, canonicalThreadId, knownStateVersion)` and `humanBriefSince(thread, knownStateVersion)` in `store.ts` and return them in `SyncResult` (both applied and duplicate branches) in `patches.ts`.
- Accept optional `archived: v.optional(v.boolean())` in `syncArgs.threadMeta` and `ThreadMetaSchema`; update `threads.archived` only when provided.
- Add `"deploy": "convex deploy"` and `"codegen": "convex codegen"` to `packages/convex-api/package.json`.

**Out of scope:**

- Denormalized counts, item search, `threads.setArchived`, `devices.list` (Issue `05`).
- Daemon client/worker consumption of the new fields (Issue `06`).

## Solution design

### Files to touch

| Action | Path                                        | Responsibility                                                                                              |
| ------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Modify | `packages/convex-api/convex/schema.ts`      | Add optional `briefEditedAtVersion` on `threads` and optional `stateVersion` on `memoryPatches`             |
| Modify | `packages/convex-api/convex/store.ts`       | Record `briefEditedAtVersion` on human `set_brief`; export `humanRemovedItemIdsSince` and `humanBriefSince` |
| Modify | `packages/convex-api/convex/memory.ts`      | Persist `stateVersion: outcome.stateVersion` when inserting human `memoryPatches` row                       |
| Modify | `packages/convex-api/convex/patches.ts`     | Include `humanRemovedItemIds` and `humanBrief` in `SyncResult`; accept optional `threadMeta.archived`       |
| Modify | `packages/convex-api/convex/threads.ts`     | Add `ackRefreshInternal` internal mutation clearing `refreshRequestedAt`                                    |
| Modify | `packages/convex-api/convex/http.ts`        | Add `POST /api/ack-refresh` route validated with Bearer token + Zod schema                                  |
| Modify | `packages/convex-api/src/syncContract.ts`   | Add `archived: z.boolean().optional()` to `ThreadMetaSchema` and export `AckRefreshRequestSchema`           |
| Modify | `packages/convex-api/package.json`          | Add `deploy` and `codegen` scripts                                                                          |
| Modify | `packages/convex-api/tests/patches.test.ts` | Add tests for `/api/ack-refresh`, `humanRemovedItemIds`, `humanBrief`, and `threadMeta.archived`            |

### Contracts, interfaces and options

```ts
// packages/convex-api/src/syncContract.ts
export const AckRefreshRequestSchema = z.object({
  canonicalThreadId: z.string().min(1),
  machineId: z.string().min(1),
});
// ThreadMetaSchema adds: archived: z.boolean().optional()
```

```ts
// packages/convex-api/convex/patches.ts (SyncResult)
export interface SyncResult {
  status: "applied" | "duplicate";
  stateVersion: number;
  humanEditedItems: MemoryItem[];
  humanRemovedItemIds: string[];
  humanBrief: { brief: string; editedByHuman: true } | null;
}
```

- `POST /api/ack-refresh`: mirrors `http.ts:22-35` exactly:
  - Missing/invalid `Authorization: Bearer <token>` → `401 { error: "unauthorized" }`.
  - Invalid JSON (`request.json()` throws) → `400 { error: "invalid_json" }`.
  - Fails `AckRefreshRequestSchema.safeParse(body)` → `400 { error: "invalid_request" }`.
  - Valid → calls `internal.threads.ackRefreshInternal` and returns `200 { cleared: boolean }`.
- `ackRefreshInternal`: looks up thread by `canonicalThreadId`; returns `{ cleared: false }` if missing, `thread.machineId !== args.machineId`, or `thread.refreshRequestedAt === undefined`; otherwise patches `{ refreshRequestedAt: undefined }` and returns `{ cleared: true }`.
- `humanRemovedItemIdsSince(ctx, canonicalThreadId, knownStateVersion)`: called AFTER `applyPatchToThread` (or on duplicate); queries `memoryPatches` via `byThreadCreated`, filters `row.actor === "human" && row.stateVersion !== undefined && row.stateVersion > knownStateVersion`, parses `row.opsJson` inside `try/catch` (skipping invalid JSON), collects `op.itemId` for `op.op === "remove"` into a `Set<string>`, removes any id currently present in `loadItemRows(ctx, canonicalThreadId)`, and returns `[...removed].sort()`.
- `humanBriefSince(thread, knownStateVersion)`: in the applied branch, re-read updated thread via `findThread(ctx, canonicalThreadId)` after `applyPatchToThread`; in the duplicate branch (`patches.ts:66`), pass the already-loaded `thread` directly. Returns `{ brief: thread.brief, editedByHuman: true }` when `thread !== null && thread.briefEditedByHuman === true && (thread.briefEditedAtVersion ?? thread.stateVersion) > knownStateVersion`, else `null`.
- Note on camelCase invariant (`CLAUDE.md:97-101`): keep every filename under `packages/convex-api/convex/` strictly `[A-Za-z0-9_.]`.

### Edge cases

| Case                                                                               | Expected behavior                                                                                               |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `POST /api/ack-refresh` with invalid/missing Bearer token, bad JSON, or bad schema | Returns `401 { error: "unauthorized" }`, `400 { error: "invalid_json" }`, or `400 { error: "invalid_request" }` |
| `POST /api/ack-refresh` for unknown thread or another machine's thread             | Returns `200 { cleared: false }`; does not clear another machine's refresh                                      |
| Duplicate `patchId` sent to `/api/sync`                                            | Returns `humanEditedItems`, `humanRemovedItemIds`, and `humanBrief` since `knownStateVersion`                   |
| Legacy `memoryPatches` row has `stateVersion === undefined`                        | Skipped safely by `row.stateVersion !== undefined && row.stateVersion > knownStateVersion` (no crash)           |
| Legacy `threads` row has `briefEditedByHuman: true` without `briefEditedAtVersion` | Falls back to `thread.stateVersion > knownStateVersion`                                                         |
| `threadMeta.archived` omitted by caller                                            | Existing `threads.archived` is untouched; newly inserted threads default to `false`                             |

### Existing code to reuse

- `packages/convex-api/convex/http.ts:9-36` (`json`, `unauthorized`, `POST /api/sync`): mirror exact auth, JSON parse, and Zod error format.
- `packages/convex-api/tests/patches.test.ts:1-60` (`setup`, `httpSync`, `sync`): existing `convexTest` harness (already uses `t.fetch("/api/sync", ...)`).

## Decisions

| Decision                                              | Chosen                                                                                     | Rejected                                                                          | Owner         | Status  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------- | ------- |
| How to track human removals for daemon reconciliation | Record `stateVersion` on `memoryPatches` and scan human `remove` ops via `byThreadCreated` | Soft-deleting rows in `memoryItems` (complicates every `loadItemRows` / UI query) | agent-default | settled |
| `ackRefresh` auth & scoping                           | Require Bearer token + matching `machineId`                                                | Clearing refresh regardless of `machineId`                                        | agent-default | settled |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Add `ackRefresh`, human-removal/brief reconciliation, and `archived` to Convex (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/convex-api/convex/schema.ts:1-79`, `packages/convex-api/convex/store.ts:1-144`, `packages/convex-api/convex/memory.ts:1-105`, `packages/convex-api/convex/patches.ts:1-175`, `packages/convex-api/convex/threads.ts:1-86`, `packages/convex-api/convex/http.ts:1-54`, `packages/convex-api/src/syncContract.ts:1-29`, `packages/convex-api/convex/_generated/api.d.ts:1-59`, `packages/convex-api/tests/patches.test.ts:1-280`
- **TDD first:** Add failing tests in `packages/convex-api/tests/patches.test.ts` covering: (1) `POST /api/ack-refresh` clears `refreshRequestedAt`, returns `401` on bad token, `400` on invalid JSON/body, and `{ cleared: false }` on wrong `machineId`; (2) `api.memory.humanEdit` with `{ token: TOKEN, canonicalThreadId: CTID, action: { type: "remove", itemId: "d1" } }` causes subsequent `applyFromDaemon` to return `humanRemovedItemIds: ["d1"]`; (3) `api.memory.humanEdit` with `{ token: TOKEN, canonicalThreadId: CTID, action: { type: "setBrief", brief: "Edited" } }` causes subsequent `applyFromDaemon` to return `humanBrief: { brief: "Edited", editedByHuman: true }`; (4) `threadMeta.archived: true` sets `thread.archived = true`.
- **Edit:** Update `schema.ts`, `store.ts`, `memory.ts`, `patches.ts`, `threads.ts`, `http.ts`, and `src/syncContract.ts` per `## Solution design`. (`_generated/api.d.ts` imports `typeof threads`, so `internal.threads.ackRefreshInternal` is typed automatically.)
- **Check:** `bun run build --filter=@notekeeper/domain && bun run --cwd packages/convex-api test && bun run --cwd packages/convex-api check-types` → exit `0`.
- **Stop & escalate if:** `t.fetch("/api/ack-refresh", ...)` behaves differently from existing `t.fetch("/api/sync", ...)` tests in `patches.test.ts` or `internal.threads.ackRefreshInternal` fails type-check.

### U2 — Add `deploy` / `codegen` scripts and verify (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `packages/convex-api/package.json:1-24`, `packages/convex-api/tests/modulePaths.test.ts:1-33`
- **TDD first:** Verify `modulePaths.test.ts` passes on all convex modules.
- **Edit:** Add `"deploy": "convex deploy"` and `"codegen": "convex codegen"` to `packages/convex-api/package.json` `scripts`.
- **Check:** `bun run verify` → exit `0`.
- **Stop & escalate if:** `bun run check-types` reports errors in `packages/convex-api` or any downstream package.

## Acceptance criteria

- [ ] **AC1** `POST /api/ack-refresh` clears `refreshRequestedAt` for the owning `machineId`, returns `{ cleared: true|false }`, and rejects bad auth (`401`) or bad body (`400`).
- [ ] **AC2** `patches.applyFromDaemon` and `POST /api/sync` return `humanRemovedItemIds` and `humanBrief` for human removals and brief edits newer than `knownStateVersion`.
- [ ] **AC3** Optional `threadMeta.archived` updates `threads.archived` without breaking callers that omit it.
- [ ] **AC4** `packages/convex-api/package.json` defines `deploy` and `codegen` scripts, `modulePaths.test.ts` passes, and `bun run verify` exits `0`.

## Verification

Run from repo root:

```sh
bun run build --filter=@notekeeper/domain
bun run --cwd packages/convex-api check-types
bun run --cwd packages/convex-api test
bun run verify
```

- **Before fix:** New tests in `patches.test.ts` fail (`404` on `/api/ack-refresh`; `humanRemovedItemIds` and `humanBrief` undefined).
- **After fix:** All Convex tests, `modulePaths.test.ts`, type checks, and `bun run verify` exit `0`.

## Risks & gotchas

- **CamelCase module rule:** Never add hyphenated files under `packages/convex-api/convex/`; `modulePaths.test.ts` rejects them.
- **Daemon compatibility:** `SyncResponseSchema` in `packages/daemon/src/sync/client.ts:25-29` uses default Zod object parsing (strips unknown keys), so adding `humanRemovedItemIds` and `humanBrief` in Wave 1 does not break daemon tests before Issue `06`.
