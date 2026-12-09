import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { resolveDbPath } from "../config";

// NOTE: the plan names Reylo for typed .sql modules, but Reylo needs TypeScript 7.1 (beta),
// Node 24 and a live dev database. This is a small typed loader over bun:sqlite instead:
// named `-- name: x` statements in db/queries/*.sql, wrapped by typed functions below.

export interface CursorRow {
  source: string;
  cursor_key: string;
  file_path: string;
  byte_offset: number;
  last_timestamp: string | null;
  last_id: string | null;
  mtime_ms: number;
  updated_at: number;
}

export interface ThreadRow {
  canonical_thread_id: string;
  source: string;
  native_id: string;
  repo_key: string;
  workspace_path: string | null;
  branch: string | null;
  title: string;
  machine_id: string;
  archived: number;
  last_turn_at: number;
  updated_at: number;
}

export interface TurnRow {
  turn_id: string;
  canonical_thread_id: string;
  user_message_id: string;
  user_text: string;
  assistant_message_id: string;
  assistant_text: string;
  assistant_model: string | null;
  turn_created_at: number;
  ingested_at: number;
  extracted_at: number | null;
}

export type NewTurn = Omit<TurnRow, "extracted_at" | "ingested_at"> & { ingested_at?: number };

export interface MemoryCacheRow {
  canonical_thread_id: string;
  state_json: string;
  state_version: number;
  /** Last Convex `stateVersion` this machine acknowledged through a sync response. */
  last_synced_version: number;
  /** 1 once Convex reported a human-edited brief; 0 otherwise. */
  brief_edited_by_human: number;
  updated_at: number;
}

/** Sync columns are optional: omitted (or null) values keep what is already stored. */
export type PutMemoryCacheInput = Pick<
  MemoryCacheRow,
  "canonical_thread_id" | "state_json" | "state_version"
> & {
  updated_at?: number;
  last_synced_version?: number | null;
  brief_edited_by_human?: number | null;
};

export interface OutboxRow {
  patch_id: string;
  canonical_thread_id: string;
  payload_json: string;
  attempts: number;
  next_retry_at: number;
  last_error: string | null;
  created_at: number;
  synced_at: number | null;
}

export type ExtractorRunStatus = "running" | "succeeded" | "failed" | "skipped";

export interface ExtractorRunRow {
  run_id: string;
  canonical_thread_id: string;
  status: ExtractorRunStatus;
  provider: string;
  model: string;
  turns_count: number;
  duration_ms: number | null;
  error_message: string | null;
  started_at: number;
  finished_at: number | null;
}

export interface NewExtractorRun {
  run_id: string;
  canonical_thread_id: string;
  provider: string;
  model: string;
  turns_count: number;
  started_at?: number;
}

export interface FinishExtractorRun {
  status: Exclude<ExtractorRunStatus, "running">;
  duration_ms?: number | null;
  error_message?: string | null;
  finished_at?: number;
}

