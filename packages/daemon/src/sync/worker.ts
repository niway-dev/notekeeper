import { hostname as osHostname } from "node:os";

import {
  MemoryPatchSchema,
  emptyWorkingMemory,
  type MemoryItem,
  type MemoryPatch,
  type WorkingMemoryState,
} from "@notekeeper/domain/working-memory";

import type { BackoffOptions, NotekeeperDb, OutboxRow } from "../db/client";
import { SyncError, type SyncClient, type SyncRequest, type SyncResponse } from "./client";

/** Backoff per plan: min(300_000, 2_000 * 2 ** attempts), attempts counted before the failure. */
export const SYNC_BACKOFF: BackoffOptions = { baseMs: 2_000, maxMs: 300_000 };

export const MAX_PAYLOAD_BYTES = 64 * 1024;

/** Keys that would indicate raw turn text leaking into an outbox payload. */
const FORBIDDEN_KEYS = new Set([
  "user_text",
  "assistant_text",
  "usertext",
  "assistanttext",
  "usermessage",
  "assistantmessage",
  "rawtext",
  "raw_text",
  "turns",
  "bufferedturns",
  "transcript",
]);

export class PayloadGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayloadGuardError";
  }
}

function findForbiddenKey(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const v of value) {
      const hit = findForbiddenKey(v);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase())) return key;
      const hit = findForbiddenKey(v);
      if (hit) return hit;
    }
  }
  return null;
}

