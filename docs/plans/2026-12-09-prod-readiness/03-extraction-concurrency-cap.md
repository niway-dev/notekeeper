# 03 — Global extraction concurrency cap and recency queue

| Field                  | Value                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `03`                                                                                                                                          |
| **Priority**           | `P0`                                                                                                                                          |
| **Wave**               | `Wave 1`                                                                                                                                      |
| **Risk**               | 🟡 Medium                                                                                                                                     |
| **Depends on**         | `None`                                                                                                                                        |
| **Blocks**             | `06`, `07`                                                                                                                                    |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                               |
| **Workers**            | `Sonnet medium` (scheduler queue & tests) + `Haiku high` (config schema plumbing) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `fix/extraction-concurrency-cap`                                                                                                              |

## Problem & evidence

`createExtractionScheduler` enforces a per-thread `inFlight` lock, but has **no global concurrency limit**. When multiple threads hit the turn ceiling or idle timer together (for example, on daemon startup after being offline, or across 10 active T3 Code threads), the scheduler spawns one `claude -p` subprocess per thread simultaneously.

**Verified on HEAD (`6cab5d8`):**

- `packages/daemon/src/extractor/scheduler.ts:112` (`inFlight`): only prevents two concurrent runs for the _same_ `canonicalThreadId`.
- `packages/daemon/src/extractor/scheduler.ts:293-324` (`run`, `notifyTurn`): immediately invokes `execute(id, trigger)` for every distinct thread with `>= turnCeiling` turns or expiring idle timer, with zero cap on `inFlight.size`.
- `packages/daemon/src/extractor/index.ts:22-24` (`ExtractionRuntimeOptions.cadence`): forwards only `idleMs | turnCeiling | cooldownMs`.
- `packages/daemon/src/cli/config-file.ts:14-20` (`CliConfigSchema.cadence`): accepts only `idleMs`, `turnCeiling`, `cooldownMs`.

**Concrete failure:** Opening `notekeeper up` on a machine with 20 unextracted threads spawns 20 parallel `claude -p --model haiku` processes at once, spiking CPU/RAM, tripping Claude CLI rate limits, and opening circuit breakers across healthy threads.

## Objective & scope

**Goal:** Bound global extraction concurrency in `createExtractionScheduler` (default `maxConcurrent: 2`) with a deduplicated pending queue drained in priority order (`manual` > `last_turn_at DESC`), and expose `maxConcurrent` and `initialLookbackDays` in `CliConfigSchema.cadence`.

**In scope:**

- Add `DEFAULT_MAX_CONCURRENT = 2` and `maxConcurrent?: number` to `SchedulerOptions` in `packages/daemon/src/extractor/scheduler.ts`.
- Queue excess extraction triggers in a per-thread deduplicated wait queue ordered by `manual` trigger first, then `db.threads.get(id)?.last_turn_at ?? 0` descending, then insertion order; drain next queued thread in `finally` whenever an active slot frees.
- Forward `maxConcurrent` in `packages/daemon/src/extractor/index.ts`.
- Add optional `maxConcurrent` (positive int) and `initialLookbackDays` (non-negative int) to `CliConfigSchema.cadence` in `packages/daemon/src/cli/config-file.ts`.

**Out of scope:**

- Wiring `initialLookbackDays` from `cli.ts` to adapters (Issue `06` so Wave 1 files stay disjoint).
- Changing per-thread cooldown, circuit breaker thresholds, or retry backoff.

## Solution design

### Files to touch

| Action | Path                                              | Responsibility                                                                                                                              |
| ------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `packages/daemon/src/extractor/scheduler.ts`      | Add `DEFAULT_MAX_CONCURRENT = 2`, global concurrency gate, recency-ordered wait queue, and `whenIdle()` waiting for queued + in-flight runs |
| Modify | `packages/daemon/src/extractor/index.ts`          | Include `maxConcurrent` in `ExtractionRuntimeOptions["cadence"]`                                                                            |
| Modify | `packages/daemon/src/extractor/scheduler.test.ts` | Add concurrency cap, priority order (`manual` > newest `last_turn_at`), dispose-clears-queue, and `whenIdle` tests                          |
| Modify | `packages/daemon/src/cli/config-file.ts`          | Add optional `maxConcurrent` and `initialLookbackDays` to `CliConfigSchema.cadence`                                                         |
| Modify | `packages/daemon/src/cli.test.ts`                 | Add config-file validation tests for `cadence.maxConcurrent` and `cadence.initialLookbackDays`                                              |

### Contracts, interfaces and options

```ts
// packages/daemon/src/extractor/scheduler.ts
export const DEFAULT_MAX_CONCURRENT = 2;

export interface SchedulerOptions {
  // ...existing fields...
  /** Max concurrent extractor subprocesses across all threads. Default: 2. */
  maxConcurrent?: number;
}
```

