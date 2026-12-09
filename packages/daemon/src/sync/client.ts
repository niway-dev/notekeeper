import { MemoryItemSchema, PatchOpSchema, type PatchOp } from "@notekeeper/domain/working-memory";
import { z } from "zod";

export interface SyncThreadMeta {
  canonicalThreadId: string;
  source: string;
  repoKey: string;
  branch: string | null;
  title: string;
  lastTurnAt: number;
  hostname: string;
  platform: string;
  daemonVersion: string;
  archived?: boolean;
}

export interface SyncRequest {
  patchId: string;
  machineId: string;
  threadMeta: SyncThreadMeta;
  brief: string | null;
  ops: PatchOp[];
  knownStateVersion: number;
}

export const SyncResponseSchema = z.object({
  status: z.enum(["applied", "duplicate"]),
  stateVersion: z.number().int().nonnegative(),
  humanEditedItems: z.array(MemoryItemSchema),
  humanRemovedItemIds: z.array(z.string()).default([]),
  humanBrief: z
    .object({ brief: z.string(), editedByHuman: z.literal(true) })
    .nullable()
    .default(null),
});
export type SyncResponse = z.infer<typeof SyncResponseSchema>;

export const PendingRefreshesSchema = z.object({ canonicalThreadIds: z.array(z.string()) });

export const AckRefreshResponseSchema = z.object({ cleared: z.boolean() });

/** Re-exported so wire-body builders can validate ops without importing the domain twice. */
export const SyncOpsSchema = z.array(PatchOpSchema);

export type SyncErrorKind = "unauthorized" | "http" | "network" | "protocol";

export class SyncError extends Error {
  constructor(
    readonly kind: SyncErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "SyncError";
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SyncClientOptions {
  siteUrl: string;
  token: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

export interface SyncClient {
  sync(request: SyncRequest): Promise<SyncResponse>;
  pendingRefreshes(machineId: string): Promise<string[]>;
  /** Clears a refresh request that produced no patch. Resolves to whether Convex cleared it. */
  ackRefresh(canonicalThreadId: string, machineId: string): Promise<boolean>;
}

export function createSyncClient(options: SyncClientOptions): SyncClient {
  const base = options.siteUrl.replace(/\/+$/, "");
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 15_000;

  const call = async <T>(path: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> => {
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        ...init,
        headers: {
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          Authorization: `Bearer ${options.token}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SyncError("network", message);
    }
    if (response.status === 401) {
      throw new SyncError("unauthorized", "401 unauthorized", 401);
    }
    if (!response.ok) {
      throw new SyncError("http", `HTTP ${response.status}`, response.status);
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new SyncError("protocol", "response body is not valid JSON", response.status);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new SyncError("protocol", `invalid response shape: ${parsed.error.message}`);
    }
    return parsed.data;
  };

  return {
    sync: (request) =>
      call("/api/sync", { method: "POST", body: JSON.stringify(request) }, SyncResponseSchema),
    async pendingRefreshes(machineId) {
      const result = await call(
        `/api/pending-refreshes?machineId=${encodeURIComponent(machineId)}`,
        { method: "GET" },
        PendingRefreshesSchema,
      );
      return result.canonicalThreadIds;
    },
    async ackRefresh(canonicalThreadId, machineId) {
      const result = await call(
        "/api/ack-refresh",
        { method: "POST", body: JSON.stringify({ canonicalThreadId, machineId }) },
        AckRefreshResponseSchema,
      );
      return result.cleared;
    },
  };
}
