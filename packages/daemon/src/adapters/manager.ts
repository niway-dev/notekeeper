import type { NormalizedTurn } from "@notekeeper/domain/working-memory";

import type { NewTurn, NotekeeperDb, ThreadRow } from "../db/client";
import type { AdapterContext, IngestResult, SourceAdapter, ThreadMeta } from "./types";

export type AdapterLog = AdapterContext["log"];

export interface RunOnceResult {
  /** Turns newly inserted into the buffer by this pass (duplicates are not counted). */
  turnsIngested: number;
  /** Newly inserted turns per adapter source. Every adapter has an entry, 0 when it failed. */
  perSource: Record<string, number>;
}

export interface AdapterManagerOptions {
  db: NotekeeperDb;
  machineId: string;
  adapters: readonly SourceAdapter[];
  log: AdapterLog;
  /** Quiet period after a watcher fires before a pass runs. Defaults to 1000 ms. */
  debounceMs?: number;
  /** Called after each pass with the threads that received new turns. */
  onIngested?: (canonicalThreadIds: string[]) => void;
}

export interface AdapterManager {
  /** Runs one ingestion pass over every adapter. Passes never overlap. */
  runOnce(): Promise<RunOnceResult>;
  /** Starts every adapter's watcher; the returned function stops them all. */
  start(): () => void;
}

const DEFAULT_DEBOUNCE_MS = 1_000;
const T3_SOURCE = "t3code";

export function createAdapterManager(options: AdapterManagerOptions): AdapterManager {
  const { db, machineId, log } = options;
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  // T3 Code owns the sessions the other adapters must skip, so it goes first.
  const adapters = [...options.adapters].sort(
    (a, b) => Number(b.source === T3_SOURCE) - Number(a.source === T3_SOURCE),
  );

  // Every pass and every other unit of work runs through this chain, so passes never overlap.
  let lock: Promise<unknown> = Promise.resolve();
  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = lock.then(task);
    lock = run.catch(() => undefined);
    return run;
  }

  function makeContext(owned: ReadonlySet<string>): AdapterContext {
    return { db, machineId, ownedProviderSessionIds: owned, log };
  }

  async function collectOwnedSessionIds(): Promise<Set<string>> {
    const owned = new Set<string>();
    const ctx = makeContext(new Set());
    for (const adapter of adapters) {
      if (!adapter.ownedSessionIds) continue;
      try {
        for (const id of await adapter.ownedSessionIds(ctx)) owned.add(id);
      } catch (error) {
        log("error", `${adapter.source}: ownedSessionIds failed: ${describe(error)}`);
      }
    }
    return owned;
  }

  /**
   * Writes threads first (turns reference them by foreign key), then the turns, then the cursors,
   * all in one transaction: a failure leaves the cursors where they were.
   */
  function persist(result: IngestResult, touched: Set<string>): number {
    // Collected locally and merged only after the commit: a rolled-back pass must not notify.
    const inserted = new Set<string>();
    const count = db.raw.transaction(() => {
      inserted.clear();
      for (const thread of result.threads) db.threads.upsert(toThreadRow(thread, machineId));
      let n = 0;
      for (const turn of result.turns) {
        if (db.turns.insertIfAbsent(toNewTurn(turn))) {
          n += 1;
          inserted.add(turn.canonicalThreadId);
        }
      }
      for (const cursor of result.cursors) db.cursors.upsert(cursor);
      return n;
    })();
    for (const id of inserted) touched.add(id);
    return count;
  }

  async function runPass(): Promise<RunOnceResult> {
    const owned = await collectOwnedSessionIds();
    const ctx = makeContext(owned);
    const perSource: Record<string, number> = {};
    let turnsIngested = 0;
    const touched = new Set<string>();

    for (const adapter of adapters) {
      perSource[adapter.source] ??= 0;
      try {
        const result = await adapter.ingest(ctx);
        const inserted = persist(result, touched);
        perSource[adapter.source] = (perSource[adapter.source] ?? 0) + inserted;
        turnsIngested += inserted;
      } catch (error) {
        log("error", `${adapter.source}: ingest failed: ${describe(error)}`);
      }
    }

    if (touched.size > 0) {
      try {
        options.onIngested?.([...touched]);
      } catch (error) {
        log("error", `onIngested failed: ${describe(error)}`);
      }
    }
    return { turnsIngested, perSource };
  }

  return {
    runOnce: () => serialize(runPass),

    start() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let queued = false;
      let stopped = false;
      // Declared before any watcher starts: a watcher may fire synchronously.
      const stops = adapters.map((adapter) => adapter.watch(() => schedule()));

      // Changes that arrive while a pass is waiting are folded into that pass.
      const fire = () => {
        if (queued) return;
        queued = true;
        void serialize(() => {
          queued = false;
          return runPass();
        }).catch((error: unknown) => log("error", `pass failed: ${describe(error)}`));
      };

      function schedule() {
        if (stopped) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          if (!stopped) fire();
        }, debounceMs);
      }

      // Catch up on whatever accumulated while the daemon was not running.
      fire();

      return () => {
        stopped = true;
        clearTimeout(timer);
        for (const stop of stops) stop();
      };
    },
  };
}

function toThreadRow(meta: ThreadMeta, machineId: string): Omit<ThreadRow, "updated_at"> {
  return {
    canonical_thread_id: meta.canonicalThreadId,
    source: meta.source,
    native_id: meta.nativeId,
    repo_key: meta.repoKey,
    workspace_path: meta.workspacePath,
    branch: meta.branch,
    title: meta.title,
    machine_id: machineId,
    archived: meta.archived ? 1 : 0,
    last_turn_at: meta.lastTurnAt,
  };
}

function toNewTurn(turn: NormalizedTurn): NewTurn {
  return {
    turn_id: turn.turnId,
    canonical_thread_id: turn.canonicalThreadId,
    user_message_id: turn.userMessage.id,
    user_text: turn.userMessage.text,
    assistant_message_id: turn.assistantMessage.id,
    assistant_text: turn.assistantMessage.text,
    assistant_model: turn.assistantMessage.model ?? null,
    turn_created_at: turn.userMessage.createdAt,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