```ts
// packages/daemon/src/cli/config-file.ts
cadence: z
  .object({
    idleMs: z.number().int().positive().optional(),
    turnCeiling: z.number().int().positive().optional(),
    cooldownMs: z.number().int().nonnegative().optional(),
    maxConcurrent: z.number().int().positive().optional(),
    initialLookbackDays: z.number().int().nonnegative().optional(),
  })
  .default({}),
```

Queue semantics inside `createExtractionScheduler`:

1. Normalize cap: `const maxConcurrent = Number.isFinite(opts.maxConcurrent) ? Math.max(1, Math.floor(opts.maxConcurrent!)) : DEFAULT_MAX_CONCURRENT;`.
2. Trigger priority map: `const TRIGGER_RANK: Record<RunTrigger, number> = { idle: 0, ceiling: 1, manual: 2 };`.
3. Maintain `pendingQueue = new Map<string, { trigger: RunTrigger; deferred: Array<(o: RunOutcome) => void> }>()`.
4. `startRun(id, trigger)` synchronously inserts `inFlight.set(id, promise)` BEFORE `execute(id, trigger)` yields:
   - `execute()` retains existing cooldown/breaker checks (so cooldown/breaker evaluate at dequeue time, not enqueue time).
   - In `.finally()`: `inFlight.delete(id); drainQueue();` followed by existing post-run idle reschedule check (`!disposed && !timers.has(id) && !pendingQueue.has(id) && db.turns.listUnextracted(id).length > 0`).
5. `run(id, trigger)`:
   - If `inFlight.has(id)` → return `Promise.resolve({ status: "skipped", reason: "in_flight" })`.
   - If `disposed` → return `Promise.resolve({ status: "skipped", reason: "paused" })`.
   - `clearThreadTimer(id)` (cancels any pending idle timer for this thread).
   - If `inFlight.size >= maxConcurrent`: enqueue/update `pendingQueue` entry (upgrading `entry.trigger` whenever `TRIGGER_RANK[trigger] > TRIGGER_RANK[entry.trigger]`) and return a Promise whose resolver is pushed onto `entry.deferred`.
   - Otherwise call `startRun(id, trigger)`.
6. `drainQueue()`: loops `while (!disposed && inFlight.size < maxConcurrent && pendingQueue.size > 0)`:
   - Pick candidate `nextId` maximizing `(entry.trigger === "manual" ? 1 : 0)`, then `db.threads.get(id)?.last_turn_at ?? 0`, preserving Map insertion order on ties.
   - `const entry = pendingQueue.get(nextId)!; pendingQueue.delete(nextId);` (MUST delete before `startRun`).
   - `void startRun(nextId, entry.trigger).then((outcome) => { for (const resolve of entry.deferred) resolve(outcome); }, (error) => { const fail: RunOutcome = { status: "failed", runId: "", error: error instanceof Error ? error.message : String(error) }; for (const resolve of entry.deferred) resolve(fail); });` (since `startRun` populates `inFlight` synchronously, `inFlight.size` increments immediately inside the `while` loop).
7. `notifyTurn(id)`: if `db.turns.listUnextracted(id).length >= ceiling`, call `void run(id, "ceiling")` (which upgrades any queued `"idle"` entry to `"ceiling"` and leaves the idle timer cleared); otherwise, if `pendingQueue.has(id)` return without re-arming an idle timer, else `schedule(id, idleMs, "idle")`.
8. `dispose()`: sets `disposed = true`, clears all timers, drains `pendingQueue` resolving every deferred callback with `{ status: "skipped", reason: "paused" }`, and clears `pendingQueue`.
9. `whenIdle()`: loops `while (inFlight.size > 0 || (!disposed && pendingQueue.size > 0))` calling `drainQueue()` if `inFlight.size === 0` before awaiting `Promise.allSettled(inFlight.values())` + `await Promise.resolve()` (prevents infinite spin).

### Edge cases

| Case                                                                                        | Expected behavior                                                                                                                                     |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6 threads hit `turnCeiling` simultaneously with `maxConcurrent: 2`                          | At most 2 `runExtraction` calls run concurrently; remaining 4 drain ordered by `last_turn_at DESC`                                                    |
| `refresh(id)` called while 2 other threads are in-flight                                    | `refresh(id)` queues with `manual` priority, runs ahead of queued `idle`/`ceiling` threads when a slot opens, and resolves with the real `RunOutcome` |
| Same thread notified twice while queued (`idle` then `ceiling`, or `ceiling` then `manual`) | Deduplicated into one `pendingQueue` entry with highest `TRIGGER_RANK`; idle timer stays cleared                                                      |
| `dispose()` called while threads are queued                                                 | Pending queue cleared; awaiting `refresh()` promises resolve promptly with `{ status: "skipped", reason: "paused" }`                                  |
| `maxConcurrent` is `0`, `-1`, `NaN`, or `Infinity`                                          | `0`/`-1` clamp to `1`; `NaN`/`Infinity` fall back to `DEFAULT_MAX_CONCURRENT = 2`                                                                     |
| Existing `config.json` without `maxConcurrent` or `initialLookbackDays`                     | Parses cleanly via `.optional()`; scheduler defaults to `DEFAULT_MAX_CONCURRENT = 2`                                                                  |

