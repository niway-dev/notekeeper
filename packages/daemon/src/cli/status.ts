import type { NotekeeperDb } from "../db/client";

export interface StatusReport {
  threads: number;
  bufferedTurns: number;
  pendingOutbox: number;
  lastSyncedAt: number | null;
  lastError: string | null;
}

function count(db: NotekeeperDb, sql: string): number {
  return (db.raw.query(sql).get() as { n: number }).n;
}

export function collectStatus(db: NotekeeperDb): StatusReport {
  const lastSynced = db.raw.query("SELECT MAX(synced_at) AS at FROM sync_outbox").get() as {
    at: number | null;
  };
  const lastError = db.raw
    .query(
      "SELECT last_error AS error FROM sync_outbox WHERE synced_at IS NULL AND last_error IS NOT NULL ORDER BY created_at DESC LIMIT 1",
    )
    .get() as { error: string } | null;
  return {
    threads: count(db, "SELECT COUNT(*) AS n FROM threads"),
    bufferedTurns: count(db, "SELECT COUNT(*) AS n FROM turns_buffer WHERE extracted_at IS NULL"),
    pendingOutbox: count(db, "SELECT COUNT(*) AS n FROM sync_outbox WHERE synced_at IS NULL"),
    lastSyncedAt: lastSynced.at,
    lastError: lastError?.error ?? null,
  };
}

export function formatStatus(report: StatusReport): string[] {
  const lastSync =
    report.lastSyncedAt === null ? "never" : new Date(report.lastSyncedAt).toISOString();
  return [
    `threads:         ${report.threads}`,
    `buffered turns:  ${report.bufferedTurns}`,
    `pending outbox:  ${report.pendingOutbox}`,
    `last sync:       ${lastSync}`,
    `last error:      ${report.lastError ?? "none"}`,
  ];
}

/** Most recently active thread, or null when nothing was discovered yet. */
export function latestThreadId(db: NotekeeperDb): string | null {
  const row = db.raw
    .query("SELECT canonical_thread_id AS id FROM threads ORDER BY last_turn_at DESC LIMIT 1")
    .get() as { id: string } | null;
  return row?.id ?? null;
}
