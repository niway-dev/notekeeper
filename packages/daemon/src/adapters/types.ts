import type { NormalizedTurn } from "@notekeeper/domain/working-memory";

import type { CursorRow, NotekeeperDb } from "../db/client";

/** How far back an adapter reads on its first run, when no cursor exists yet. */
export const DEFAULT_INITIAL_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/** A cursor change an adapter wants committed together with the turns it returned. */
export type CursorUpdate = Omit<CursorRow, "updated_at"> & { updated_at?: number };

/** Result of one ingestion pass of a single adapter. */
export interface IngestResult {
  /** Turns normalized and ready to buffer (already deduplicated against cursors). */
  turns: NormalizedTurn[];
  /** Thread metadata discovered during the pass, keyed by canonicalThreadId. */
  threads: ThreadMeta[];
  /**
   * Cursor positions to commit in the same transaction as `threads` and `turns`. Adapters never
   * write cursors themselves, so a failed persist cannot skip turns.
   */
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
  /** True when the source marks the thread archived. Absent means not archived. */
  archived?: boolean;
}

/** Context handed to every adapter by the manager. */
export interface AdapterContext {
  db: NotekeeperDb;
  machineId: string;
  /** Provider session ids owned by T3 Code, used by other adapters for dedup. */
  ownedProviderSessionIds: ReadonlySet<string>;
  log: (level: "info" | "warn" | "error", message: string) => void;
}

export interface SourceAdapter {
  readonly source: NormalizedTurn["source"];
  /** Run one incremental pass starting from persisted cursors. Must be idempotent. */
  ingest(ctx: AdapterContext): Promise<IngestResult>;
  /** Provider session ids this adapter owns (empty for most adapters). */
  ownedSessionIds?(ctx: AdapterContext): Promise<ReadonlySet<string>>;
  /** Start filesystem watching; returns a stop function. */
  watch(onChange: () => void): () => void;
}
