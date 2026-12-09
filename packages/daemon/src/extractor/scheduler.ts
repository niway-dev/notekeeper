import type { ExtractionInput, ExtractionOutput } from "@notekeeper/application/working-memory";
import {
  emptyWorkingMemory,
  type MemoryPatch,
  type NormalizedTurn,
  type PatchOp,
  type WorkingMemoryState,
} from "@notekeeper/domain/working-memory";

import type { NotekeeperDb, ThreadRow, TurnRow } from "../db/client";

/** Result shape of the `extractThreadMemory` use case, as the scheduler consumes it. */
export interface ExtractionRunResult {
  patch: MemoryPatch | null;
  nextState: WorkingMemoryState;
  appliedOps: readonly PatchOp[];
  skippedOps: readonly unknown[];
  output: ExtractionOutput;
  droppedOps?: readonly unknown[];
}

export type RunExtraction = (args: {
  input: ExtractionInput;
  now: number;
}) => Promise<ExtractionRunResult>;

export type SchedulerTimer = unknown;

export type RunTrigger = "idle" | "ceiling" | "manual";

export type RunOutcome =
  | { status: "succeeded"; runId: string; appliedOps: number; turnsCount: number }
  | { status: "failed"; runId: string; error: string }
  | {
      status: "skipped";
      reason: "in_flight" | "cooldown" | "paused" | "no_turns" | "state_conflict";
      retryAt?: number;
    };

export interface SchedulerOptions {
  db: NotekeeperDb;
  runExtraction: RunExtraction;
  newId: () => string;
  /** Provider and model recorded on failed runs, where no extraction output exists. */
  provider?: string;
  model?: string;
  /** Called after a run committed a patch to the outbox. */
  onCommit?: (canonicalThreadId: string) => void;
  idleMs?: number;
  turnCeiling?: number;
  cooldownMs?: number;
  breakerThreshold?: number;
  breakerPauseMs?: number;
  /** Max concurrent extractor subprocesses across all threads. Default: 2. */
  maxConcurrent?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => SchedulerTimer;
  clearTimer?: (handle: SchedulerTimer) => void;
}

export interface ExtractionScheduler {
  /** Call after turns for a thread were ingested. */
  notifyTurn(canonicalThreadId: string): void;
  /** Bypasses the idle debounce and the cooldown; the circuit breaker still applies. */
  refresh(canonicalThreadId: string): Promise<RunOutcome>;
  /** Resolves when no extraction is in flight or queued. */
  whenIdle(): Promise<void>;
  dispose(): void;
}

export const DEFAULT_IDLE_MS = 45_000;
export const DEFAULT_TURN_CEILING = 4;
export const DEFAULT_COOLDOWN_MS = 15_000;
export const DEFAULT_BREAKER_THRESHOLD = 3;
export const DEFAULT_BREAKER_PAUSE_MS = 5 * 60_000;
export const DEFAULT_MAX_CONCURRENT = 2;

/** A queued thread keeps its strongest trigger; only `manual` outranks recency. */
const TRIGGER_RANK: Record<RunTrigger, number> = { idle: 0, ceiling: 1, manual: 2 };

function toNormalizedTurn(turn: TurnRow, thread: ThreadRow): NormalizedTurn {
  return {
    turnId: turn.turn_id,
    canonicalThreadId: turn.canonical_thread_id,
    source: thread.source as NormalizedTurn["source"],
    repoKey: thread.repo_key,
    branch: thread.branch,
    threadTitle: thread.title,
    userMessage: {
      id: turn.user_message_id,
      text: turn.user_text,
      createdAt: turn.turn_created_at,
    },
    assistantMessage: {
      id: turn.assistant_message_id,
      text: turn.assistant_text,
      ...(turn.assistant_model ? { model: turn.assistant_model } : {}),
      createdAt: turn.turn_created_at,
    },
  };
}

class StateConflictError extends Error {}

