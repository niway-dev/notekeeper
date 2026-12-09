import type { NormalizedTurn } from "@notekeeper/domain/working-memory";

import type { NotekeeperDb } from "../db/client";

/** Result of one ingestion pass of a single adapter. */
export interface IngestResult {
  /** Turns normalized and ready to buffer (already deduplicated against cursors). */
  turns: NormalizedTurn[];
  /** Thread metadata discovered during the pass, keyed by canonicalThreadId. */
  threads: ThreadMeta[];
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
