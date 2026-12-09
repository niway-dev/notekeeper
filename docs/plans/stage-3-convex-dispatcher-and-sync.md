# Stage 3 Plan — BYO Convex Dispatcher, Scoped Token Auth & Outbox Sync

- **Layer:** Layer 4 (`@notekeeper/convex-api` + `@notekeeper/daemon` sync worker & CLI init)
- **Prerequisite:** Stage 2 (`docs/02-stage-2-extractor-and-cadence`)
- **Goal:** Project each machine's compact working memory into the user's own Convex deployment in real time — **zero LLMs in Convex, zero raw transcripts in the cloud**, resilient offline outbox retries, and bidirectional reconciliation of human edits.

---

## 1. Convex Backend (`packages/convex-api/convex/`)

> **Strict repository invariant (`CLAUDE.md`):** every file and folder under `packages/convex-api/convex/` (except `_generated/`) MUST match `[A-Za-z0-9_.]` (camelCase only — no hyphens). `packages/convex-api/tests/modulePaths.test.ts` enforces this in `bun run verify`.

Remove the template's Todo demo (`todos.ts`, `categories.ts`, `auth.config.ts`) and replace with five focused camelCase modules:

### Schema (`convex/schema.ts`)

```ts
// Conceptual table definitions (implemented with defineSchema / defineTable / v.*)
threads: {
  canonicalThreadId: string,   // unique logical key, e.g. "t3code:<uuid>"
  source: "t3code" | "claude-code" | "codex",
  repoKey: string,             // e.g. "github.com/niway-dev/notekeeper"
  branch: optional(string),
  machineId: string,
  title: string,
  brief: string,               // 2-3 sentence "where we left off"
  stateVersion: number,
  archived: boolean,
  refreshRequestedAt: optional(number),
  lastTurnAt: number,
  updatedAt: number,
}
  .index("byCanonicalThreadId", ["canonicalThreadId"])
  .index("byRepoAndUpdated", ["repoKey", "updatedAt"])
  .index("byUpdatedAt", ["updatedAt"])

memoryItems: {
  canonicalThreadId: string,
  itemId: string,              // stable ID generated in domain/extractor
  kind: "decision" | "open_question" | "next_step" | "parked_topic",
  status: string,              // confirmed | proposed | superseded | open | resolved | pending | done | parked | revisited
  text: string,
  sourceMessageId: string,
  sourceQuote: string,         // <= 280 chars verbatim snippet
  turnOrdinal: optional(number),
  editedByHuman: boolean,
  createdAt: number,
  updatedAt: number,
}
  .index("byThread", ["canonicalThreadId", "kind"])
  .index("byThreadAndItemId", ["canonicalThreadId", "itemId"])

memoryPatches: {
  patchId: string,             // idempotency key — duplicate pushes no-op
  canonicalThreadId: string,
  machineId: string,
  actor: "extractor" | "human",
  opsJson: string,             // compact serialized PatchOp[] for future diff view
  appliedCount: number,
  skippedCount: number,
  createdAt: number,
}
  .index("byPatchId", ["patchId"])
  .index("byThreadCreated", ["canonicalThreadId", "createdAt"])

devices: {
  machineId: string,
  hostname: string,
  platform: string,
  daemonVersion: string,
  lastSeenAt: number,
}
  .index("byMachineId", ["machineId"])
```

### Auth Helper (`convex/auth.ts`)

