import type { MemoryPatch, PatchOp } from "@notekeeper/domain/working-memory";
import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import { assertToken } from "./auth";
import { kindValidator } from "./schema";
import { applyPatchToThread, findThread } from "./store";

const actionValidator = v.union(
  v.object({ type: v.literal("setBrief"), brief: v.string() }),
  v.object({ type: v.literal("confirmDecision"), itemId: v.string() }),
  v.object({ type: v.literal("resolve"), itemId: v.string() }),
  v.object({
    type: v.literal("edit"),
    itemId: v.string(),
    text: v.optional(v.string()),
    status: v.optional(v.string()),
  }),
  v.object({
    type: v.literal("addNote"),
    kind: kindValidator,
    text: v.string(),
    itemId: v.optional(v.string()),
  }),
  v.object({ type: v.literal("remove"), itemId: v.string() }),
);

type Action = typeof actionValidator.type;

const INITIAL_STATUS = {
  decision: "confirmed",
  open_question: "open",
  next_step: "pending",
  parked_topic: "parked",
} as const;

function toOp(action: Action, now: number): PatchOp {
  switch (action.type) {
    case "setBrief":
      return { op: "set_brief", brief: action.brief };
    case "confirmDecision":
      return { op: "update", itemId: action.itemId, status: "confirmed" };
    case "resolve":
      return { op: "resolve", itemId: action.itemId };
    case "edit":
      return {
        op: "update",
        itemId: action.itemId,
        text: action.text,
        status: action.status as Extract<PatchOp, { op: "update" }>["status"],
      };
    case "addNote":
      return {
        op: "add",
        item: {
          id:
            action.itemId ?? `human_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          kind: action.kind,
          status: INITIAL_STATUS[action.kind],
          text: action.text,
          sourceRef: { messageId: "human", quote: "" },
        },
      };
    case "remove":
      return { op: "remove", itemId: action.itemId };
  }
}

/**
 * Called from the web app. Touched items are marked `editedByHuman`, which
 * locks them against later extractor patches, and `stateVersion` is bumped so
 * the daemon picks the edit up on its next sync.
 */
export const humanEdit = mutation({
  args: { token: v.string(), canonicalThreadId: v.string(), action: actionValidator },
  handler: async (ctx, args) => {
    assertToken(args.token);
    const thread = await findThread(ctx, args.canonicalThreadId);
    if (thread === null) throw new ConvexError("thread_not_found");

    const now = Date.now();
    const op = toOp(args.action, now);
    const patch: MemoryPatch = {
      patchId: `human_${thread.canonicalThreadId}_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      canonicalThreadId: thread.canonicalThreadId,
      actor: "human",
      ops: [op],
      sourceTurnIds: [],
      createdAt: now,
    };
    const outcome = await applyPatchToThread(ctx, thread, patch);
    if (outcome.appliedCount > 0) {
      await ctx.db.insert("memoryPatches", {
        patchId: patch.patchId,
        canonicalThreadId: thread.canonicalThreadId,
        machineId: thread.machineId,
        actor: "human",
        opsJson: JSON.stringify(patch.ops),
        appliedCount: outcome.appliedCount,
        skippedCount: outcome.skippedCount,
        stateVersion: outcome.stateVersion,
        createdAt: now,
      });
    }
    return outcome;
  },
});
