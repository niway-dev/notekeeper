import { PatchOpSchema } from "@notekeeper/domain/working-memory";
import { z } from "zod";

/**
 * Wire contract of `POST {siteUrl}/api/sync`, shared by the Convex HTTP route
 * and the daemon client. Response: `{ status, stateVersion, humanEditedItems,
 * humanRemovedItemIds, humanBrief }`.
 */
export const ThreadMetaSchema = z.object({
  canonicalThreadId: z.string().min(1),
  source: z.enum(["t3code", "claude-code", "codex"]),
  repoKey: z.string().min(1),
  branch: z.string().nullable(),
  title: z.string(),
  lastTurnAt: z.number(),
  hostname: z.string(),
  platform: z.string(),
  daemonVersion: z.string(),
  archived: z.boolean().optional(),
});
export type ThreadMeta = z.infer<typeof ThreadMetaSchema>;

export const SyncRequestSchema = z.object({
  patchId: z.string().min(1),
  machineId: z.string().min(1),
  threadMeta: ThreadMetaSchema,
  brief: z.string().nullable(),
  ops: z.array(PatchOpSchema),
  knownStateVersion: z.number().int().nonnegative(),
});
export type SyncRequest = z.infer<typeof SyncRequestSchema>;

/** Wire contract of `POST {siteUrl}/api/ack-refresh`. Response: `{ cleared: boolean }`. */
export const AckRefreshRequestSchema = z.object({
  canonicalThreadId: z.string().min(1),
  machineId: z.string().min(1),
});
export type AckRefreshRequest = z.infer<typeof AckRefreshRequestSchema>;