- Reads `process.env.NOTEKEEPER_TOKEN` (set once in the user's Convex deployment via `npx convex env set NOTEKEEPER_TOKEN ...`).
- Every query, mutation, and HTTP route requires `token` (in query/mutation args or `Authorization: Bearer <token>` for HTTP actions) and validates it via constant-time comparison.
- **Security invariant:** Convex Deploy Keys and Admin Keys are **never** stored in the browser or daemon runtime config; only this scoped app token is used.

### Functions (`convex/threads.ts`, `convex/memory.ts`, `convex/patches.ts`, `convex/http.ts`)

- `patches.applyFromDaemon` (mutation):
  1. Verifies `NOTEKEEPER_TOKEN`.
  2. Checks `memoryPatches.byPatchId` — if `patchId` already exists, returns `{ status: "duplicate", stateVersion }` cleanly (idempotent retries!).
  3. Upserts `threads` metadata + updates `devices.lastSeenAt`.
  4. Applies each `PatchOp` against `memoryItems`, **rejecting any op that touches an item where `editedByHuman === true`** (server-side double enforcement of the domain invariant).
  5. Inserts audit row into `memoryPatches`, increments `stateVersion`, and returns any human-edited items since the daemon's last known `stateVersion` so local `memory_cache` reconciles immediately.
- `memory.humanEdit` (mutation — called from Web App):
  - Supports inline edit of `brief`, confirming a `proposed` decision (`proposed` → `confirmed`), resolving an `open_question`, checking off a `next_step`, adding a manual note, or deleting an item.
  - Marks touched items `editedByHuman = true`, records a `memoryPatches` entry with `actor: "human"`, and increments `stateVersion`.
- `threads.requestRefresh` (mutation — called from Web App):
  - Sets `refreshRequestedAt = Date.now()` so the owning machine's daemon triggers an immediate extraction on its next poll/subscription tick.
- `threads.list` & `threads.getWithMemory` (reactive queries — consumed by Web App):
  - Filterable by `repoKey`, `machineId`, `source`, `archived`, and substring search across `title` / `brief`.
- `http.ts` (optional HTTP action):
  - Lightweight `POST /api/sync` endpoint wrapping `patches.applyFromDaemon` so the Bun daemon can push with plain `fetch` (no WebSocket required in the background process) while the Web App uses live Convex WebSocket subscriptions.

---

## 2. Daemon Outbox Sync Worker & CLI (`packages/daemon/src/sync/`)

### `OutboxSyncWorker` (`worker.ts`)

- Polls `sync_outbox` where `synced_at IS NULL AND next_retry_at <= now` (woken immediately when the scheduler commits a new patch).
- Sends `POST ${convexSiteUrl}/api/sync` with `Authorization: Bearer ${token}` and `{ patchId, machineId, threadMeta, ops, knownStateVersion }`.
- **On 200 OK:**
  - Marks `sync_outbox.synced_at = now`.
  - If the response includes newer `humanEditedItems`, merges them into local `memory_cache` with `editedByHuman = true` so subsequent local extractions respect human edits made in the browser.
- **On network error / 5xx:**
  - Increments `attempts`, sets `next_retry_at = now + min(300_000, 2_000 * 2 ** attempts)` (capped 5-minute exponential backoff), records `last_error`.
- **On 401 Unauthorized:** pauses sync and logs actionable token-check instructions without dropping outbox rows.
- **Heartbeat & refresh listener:** periodically checks `GET ${convexSiteUrl}/api/pending-refreshes?machineId=...` (every ~15s) to honor Web App "Refresh now" clicks.

### Onboarding CLI (`packages/daemon/src/cli.ts`)

Minimal commands to make BYO Convex painless:

- `notekeeper init`:
  1. Checks `claude` CLI login & local T3 Code / Claude Code paths.
  2. Prompts/guides `npx convex dev --once` / `npx convex deploy` for `packages/convex-api`.
  3. Generates a 32-byte random `NOTEKEEPER_TOKEN`, runs `npx convex env set NOTEKEEPER_TOKEN <token>`.
  4. Saves `~/.config/notekeeper/config.json` (`convexUrl`, `convexSiteUrl`, `token`, `machineId`, `extractor`, `cadence`).
  5. Prints the one-click Web App connection string (with token masked unless `--show-token`).
- `notekeeper up`: starts watchers + cadence scheduler + outbox sync worker in foreground (ready for systemd user service / launchd / tmux).
- `notekeeper status`: prints local SQLite counts (discovered threads, buffered turns, pending outbox items, last sync status).
- `notekeeper refresh [threadId]`: forces immediate extraction + sync for the latest or named thread.

---

## 3. Planned File Map

```text
packages/convex-api/convex/
  schema.ts
  auth.ts
  threads.ts
  memory.ts
  patches.ts
  http.ts
packages/convex-api/tests/
  modulePaths.test.ts       # existing camelCase guard (kept!)
  patches.test.ts           # idempotency, editedByHuman protection, token rejection

packages/daemon/src/
  sync/
    client.ts               # typed HTTP client to BYO Convex site URL
    worker.ts               # outbox processor, backoff, inbound human-edit merge
    worker.test.ts
  cli.ts                    # init | up | status | refresh
```

---

## 4. Verification & Acceptance Criteria

- [ ] `packages/convex-api/tests/modulePaths.test.ts` passes (100% camelCase modules).
- [ ] Convex tests verify:
  - missing or invalid `NOTEKEEPER_TOKEN` is rejected across queries, mutations, and HTTP routes,
  - duplicate `patchId` submissions are idempotent no-ops,
  - `patches.applyFromDaemon` cannot overwrite or delete any item with `editedByHuman === true`,
  - `memory.humanEdit` sets `editedByHuman = true` and increments `stateVersion`.
- [ ] `worker.test.ts` simulates offline failures (503 / ECONNREFUSED), verifies exponential backoff without data loss, confirms FIFO flush upon recovery, and verifies inbound reconciliation of human edits into local `memory_cache`.
- [ ] Payload size assertion ensures zero raw transcript blobs are ever included in outbox payloads.
- [ ] `bun run verify` passes cleanly.
