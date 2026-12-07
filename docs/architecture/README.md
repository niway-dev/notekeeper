# Notekeeper — Layered Architecture

> Status: Architecture blueprint (Layer 0). This document defines the boundaries, invariants, and data contracts across all five layers before implementation begins.

## Design Principles

1. **Human working memory first.** Every screen and schema optimizes for answering _"what is this thread about, what did we actually decide, and what blocks the next step?"_ in under 5 seconds.
2. **Zero interference with the coding agent.** No hooks injected into the prompt loop, zero extra tokens added to the main agent conversation, and zero writes to repository files (such as `CLAUDE.md`).
3. **Host > Provider hierarchy.** When an orchestrator (T3 Code) wraps underlying CLIs (Claude Code, Codex, Gemini), the orchestrator owns thread identity so model switches never split or duplicate a thread.
4. **Local-first durability, cloud realtime projection.** Local SQLite (`bun:sqlite` + Reylo) owns ingestion cursors, turn buffers, local cache, and a retryable outbox. BYO Convex is strictly a **dumb realtime dispatcher** receiving only kilobytes of structured memory — never raw transcripts, never running LLMs.
5. **No false certainty.** Cheap extractors must distinguish `confirmed` decisions (explicit user agreement) from `proposed` ideas (agent suggestion without user approval), attach short verbatim quotes, and never overwrite human edits (`editedByHuman: true`).

---

## Layer Map & Dependency Rule

Notekeeper preserves the repository's strict DDD + Hexagonal dependency direction:

```text
@notekeeper/domain          (pure types, Zod contracts, deterministic patch reducer — zero I/O)
        ▲
        │
@notekeeper/application     (use cases & ports: IngestionPort, ExtractorPort, SyncPort)
        ▲
        ├───────────────────────────────────────┐
        │                                       │
@notekeeper/daemon                      @notekeeper/convex-api
(Bun + Reylo SQLite, watchers,          (BYO Convex schema, mutations,
 CLI extractor, outbox sync)             realtime queries, scoped auth)
                                                ▲
                                                │
                                        apps/fullstack-fn-and-convex
                                        (Sidebar-first Web App + T3 Preview)
```

---

## Layer 1 — Domain & Working Memory Model (`packages/domain`)

### Canonical Identifiers

| Concept             | Format                                                                                  | Purpose                                                                                           |
| ------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `canonicalThreadId` | `${source}:${nativeId}` (e.g. `t3code:<uuid>`, `claude-code:<uuid>`)                    | Stable thread identity across model switches and restarts.                                        |
| `repoKey`           | Normalized git remote (e.g. `github.com/niway-dev/notekeeper`) or `local:<folder-slug>` | Groups threads from laptop, desktop, and VPS under one project even when filesystem paths differ. |
| `turnId`            | `${canonicalThreadId}:${nativeTurnOrMsgId}`                                             | Idempotency key so the same turn is never extracted twice.                                        |
| `patchId`           | UUIDv7 / ULID generated locally before enqueuing                                        | Idempotency key for safe retries against Convex.                                                  |

### Working Memory Schema (Per Thread)

Each thread projects into a compact structure (~3–10 KB max):

- `brief: string` — 2–3 concise sentences explaining the thread's purpose and exact current state (_"a title is not enough"_).
- `items: MemoryItem[]` — bounded working set (target <= 20 active items):
  - `kind`: `"decision" | "open_question" | "next_step" | "parked_topic"`
  - `status`:
    - For `decision`: `"confirmed" | "proposed" | "superseded"`
    - For `open_question`: `"open" | "resolved"`
    - For `next_step`: `"pending" | "done"`
    - For `parked_topic`: `"parked" | "revisited"`
  - `text: string` — single scannable line.
  - `sourceRef`: `{ messageId: string; quote: string; turnOrdinal?: number }` (`quote` <= 280 chars).
  - `editedByHuman: boolean` — hard lock preventing the extractor from overwriting or deleting human corrections.
- `PatchOp`: incremental operations emitted by the extractor or human UI:
  - `{ op: "set_brief", brief: string }`
  - `{ op: "add", item: NewMemoryItem }`
  - `{ op: "update", itemId: string, text?: string, status?: ItemStatus, sourceRef?: SourceRef }`
  - `{ op: "resolve", itemId: string, status: "resolved" | "done" | "superseded", reason?: string }`
  - `{ op: "remove", itemId: string }`

### Reducer Invariants