export interface BackoffOptions {
  baseMs: number;
  maxMs: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { baseMs: 5_000, maxMs: 15 * 60_000 };

/** Delay before retry number `attempts` (1-based): base * 2^(attempts-1), capped. */
export function backoffDelayMs(attempts: number, opts: BackoffOptions = DEFAULT_BACKOFF): number {
  const exponent = Math.min(Math.max(attempts - 1, 0), 30);
  return Math.min(opts.baseMs * 2 ** exponent, opts.maxMs);
}

const SCHEMA_URL = new URL("./schema.sql", import.meta.url);
const QUERY_FILES = ["cursors", "threads", "turns", "memory", "outbox"] as const;

function loadQueries(): Map<string, string> {
  const queries = new Map<string, string>();
  for (const file of QUERY_FILES) {
    const text = readFileSync(new URL(`./queries/${file}.sql`, import.meta.url), "utf8");
    for (const chunk of text.split(/^-- name:\s*/m).slice(1)) {
      const newline = chunk.indexOf("\n");
      const name = chunk.slice(0, newline).trim();
      if (queries.has(name)) throw new Error(`Duplicate query name: ${name}`);
      queries.set(name, chunk.slice(newline + 1).trim());
    }
  }
  return queries;
}

const MEMORY_CACHE_SYNC_COLUMNS = [
  ["last_synced_version", "INTEGER NOT NULL DEFAULT 0"],
  ["brief_edited_by_human", "INTEGER NOT NULL DEFAULT 0"],
] as const;

type Params = Record<string, string | number | bigint | boolean | null>;

export interface NotekeeperDb {
  readonly raw: Database;
  migrate(): void;
  close(): void;
  cursors: {
    get(source: string, cursorKey: string): CursorRow | null;
    upsert(row: Omit<CursorRow, "updated_at"> & { updated_at?: number }): void;
  };
  threads: {
    get(canonicalThreadId: string): ThreadRow | null;
    upsert(row: Omit<ThreadRow, "updated_at"> & { updated_at?: number }): void;
  };
  turns: {
    /** Returns true when the turn was inserted, false when turn_id already existed. */
    insertIfAbsent(turn: NewTurn): boolean;
    listUnextracted(canonicalThreadId: string): TurnRow[];
    markExtracted(turnIds: readonly string[], extractedAt?: number): void;
  };
  memory: {
    get(canonicalThreadId: string): MemoryCacheRow | null;
    put(row: PutMemoryCacheInput): void;
  };
  outbox: {
    /** Returns true when enqueued, false when patch_id already existed. */
    enqueue(patch: {
      patch_id: string;
      canonical_thread_id: string;
      payload_json: string;
      created_at?: number;
    }): boolean;
    listDue(now?: number, limit?: number): OutboxRow[];
    markSynced(patchId: string, syncedAt?: number): void;
    markFailed(patchId: string, error: string, now?: number, backoff?: BackoffOptions): void;
    get(patchId: string): OutboxRow | null;
  };
  extractorRuns: {
    insert(run: NewExtractorRun): void;
    finish(runId: string, result: FinishExtractorRun): void;
    get(runId: string): ExtractorRunRow | null;
  };
}

export function openDb(path: string = resolveDbPath()): NotekeeperDb {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  // strict: named params bind without the ":" prefix and unbound params throw.
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA foreign_keys = ON");

  const sql = loadQueries();
  const text = (name: string): string => {
    const q = sql.get(name);
    if (!q) throw new Error(`Unknown query: ${name}`);
    return q;
  };
  const one = <T>(name: string, params: Params): T | null =>
    (db.query(text(name)).get(params) as T | null) ?? null;
  const all = <T>(name: string, params: Params): T[] => db.query(text(name)).all(params) as T[];
  const exec = (name: string, params: Params): number => db.query(text(name)).run(params).changes;
  const now = () => Date.now();

  // CREATE TABLE IF NOT EXISTS leaves an older table untouched, so columns added later
  // are applied here, only when missing (idempotent).
  const addMissingColumns = (table: string, columns: readonly (readonly [string, string])[]) => {
    const present = new Set(
      (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
    );
    for (const [name, definition] of columns) {
      if (!present.has(name)) db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  };

  return {
    raw: db,
    migrate() {
      db.exec(readFileSync(SCHEMA_URL, "utf8"));
      addMissingColumns("memory_cache", MEMORY_CACHE_SYNC_COLUMNS);
    },
    close() {
      db.close();
    },
    cursors: {
      get: (source, cursor_key) => one("getCursor", { source, cursor_key }),
      upsert: (row) => void exec("upsertCursor", { ...row, updated_at: row.updated_at ?? now() }),
    },
    threads: {
      get: (canonical_thread_id) => one("getThread", { canonical_thread_id }),
      upsert: (row) => void exec("upsertThread", { ...row, updated_at: row.updated_at ?? now() }),
    },
    turns: {
      insertIfAbsent: (turn) =>
        exec("insertTurnIfAbsent", { ...turn, ingested_at: turn.ingested_at ?? now() }) > 0,
      listUnextracted: (canonical_thread_id) =>
        all("listUnextractedTurns", { canonical_thread_id }),
      markExtracted(turnIds, extractedAt = now()) {
        db.transaction(() => {
          for (const turn_id of turnIds)
            exec("markTurnExtracted", { turn_id, extracted_at: extractedAt });
        })();
      },
    },
    memory: {
      get: (canonical_thread_id) => one("getMemoryCache", { canonical_thread_id }),
      put: (row) =>
        void exec("putMemoryCache", {
          ...row,
          last_synced_version: row.last_synced_version ?? null,
          brief_edited_by_human: row.brief_edited_by_human ?? null,
          updated_at: row.updated_at ?? now(),
        }),
    },
    outbox: {
      enqueue: (patch) =>
        exec("enqueueOutbox", { ...patch, created_at: patch.created_at ?? now() }) > 0,
      listDue: (at = now(), limit = 100) => all("listDueOutbox", { now: at, limit }),
      markSynced: (patch_id, synced_at = now()) =>
        void exec("markOutboxSynced", { patch_id, synced_at }),
      markFailed(patch_id, error, at = now(), backoff = DEFAULT_BACKOFF) {
        const row = one<OutboxRow>("getOutbox", { patch_id });
        if (!row) return;
        exec("markOutboxFailed", {
          patch_id,
          last_error: error,
          next_retry_at: at + backoffDelayMs(row.attempts + 1, backoff),
        });
      },
      get: (patch_id) => one("getOutbox", { patch_id }),
    },
    extractorRuns: {
      insert: (run) =>
        void exec("insertExtractorRun", {
          ...run,
          status: "running",
          started_at: run.started_at ?? now(),
        }),
      finish: (run_id, r) =>
        void exec("finishExtractorRun", {
          run_id,
          status: r.status,
          duration_ms: r.duration_ms ?? null,
          error_message: r.error_message ?? null,
          finished_at: r.finished_at ?? now(),
        }),
      get: (run_id) => one("getExtractorRun", { run_id }),
    },
  };
}
