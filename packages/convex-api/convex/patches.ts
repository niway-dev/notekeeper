import { PatchOpSchema, type PatchOp } from "@notekeeper/domain/working-memory";
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { assertToken } from "./auth";
import { sourceValidator } from "./schema";
import {
  applyPatchToThread,
  findThread,
  humanBriefSince,
  humanEditedItemsSince,
  humanRemovedItemIdsSince,
} from "./store";

const syncArgs = {
  patchId: v.string(),
  machineId: v.string(),
  threadMeta: v.object({
    canonicalThreadId: v.string(),
    source: sourceValidator,
    repoKey: v.string(),
    branch: v.union(v.string(), v.null()),
    title: v.string(),
    lastTurnAt: v.number(),
    hostname: v.string(),
    platform: v.string(),
    daemonVersion: v.string(),
    archived: v.optional(v.boolean()),
  }),
  brief: v.union(v.string(), v.null()),
  // Shape and length limits are enforced by the domain zod schema below.
  ops: v.array(v.any()),
  knownStateVersion: v.number(),
};

interface SyncArgs {
  patchId: string;
  machineId: string;
  threadMeta: {
    canonicalThreadId: string;
    source: "t3code" | "claude-code" | "codex";
    repoKey: string;
    branch: string | null;
    title: string;
    lastTurnAt: number;
    hostname: string;
    platform: string;
    daemonVersion: string;
    archived?: boolean | undefined;
  };
  brief: string | null;
  ops: unknown[];
  knownStateVersion: number;
}

export interface SyncResult {
  status: "applied" | "duplicate";
  stateVersion: number;
  humanEditedItems: Awaited<ReturnType<typeof humanEditedItemsSince>>;
  humanRemovedItemIds: string[];
  humanBrief: ReturnType<typeof humanBriefSince>;
}

/**
 * Idempotent on `patchId`. Applies the extractor ops through the domain
 * reducer, which refuses any op that touches an `editedByHuman` item.
 */
async function applyFromDaemonCore(ctx: MutationCtx, args: SyncArgs): Promise<SyncResult> {
  const { threadMeta } = args;
  const canonicalThreadId = threadMeta.canonicalThreadId;

  const previous = await ctx.db
    .query("memoryPatches")
    .withIndex("byPatchId", (q) => q.eq("patchId", args.patchId))
    .first();
  if (previous !== null) {
    const thread = await findThread(ctx, previous.canonicalThreadId);
    return {
      status: "duplicate",
      stateVersion: thread?.stateVersion ?? 0,
      humanEditedItems: await humanEditedItemsSince(
        ctx,
        previous.canonicalThreadId,
        args.knownStateVersion,
      ),
      humanRemovedItemIds: await humanRemovedItemIdsSince(
        ctx,
        previous.canonicalThreadId,
        args.knownStateVersion,
      ),
      humanBrief: humanBriefSince(thread, args.knownStateVersion),
    };
  }

  const now = Date.now();
  const existing = await findThread(ctx, canonicalThreadId);

  // The brief travels beside the ops; fold it into one `set_brief` op when it changed.
  const rawOps: unknown[] = [...args.ops];
  if (args.brief !== null && args.brief !== (existing?.brief ?? "")) {
    rawOps.unshift({ op: "set_brief", brief: args.brief });
  }
  const parsed = PatchOpSchema.array().safeParse(rawOps);
  if (!parsed.success) throw new ConvexError("invalid_ops");
  const ops: PatchOp[] = parsed.data;

  const device = await ctx.db
    .query("devices")
    .withIndex("byMachineId", (q) => q.eq("machineId", args.machineId))
    .first();
  const deviceFields = {
    machineId: args.machineId,
    hostname: threadMeta.hostname,
    platform: threadMeta.platform,
    daemonVersion: threadMeta.daemonVersion,
    lastSeenAt: now,
  };
  if (device === null) await ctx.db.insert("devices", deviceFields);
  else await ctx.db.replace(device._id, deviceFields);

  const metaFields = {
    source: threadMeta.source,
    repoKey: threadMeta.repoKey,
    branch: threadMeta.branch ?? undefined,
    machineId: args.machineId,
    title: threadMeta.title,
    lastTurnAt: threadMeta.lastTurnAt,
    updatedAt: now,
    ...(threadMeta.archived === undefined ? {} : { archived: threadMeta.archived }),
    // A pushed patch answers any pending refresh request.
    refreshRequestedAt: undefined,
  };
  let threadId;
  if (existing === null) {
    threadId = await ctx.db.insert("threads", {
      canonicalThreadId,
      brief: "",
      stateVersion: 0,
      ...metaFields,
      archived: threadMeta.archived ?? false,
    });
  } else {
    threadId = existing._id;
    await ctx.db.patch(existing._id, metaFields);
  }
  const thread = await ctx.db.get(threadId);
  if (thread === null) throw new ConvexError("thread_missing");

  const outcome = await applyPatchToThread(
    ctx,
    thread,
    {
      patchId: args.patchId,
      canonicalThreadId,
      actor: "extractor",
      ops,
      sourceTurnIds: [],
      createdAt: now,
    },
    { briefLocked: thread.briefEditedByHuman === true },
  );

  await ctx.db.insert("memoryPatches", {
    patchId: args.patchId,
    canonicalThreadId,
    machineId: args.machineId,
    actor: "extractor",
    opsJson: JSON.stringify(ops),
    appliedCount: outcome.appliedCount,
    skippedCount: outcome.skippedCount,
    stateVersion: outcome.stateVersion,
    createdAt: now,
  });

  return {
    status: "applied",
    stateVersion: outcome.stateVersion,
    humanEditedItems: await humanEditedItemsSince(ctx, canonicalThreadId, args.knownStateVersion),
    humanRemovedItemIds: await humanRemovedItemIdsSince(
      ctx,
      canonicalThreadId,
      args.knownStateVersion,
    ),
    humanBrief: humanBriefSince(await findThread(ctx, canonicalThreadId), args.knownStateVersion),
  };
}

export const applyFromDaemon = mutation({
  args: { token: v.string(), ...syncArgs },
  handler: async (ctx, { token, ...args }) => {
    assertToken(token);
    return await applyFromDaemonCore(ctx, args);
  },
});

/** Used by the HTTP route, which has already validated the Bearer token. */
export const applyFromDaemonInternal = internalMutation({
  args: syncArgs,
  handler: async (ctx, args) => await applyFromDaemonCore(ctx, args),
});