1. `applyMemoryPatch(state, patch, actor)` is a **pure, deterministic function** in `@notekeeper/domain`.
2. When `actor === "extractor"`, any op targeting an item with `editedByHuman === true` is rejected/skipped silently and recorded in the patch audit log.
3. When `actor === "human"`, `editedByHuman` is set to `true` on the touched item so future turns preserve the correction.
4. `actor === "extractor"` may only set `status: "confirmed"` when the prompt's evidence rule is satisfied (explicit user acceptance in the turn); otherwise decisions default to `"proposed"`.

---

## Layer 2 — Passive Local Ingestion & SQLite Store (`packages/daemon`)

### Zero-Hook Local Discovery

Instead of asking developers to edit lifecycle hooks across multiple tools, `@notekeeper/daemon` passively reads the durable state each tool already writes to disk:

1. **T3 Code Adapter (`source = "t3code"`)**
   - Opens `~/.t3/userdata/statev2.sqlite` in **SQLite read-only mode** (`new Database(path, { readonly: true })`), which natively reads committed WAL frames without ever blocking or locking T3 Code.
   - Watches `statev2.sqlite-wal` (and `statev2.sqlite`) plus a 20-second poll fallback.
   - Reads the real T3 v2 projection tables:
     - `projection_projects` → `workspace_root` → canonical `repoKey`.
     - `orchestration_v2_projection_threads` → unified `thread_id`, `title`, `project_id`, `archived_at`, `deleted_at`.
     - `orchestration_v2_projection_messages` → normalized messages filtered by `streaming = 0` (never half-streamed responses).
     - `orchestration_v2_projection_runs` → run ordinal, terminal status, provider/model per run.
     - `orchestration_v2_projection_subagents` → excludes `child_thread_id` so delegated subagents do not clutter the user's top-level thread board.
     - `orchestration_v2_projection_provider_sessions` → exports the set of `provider_session_id`s owned by T3 Code so downstream CLI adapters ignore them.
2. **Claude Code Adapter (`source = "claude-code"`)**
   - Scans `~/.claude/projects/<project-slug>/*.jsonl`.
   - Tails incrementally using persisted `byte_offset` cursors.
   - Excludes:
     - Sessions whose `sessionId` appears in T3 Code's `orchestration_v2_projection_provider_sessions` (prevents duplicates).
     - Sidechain / subagent records (`isSidechain === true`, `subagents/`).
     - Tool-use / tool-result blobs (only human text + assistant final text enter `NormalizedTurn`).
     - Sessions matching the anti-recursion sandbox `cwd` or internal sentinel marker.

### Local SQLite Store (`Bun + bun:sqlite + Reylo`)

Lives at `~/.local/state/notekeeper/notekeeper.sqlite` (respecting `XDG_STATE_HOME`), queried through typed `.sql` files with **Reylo**:

| Table            | Role                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cursors`        | Tracks `(source, native_id, file_path, byte_offset, last_seq, mtime_ms)` so restarts resume cleanly without re-reading history.                  |
| `threads`        | Local mirror of discovered thread metadata (`canonical_thread_id`, `repo_key`, `branch`, `title`, `machine_id`, `last_turn_at`).                 |
| `turns_buffer`   | Normalized, tool-stripped turns awaiting extraction (`extracted_at IS NULL`).                                                                    |
| `memory_cache`   | Local copy of the latest working memory state per thread (supports offline viewing and feeds the extractor without needing a Convex round-trip). |
| `sync_outbox`    | Durable FIFO queue of `PatchBatch` payloads waiting to push to Convex, with `attempts`, `next_retry_at`, and `last_error`.                       |
| `extractor_runs` | Audit trail + circuit breaker state (status, latency, duration, error classification).                                                           |

---

## Layer 3 — Ephemeral Logged-In CLI Extractor & Smart Cadence (`packages/daemon`)

### Logged-In CLI Execution (Wachiman Pattern)

Rather than asking users to paste API keys, the default extractor invokes the user's already-authenticated CLI profile using a strict subprocess wrapper:

- **Default (`claude-cli`):**
  ```bash
  claude -p \
    --model haiku \
    --effort low \
    --tools "" \
    --no-session-persistence \
    --output-format json \
    --json-schema '<PatchBatchSchema>'
  ```
- Inherits only a minimal `CHILD_ENV_ALLOWLIST` (`PATH`, `HOME`, `TMPDIR`, `TERM`, `LANG`, `CLAUDE_CONFIG_DIR`), never repository env vars or proxies.
- The `ExtractorPort` interface keeps the engine decoupled so `codex-cli` (`codex exec` ephemeral/low) or local `ollama` can plug in later without touching ingestion or sync.

### 4-Layer Anti-Recursion Guarantee

Because the extractor invokes `claude` on the same machine the daemon watches, four independent guards prevent self-ingestion loops:

1. **Ephemeral CLI flag:** `--no-session-persistence` prevents Claude Code from writing a `.jsonl` session file at all.
2. **Isolated worker `cwd`:** subprocess executes inside `~/.local/state/notekeeper/worker-sandbox`; all adapters hard-ignore that path.
3. **Prompt sentinel:** every extractor prompt starts with `[NOTEKEEPER_INTERNAL_EXTRACT_V1]`; all parsers drop any turn containing the sentinel.
4. **Per-thread single-flight lock + circuit breaker:** at most one active extraction per `canonicalThreadId`, with minimum cooldown and max retries recorded in `extractor_runs`.

### Smart Cadence (Not Every Single Message)

Extraction does **not** run on every message or tool call. A buffered thread triggers one extraction when any of these conditions fire:

1. **Idle debounce (default 45s):** the thread has >= 1 unextracted turn and has been quiet for 45 seconds (collapses rapid back-and-forth into one higher-signal extraction).
2. **Turn threshold (default 4 turns):** 4 completed turns accumulated in `turns_buffer` without an idle pause.
3. **Manual refresh:** triggered explicitly from the Web App or CLI before switching machines.

---

## Layer 4 — BYO Convex Dispatcher & Multi-Machine Sync (`packages/convex-api`)

### Responsibilities (Strictly Bounded)

- **What Convex DOES:** stores compact structured state (`threads`, `memoryItems`, `memoryPatches`, `devices`), serves reactive real-time queries to all connected clients, persists human edits (`editedByHuman: true`), and records explicit refresh requests.
- **What Convex NEVER DOES:** runs no LLM calls, holds no provider API keys, and stores **zero raw transcripts** or code diffs.
- **Module naming rule:** every file under `packages/convex-api/convex/` (outside `_generated/`) is strictly camelCase (`schema.ts`, `threads.ts`, `memory.ts`, `patches.ts`, `auth.ts`, `http.ts`), enforced by `modulePaths.test.ts` during `bun run verify`.

### Scoped Token Auth (BYO Convex v0)

- Never place a Convex Deploy Key or Admin Key in the browser or daemon.
- Each user's Convex deployment sets a single scoped secret (`NOTEKEEPER_TOKEN`) generated by `notekeeper init`.
- Daemon HTTP/mutation calls and browser queries authenticate against `NOTEKEEPER_TOKEN` (validated via constant-time comparison inside `auth.ts`), scoped solely to Notekeeper's own tables.
- Multi-machine reconciliation: when a user edits an item in the Web App, Convex marks `editedByHuman: true` and increments `stateVersion`; the daemon pulls human-edited items back into local `memory_cache` on sync so local extraction immediately respects them.

---

## Layer 5 — Compact Sidebar-First Web App (`apps/fullstack-fn-and-convex`)

- **BYO Connection:** static-friendly client where the developer connects once with their own `CONVEX_URL` + scoped token (persisted in local browser storage, or pre-bound via env when self-hosting).
- **Two purposeful layouts:**
  1. **Sidebar / T3 Preview Mode (`320px–420px`):** designed to live inside T3 Code's Preview panel right beside the conversation. Shows active thread selector, 2–3 line `Brief`, `Decisions` (clear visual distinction between `Confirmed` and `Proposed` + expandable verbatim source quote), `Open Questions`, `Next Steps`, inline edit/confirm/resolve, and `Copy Catchup`.
  2. **Multi-Machine Dashboard (`>= 768px`):** all threads across all machines (`laptop`, `desktop`, `vps`) grouped by `repoKey`, filterable by machine/source/status, with instant client/Convex search across briefs and decisions.
- **Explicit Export Only:** "Copy Catchup" copies a clean Markdown resumption block to the clipboard; "Export Markdown / ADR" downloads/copies a clean decision record without ever modifying repository files automatically.

---

## Related ADRs & Plans

- [ADR 0006 — Passive Host-First Ingestion (No Hooks)](../adr/0006-passive-host-first-ingestion-no-hooks.md)
- [ADR 0007 — BYO Convex Dispatcher with Local SQLite Outbox](../adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md)
- [ADR 0008 — Ephemeral Logged-In CLI Extractor & Anti-Recursion](../adr/0008-ephemeral-logged-in-cli-extractor-and-anti-recursion.md)
- [Staged Implementation Plans](../plans/README.md)