export function createExtractionScheduler(opts: SchedulerOptions): ExtractionScheduler {
  const { db, runExtraction, newId } = opts;
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
  const ceiling = opts.turnCeiling ?? DEFAULT_TURN_CEILING;
  const cooldownMs = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const breakerThreshold = opts.breakerThreshold ?? DEFAULT_BREAKER_THRESHOLD;
  const breakerPauseMs = opts.breakerPauseMs ?? DEFAULT_BREAKER_PAUSE_MS;
  const maxConcurrent = Number.isFinite(opts.maxConcurrent)
    ? Math.max(1, Math.floor(opts.maxConcurrent!))
    : DEFAULT_MAX_CONCURRENT;
  const clock = opts.now ?? (() => Date.now());
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const provider = opts.provider ?? "unknown";
  const model = opts.model ?? "unknown";

  const inFlight = new Map<string, Promise<RunOutcome>>();
  const timers = new Map<string, SchedulerTimer>();
  /** Threads waiting for a free slot; one entry per thread, Map order is insertion order. */
  const pendingQueue = new Map<
    string,
    { trigger: RunTrigger; deferred: Array<(outcome: RunOutcome) => void> }
  >();
  let disposed = false;

  const clearThreadTimer = (id: string) => {
    const handle = timers.get(id);
    if (handle !== undefined) clearTimer(handle);
    timers.delete(id);
  };

  const schedule = (id: string, ms: number, trigger: RunTrigger) => {
    if (disposed) return;
    clearThreadTimer(id);
    timers.set(
      id,
      setTimer(
        () => {
          timers.delete(id);
          void run(id, trigger);
        },
        Math.max(ms, 0),
      ),
    );
  };

  // The raw queries below read extractor_runs for cooldown and breaker decisions.
  const lastRunStart = (id: string): number | null => {
    const row = db.raw
      .query("SELECT MAX(started_at) AS at FROM extractor_runs WHERE canonical_thread_id = :id")
      .get({ id }) as { at: number | null } | null;
    return row?.at ?? null;
  };

  /** Returns the time the breaker pause ends, or null when the thread is not paused. */
  const pausedUntil = (id: string, at: number): number | null => {
    const rows = db.raw
      .query(
        `SELECT status, started_at FROM extractor_runs
         WHERE canonical_thread_id = :id AND status IN ('succeeded', 'failed')
         ORDER BY started_at DESC, rowid DESC LIMIT :n`,
      )
      .all({ id, n: breakerThreshold }) as { status: string; started_at: number }[];
    if (rows.length < breakerThreshold || rows.some((r) => r.status !== "failed")) return null;
    const until = rows[0]!.started_at + breakerPauseMs;
    return until > at ? until : null;
  };

  const recordFailure = (
    id: string,
    runId: string,
    startedAt: number,
    turnsCount: number,
    error: string,
    status: "failed" | "skipped" = "failed",
  ) => {
    const finishedAt = clock();
    db.extractorRuns.insert({
      run_id: runId,
      canonical_thread_id: id,
      provider,
      model,
      turns_count: turnsCount,
      started_at: startedAt,
    });
    db.extractorRuns.finish(runId, {
      status,
      duration_ms: finishedAt - startedAt,
      error_message: error,
      finished_at: finishedAt,
    });
  };

  const commit = (
    id: string,
    runId: string,
    startedAt: number,
    turns: TurnRow[],
    baseVersion: number,
    result: ExtractionRunResult,
  ) => {
    const finishedAt = clock();
    db.raw.transaction(() => {
      const current = db.memory.get(id);
      if ((current?.state_version ?? 0) !== baseVersion) throw new StateConflictError();
      const applied = result.appliedOps.length > 0;
      if (applied) {
        db.memory.put({
          canonical_thread_id: id,
          state_json: JSON.stringify(result.nextState),
          state_version: result.nextState.stateVersion,
          updated_at: finishedAt,
        });
      }
      db.turns.markExtracted(
        turns.map((t) => t.turn_id),
        finishedAt,
      );
      if (applied && result.patch) {
        db.outbox.enqueue({
          patch_id: result.patch.patchId,
          canonical_thread_id: id,
          payload_json: JSON.stringify(result.patch),
          created_at: finishedAt,
        });
      }
      db.extractorRuns.insert({
        run_id: runId,
        canonical_thread_id: id,
        provider: result.output.provider,
        model: result.output.model,
        turns_count: turns.length,
        started_at: startedAt,
      });
      db.extractorRuns.finish(runId, {
        status: "succeeded",
        duration_ms: finishedAt - startedAt,
        finished_at: finishedAt,
      });
    })();
  };

  const execute = async (id: string, trigger: RunTrigger): Promise<RunOutcome> => {
    const at = clock();
    const turns = db.turns.listUnextracted(id);
    if (turns.length === 0) return { status: "skipped", reason: "no_turns" };

    const paused = pausedUntil(id, at);
    if (paused !== null) {
      schedule(id, paused - at, "idle");
      return { status: "skipped", reason: "paused", retryAt: paused };
    }
    if (trigger !== "manual") {
      const last = lastRunStart(id);
      if (last !== null && at - last < cooldownMs) {
        const retryAt = last + cooldownMs;
        schedule(id, retryAt - at, trigger);
        return { status: "skipped", reason: "cooldown", retryAt };
      }
    }

    const thread = db.threads.get(id);
    if (!thread) return { status: "skipped", reason: "no_turns" };
    const memoryRow = db.memory.get(id);
    const currentState: WorkingMemoryState = memoryRow
      ? (JSON.parse(memoryRow.state_json) as WorkingMemoryState)
      : emptyWorkingMemory(id, at);
    const baseVersion = memoryRow?.state_version ?? 0;
    const runId = newId();

    let result: ExtractionRunResult;
    try {
      result = await runExtraction({
        input: {
          canonicalThreadId: id,
          threadTitle: thread.title,
          repoKey: thread.repo_key,
          currentState,
          bufferedTurns: turns.map((t) => toNormalizedTurn(t, thread)),
        },
        now: at,
      });
      commit(id, runId, at, turns, baseVersion, result);
      opts.onCommit?.(id);
    } catch (error) {
      if (error instanceof StateConflictError) {
        recordFailure(id, runId, at, turns.length, "state_conflict", "skipped");
        schedule(id, 0, "idle");
        return { status: "skipped", reason: "state_conflict" };
      }
      const message = error instanceof Error ? error.message : String(error);
      recordFailure(id, runId, at, turns.length, message);
      return { status: "failed", runId, error: message };
    }
    return {
      status: "succeeded",
      runId,
      appliedOps: result.appliedOps.length,
      turnsCount: turns.length,
    };
  };

  const startRun = (id: string, trigger: RunTrigger): Promise<RunOutcome> => {
    const promise = execute(id, trigger)
      .catch(
        (error): RunOutcome => ({
          status: "failed",
          runId: "",
          error: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        inFlight.delete(id);
        // Post-run bookkeeping must never reject the run: callers awaiting it (and the
        // queued callers resolved from it) already have their outcome.
        try {
          drainQueue();
        } catch {
          // Entries left in the queue are retried on the next drain (whenIdle or a slot freeing).
        }
        try {
          // Turns that arrived during the run (or a failed run) get a fresh debounce.
          if (
            !disposed &&
            !timers.has(id) &&
            !pendingQueue.has(id) &&
            db.turns.listUnextracted(id).length > 0
          ) {
            schedule(id, idleMs, "idle");
          }
        } catch {
          // The unextracted turns are picked up by the next notifyTurn.
        }
      });
    inFlight.set(id, promise);
    return promise;
  };

  /** Starts queued threads while slots are free: manual first, then newest last_turn_at. */
  const drainQueue = () => {
    while (!disposed && inFlight.size < maxConcurrent && pendingQueue.size > 0) {
      let nextId: string | undefined;
      let nextManual = false;
      let nextRecency = -1;
      for (const [id, entry] of pendingQueue) {
        const manual = entry.trigger === "manual";
        const recency = db.threads.get(id)?.last_turn_at ?? 0;
        if (
          nextId === undefined ||
          (manual && !nextManual) ||
          (manual === nextManual && recency > nextRecency)
        ) {
          nextId = id;
          nextManual = manual;
          nextRecency = recency;
        }
      }
      const entry = pendingQueue.get(nextId!)!;
      pendingQueue.delete(nextId!);
      void startRun(nextId!, entry.trigger).then(
        (outcome) => {
          for (const resolve of entry.deferred) resolve(outcome);
        },
        (error) => {
          const failed: RunOutcome = {
            status: "failed",
            runId: "",
            error: error instanceof Error ? error.message : String(error),
          };
          for (const resolve of entry.deferred) resolve(failed);
        },
      );
    }
  };

  const run = (id: string, trigger: RunTrigger): Promise<RunOutcome> => {
    if (inFlight.has(id)) return Promise.resolve({ status: "skipped", reason: "in_flight" });
    if (disposed) return Promise.resolve({ status: "skipped", reason: "paused" });
    clearThreadTimer(id);
    if (inFlight.size < maxConcurrent) return startRun(id, trigger);
    const entry = pendingQueue.get(id) ?? { trigger, deferred: [] };
    if (TRIGGER_RANK[trigger] > TRIGGER_RANK[entry.trigger]) entry.trigger = trigger;
    pendingQueue.set(id, entry);
    return new Promise((resolve) => entry.deferred.push(resolve));
  };

  return {
    notifyTurn(id) {
      if (disposed) return;
      if (db.turns.listUnextracted(id).length >= ceiling) {
        void run(id, "ceiling");
        return;
      }
      // A queued thread already has a pending run; an idle timer would only duplicate it.
      if (pendingQueue.has(id)) return;
      schedule(id, idleMs, "idle");
    },
    refresh: (id) => run(id, "manual"),
    async whenIdle() {
      while (inFlight.size > 0 || (!disposed && pendingQueue.size > 0)) {
        if (inFlight.size === 0) drainQueue();
        await Promise.allSettled(inFlight.values());
        await Promise.resolve();
      }
    },
    dispose() {
      disposed = true;
      for (const id of Array.from(timers.keys())) clearThreadTimer(id);
      const waiting = Array.from(pendingQueue.values());
      pendingQueue.clear();
      for (const entry of waiting) {
        for (const resolve of entry.deferred) resolve({ status: "skipped", reason: "paused" });
      }
    },
  };
}
