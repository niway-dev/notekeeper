import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const sourceValidator = v.union(
  v.literal("t3code"),
  v.literal("claude-code"),
  v.literal("codex"),
);

export const kindValidator = v.union(
  v.literal("decision"),
  v.literal("open_question"),
  v.literal("next_step"),
  v.literal("parked_topic"),
);

export const actorValidator = v.union(v.literal("extractor"), v.literal("human"));

export default defineSchema({
  threads: defineTable({
    canonicalThreadId: v.string(),
    source: sourceValidator,
    repoKey: v.string(),
    branch: v.optional(v.string()),
    machineId: v.string(),
    title: v.string(),
    brief: v.string(),
    /** Set once a human edits the brief; extractor briefs are ignored afterwards. */
    briefEditedByHuman: v.optional(v.boolean()),
    /** Thread `stateVersion` at which a human last set the brief; absent on legacy rows. */
    briefEditedAtVersion: v.optional(v.number()),
    stateVersion: v.number(),
    archived: v.boolean(),
    /** Denormalized by `applyPatchToThread`; absent on rows written before the read model. */
    openQuestionsCount: v.optional(v.number()),
    confirmedDecisionsCount: v.optional(v.number()),
    /** Item texts joined by newlines, capped at 8000 characters, for substring search. */
    itemsSearchText: v.optional(v.string()),
    refreshRequestedAt: v.optional(v.number()),
    lastTurnAt: v.number(),
    updatedAt: v.number(),
  })
    .index("byCanonicalThreadId", ["canonicalThreadId"])
    .index("byRepoAndUpdated", ["repoKey", "updatedAt"])
    .index("byUpdatedAt", ["updatedAt"])
    .index("byMachineAndRefresh", ["machineId", "refreshRequestedAt"]),

  memoryItems: defineTable({
    canonicalThreadId: v.string(),
    itemId: v.string(),
    kind: kindValidator,
    status: v.string(),
    text: v.string(),
    sourceMessageId: v.string(),
    sourceQuote: v.string(),
    turnOrdinal: v.optional(v.number()),
    editedByHuman: v.boolean(),
    /** Thread `stateVersion` at which this row last changed. */
    version: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("byThread", ["canonicalThreadId", "kind"])
    .index("byThreadAndItemId", ["canonicalThreadId", "itemId"]),

  memoryPatches: defineTable({
    patchId: v.string(),
    canonicalThreadId: v.string(),
    machineId: v.string(),
    actor: actorValidator,
    opsJson: v.string(),
    appliedCount: v.number(),
    skippedCount: v.number(),
    /** Thread `stateVersion` after this patch applied; absent on legacy rows. */
    stateVersion: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("byPatchId", ["patchId"])
    .index("byThreadCreated", ["canonicalThreadId", "createdAt"]),

  devices: defineTable({
    machineId: v.string(),
    hostname: v.string(),
    platform: v.string(),
    daemonVersion: v.string(),
    lastSeenAt: v.number(),
  }).index("byMachineId", ["machineId"]),
});