### Existing code to reuse

- `packages/daemon/src/extractor/scheduler.ts:112-135` and `packages/daemon/src/extractor/scheduler.ts:293-334`: `inFlight`, `timers`, `run`, `whenIdle`, `dispose`.
- `packages/daemon/src/extractor/scheduler.test.ts:18-45` (`FakeClock`): reuse existing deterministic clock and deferred promise pattern.

## Decisions

| Decision                       | Chosen                                   | Rejected                                                       | Owner         | Status       |
| ------------------------------ | ---------------------------------------- | -------------------------------------------------------------- | ------------- | ------------ |
| Default global concurrency cap | `2` (`DEFAULT_MAX_CONCURRENT = 2`)       | `1` (too slow across active threads) or `5` (rate-limit risk)  | agent-default | review-in-PR |
| Queue ordering                 | `manual` first, then `last_turn_at DESC` | Strict FIFO (could starve active thread behind stale backfill) | agent-default | settled      |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Implement concurrency cap and recency queue in scheduler (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/extractor/scheduler.ts:1-334`, `packages/daemon/src/extractor/index.ts:1-38`, `packages/daemon/src/extractor/scheduler.test.ts:1-279`
- **TDD first:** Add tests in `scheduler.test.ts` launching 5 threads with `maxConcurrent: 2` and a controllable deferred `runExtraction`; assert peak active count `<= 2`, `manual` refresh preempts queued `ceiling` runs, newer `last_turn_at` runs before older, and `dispose()` unblocks queued `refresh()`. Confirm peak-concurrency test fails on current code (peak is 5).
- **Edit:** Implement `DEFAULT_MAX_CONCURRENT`, `pendingQueue`, `startRun()`, `drainQueue()`, updated `notifyTurn()`, `whenIdle()`, and `dispose()` in `scheduler.ts`. Add `maxConcurrent` to `ExtractionRuntimeOptions["cadence"]` in `index.ts` (line `34` spreads `...options.cadence` into `createExtractionScheduler`).
- **Check:** `bun run build --filter=@notekeeper/domain --filter=@notekeeper/application && bun test packages/daemon/src/extractor/scheduler.test.ts` → exit `0`.
- **Stop & escalate if:** `whenIdle()` deadlocks or any existing single-thread test in `scheduler.test.ts` changes outcome.

### U2 — Expose cadence options in `config-file.ts` (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `packages/daemon/src/cli/config-file.ts:1-55`, `packages/daemon/src/cli.test.ts:1-193`
- **TDD first:** Add a test in `cli.test.ts` asserting `readConfigFile` accepts `{ maxConcurrent: 3, initialLookbackDays: 14 }`, accepts missing fields, and rejects `maxConcurrent: 0` and `initialLookbackDays: -1`.
- **Edit:** Add `maxConcurrent` and `initialLookbackDays` optional fields to `CliConfigSchema.cadence` in `packages/daemon/src/cli/config-file.ts`.
- **Check:** `bun test packages/daemon/src/cli.test.ts && bun run verify` → exit `0`.
- **Stop & escalate if:** `CliConfigSchema` in `config-file.ts` has a different shape than lines `8-21`.

## Acceptance criteria

- [ ] **AC1** With `maxConcurrent: 2`, triggering 5+ threads simultaneously never exceeds 2 concurrent `runExtraction` invocations.
- [ ] **AC2** Queued extractions drain automatically as slots free, prioritizing `manual` refreshes first and highest `last_turn_at` second.
- [ ] **AC3** `dispose()` clears queued entries without hanging callers awaiting `refresh()` and without starting new queued runs.
- [ ] **AC4** `CliConfigSchema` validates optional `cadence.maxConcurrent` (positive int) and `cadence.initialLookbackDays` (non-negative int) while remaining backwards-compatible with existing `config.json`.

## Verification

Run from repo root:

```sh
bun run build --filter=@notekeeper/domain --filter=@notekeeper/application
bun test packages/daemon/src/extractor/scheduler.test.ts packages/daemon/src/cli.test.ts
bun run verify
```

- **Before fix:** Concurrency test observes 5 simultaneous `runExtraction` invocations instead of `<= 2`.
- **After fix:** Peak concurrency is `2`, priority order passes, and `bun run verify` exits `0`.

## Risks & gotchas

- **`whenIdle()` during `notekeeper up` shutdown:** `cli.ts:98-99` calls `scheduler.dispose()` right before `await scheduler.whenIdle()`. Because `dispose()` clears `pendingQueue`, shutdown only waits for the at-most-2 active runs rather than draining the entire queue.