/** Throws unless the payload is a size-bounded, well-shaped MemoryPatch with no raw turn text. */
export function assertPayloadSafe(payloadJson: string): MemoryPatch {
  if (Buffer.byteLength(payloadJson, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new PayloadGuardError(`payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(payloadJson);
  } catch {
    throw new PayloadGuardError("payload is not valid JSON");
  }
  const forbidden = findForbiddenKey(raw);
  if (forbidden) throw new PayloadGuardError(`payload contains raw-text field "${forbidden}"`);
  const parsed = MemoryPatchSchema.strict().safeParse(raw);
  if (!parsed.success)
    throw new PayloadGuardError(`payload shape invalid: ${parsed.error.message}`);
  return parsed.data;
}

export interface OutboxSyncWorkerOptions {
  db: NotekeeperDb;
  client: SyncClient;
  machineId: string;
  daemonVersion: string;
  /** Called when the web app asked for an immediate refresh of a thread. */
  onRefreshRequested?: (
    canonicalThreadId: string,
  ) => void | { enqueuedPatch: boolean } | Promise<void | { enqueuedPatch: boolean }>;
  log?: (level: "info" | "warn" | "error", message: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  hostname?: string;
  platform?: string;
  pollMs?: number;
  heartbeatMs?: number;
  batchSize?: number;
}

export interface FlushResult {
  sent: number;
  failed: number;
  paused: boolean;
}

export interface OutboxSyncWorker {
  start(): void;
  stop(): void;
  /** Requests a flush as soon as possible (call after the scheduler commits a patch). */
  wake(): void;
  /** Sends every due row, oldest first. Serialised; concurrent calls share the running flush. */
  flush(): Promise<FlushResult>;
  /** Polls pending refreshes once and invokes onRefreshRequested for each thread. */
  checkRefreshes(): Promise<string[]>;
  readonly paused: boolean;
  resume(): void;
}

const UNAUTHORIZED_HELP =
  "Convex rejected the sync token (401). Sync is paused and no outbox rows were dropped. " +
  "Check that NOTEKEEPER_TOKEN in ~/.config/notekeeper/config.json matches the value set with " +
  "`npx convex env set NOTEKEEPER_TOKEN <token>`, then restart `notekeeper up`.";

export function createOutboxSyncWorker(options: OutboxSyncWorkerOptions): OutboxSyncWorker {
  const { db, client, machineId } = options;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const log = options.log ?? (() => {});
  const pollMs = options.pollMs ?? 5_000;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const batchSize = options.batchSize ?? 50;
  const host = options.hostname ?? osHostname();
  const platform = options.platform ?? process.platform;

  let paused = false;
  let running = false;
  let pollTimer: unknown = null;
  let heartbeatTimer: unknown = null;
  let inFlight: Promise<FlushResult> | null = null;
  let wakePending = false;

  const buildRequest = (patch: MemoryPatch): SyncRequest => {
    const thread = db.threads.get(patch.canonicalThreadId);
    if (!thread) throw new PayloadGuardError(`unknown thread ${patch.canonicalThreadId}`);
    const briefOp = [...patch.ops].reverse().find((op) => op.op === "set_brief");
    const cached = db.memory.get(patch.canonicalThreadId);
    return {
      patchId: patch.patchId,
      machineId,
      threadMeta: {
        canonicalThreadId: thread.canonical_thread_id,
        source: thread.source,
        repoKey: thread.repo_key,
        branch: thread.branch,
        title: thread.title,
        lastTurnAt: thread.last_turn_at,
        hostname: host,
        platform,
        daemonVersion: options.daemonVersion,
        archived: thread.archived === 1,
      },
      brief: briefOp?.op === "set_brief" ? briefOp.brief : null,
      ops: patch.ops,
      knownStateVersion: cached?.last_synced_version ?? 0,
    };
  };

  /**
   * Reconciles server-held human changes (edited items, removed items, brief) into memory_cache
   * and records the Convex version this machine has now seen. Runs on every 200 sync response.
   */
  const mergeHumanEdits = (canonicalThreadId: string, response: SyncResponse) => {
    db.raw.transaction(() => {
      const row = db.memory.get(canonicalThreadId);
      if (
        row === null &&
        response.humanEditedItems.length === 0 &&
        response.humanRemovedItemIds.length === 0 &&
        response.humanBrief === null
      ) {
        return;
      }
      const state: WorkingMemoryState = row
        ? (JSON.parse(row.state_json) as WorkingMemoryState)
        : emptyWorkingMemory(canonicalThreadId, now());
      let items = [...state.items];
      let brief = state.brief;
      let briefEdited: number | null = null;
      let changed = false;

      if (response.humanRemovedItemIds.length > 0) {
        const removed = new Set(response.humanRemovedItemIds);
        const kept = items.filter((i) => !removed.has(i.id));
        if (kept.length < items.length) {
          items = kept;
          changed = true;
        }
      }
      for (const incoming of response.humanEditedItems) {
        const merged: MemoryItem = { ...incoming, editedByHuman: true };
        const idx = items.findIndex((i) => i.id === merged.id);
        if (idx === -1) {
          items.push(merged);
          changed = true;
        } else if (JSON.stringify(items[idx]) !== JSON.stringify(merged)) {
          items[idx] = merged;
          changed = true;
        }
      }
      if (response.humanBrief !== null && response.humanBrief.brief !== brief) {
        brief = response.humanBrief.brief;
        briefEdited = 1;
        changed = true;
      }

      const nextSyncedVersion = Math.max(row?.last_synced_version ?? 0, response.stateVersion);
      const at = now();
      if (changed) {
        // Strictly increase so a concurrent extraction run sees a state conflict and re-runs.
        const nextVersion = Math.max((row?.state_version ?? 0) + 1, response.stateVersion);
        db.memory.put({
          canonical_thread_id: canonicalThreadId,
          state_json: JSON.stringify({
            ...state,
            brief,
            items,
            stateVersion: nextVersion,
            updatedAt: at,
          }),
          state_version: nextVersion,
          last_synced_version: nextSyncedVersion,
          brief_edited_by_human: briefEdited ?? row?.brief_edited_by_human ?? 0,
          updated_at: at,
        });
      } else if (row !== null && nextSyncedVersion > row.last_synced_version) {
        db.memory.put({ ...row, last_synced_version: nextSyncedVersion });
      }
    })();
  };

  const sendRow = async (row: OutboxRow): Promise<"sent" | "failed" | "paused" | "stop"> => {
    let request: SyncRequest;
    try {
      request = buildRequest(assertPayloadSafe(row.payload_json));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", `outbox ${row.patch_id} not sent: ${message}`);
      db.outbox.markFailed(row.patch_id, message, now(), SYNC_BACKOFF);
      return "failed";
    }
    try {
      const response = await client.sync(request);
      db.raw.transaction(() => {
        mergeHumanEdits(row.canonical_thread_id, response);
        db.outbox.markSynced(row.patch_id, now());
      })();
      if (response.status === "duplicate") log("info", `patch ${row.patch_id} already applied`);
      return "sent";
    } catch (error) {
      if (error instanceof SyncError && error.kind === "unauthorized") {
        paused = true;
        log("error", UNAUTHORIZED_HELP);
        return "paused";
      }
      const message = error instanceof Error ? error.message : String(error);
      db.outbox.markFailed(row.patch_id, message, now(), SYNC_BACKOFF);
      log("warn", `sync of ${row.patch_id} failed (will retry): ${message}`);
      // Network/5xx: later rows would fail the same way and FIFO order must hold.
      const transient =
        error instanceof SyncError && (error.kind === "network" || (error.status ?? 500) >= 500);
      return transient ? "stop" : "failed";
    }
  };

  const doFlush = async (): Promise<FlushResult> => {
    const result: FlushResult = { sent: 0, failed: 0, paused };
    if (paused) return result;
    for (;;) {
      const due = db.outbox.listDue(now(), batchSize);
      if (due.length === 0) break;
      let progressed = false;
      for (const row of due) {
        const outcome = await sendRow(row);
        if (outcome === "sent") {
          result.sent++;
          progressed = true;
        } else if (outcome === "failed") {
          result.failed++;
        } else if (outcome === "paused") {
          result.paused = true;
          return result;
        } else {
          result.failed++;
          return result;
        }
      }
      // Failed rows moved their next_retry_at forward, so re-listing makes progress or ends.
      if (!progressed && due.length < batchSize) break;
    }
    return result;
  };

  const flush = (): Promise<FlushResult> => {
    if (inFlight) {
      wakePending = true;
      return inFlight;
    }
    inFlight = doFlush().finally(() => {
      inFlight = null;
      if (wakePending && running) {
        wakePending = false;
        void flush();
      }
    });
    return inFlight;
  };

  const checkRefreshes = async (): Promise<string[]> => {
    if (paused) return [];
    let ids: string[];
    try {
      ids = await client.pendingRefreshes(machineId);
    } catch (error) {
      if (error instanceof SyncError && error.kind === "unauthorized") {
        paused = true;
        log("error", UNAUTHORIZED_HELP);
      } else {
        log("warn", `refresh poll failed: ${error instanceof Error ? error.message : error}`);
      }
      return [];
    }
    for (const id of ids) {
      let outcome: void | { enqueuedPatch: boolean };
      try {
        outcome = await options.onRefreshRequested?.(id);
      } catch (error) {
        // No ack: Convex keeps the request and the next poll retries it.
        log("warn", `refresh of ${id} failed: ${error instanceof Error ? error.message : error}`);
        continue;
      }
      // A queued patch clears the request when it syncs; only a no-patch refresh needs the ack.
      if (outcome && outcome.enqueuedPatch === false) {
        try {
          await client.ackRefresh(id, machineId);
        } catch (error) {
          if (error instanceof SyncError && error.kind === "unauthorized") {
            paused = true;
            log("error", UNAUTHORIZED_HELP);
            break;
          }
          log(
            "warn",
            `ack of refresh ${id} failed: ${error instanceof Error ? error.message : error}`,
          );
        }
      }
    }
    return ids;
  };

  const schedulePoll = () => {
    if (!running) return;
    pollTimer = setTimer(() => {
      void flush().finally(schedulePoll);
    }, pollMs);
  };
  const scheduleHeartbeat = () => {
    if (!running) return;
    heartbeatTimer = setTimer(() => {
      void checkRefreshes().finally(scheduleHeartbeat);
    }, heartbeatMs);
  };

  return {
    start() {
      if (running) return;
      running = true;
      void flush();
      schedulePoll();
      scheduleHeartbeat();
    },
    stop() {
      running = false;
      if (pollTimer !== null) clearTimer(pollTimer);
      if (heartbeatTimer !== null) clearTimer(heartbeatTimer);
      pollTimer = heartbeatTimer = null;
    },
    wake() {
      if (running) void flush();
    },
    flush,
    checkRefreshes,
    get paused() {
      return paused;
    },
    resume() {
      paused = false;
    },
  };
}
