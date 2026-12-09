import { ConvexError, v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from "./_generated/server";
import { assertToken } from "./auth";
import { sourceValidator } from "./schema";
import { findThread, loadItemRows, rowToItem } from "./store";

const LIST_LIMIT = 200;

export const list = query({
  args: {
    token: v.string(),
    repoKey: v.optional(v.string()),
    machineId: v.optional(v.string()),
    source: v.optional(sourceValidator),
    archived: v.optional(v.boolean()),
    search: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertToken(args.token);
    const { repoKey } = args;
    const base =
      repoKey === undefined
        ? ctx.db.query("threads").withIndex("byUpdatedAt")
        : ctx.db.query("threads").withIndex("byRepoAndUpdated", (q) => q.eq("repoKey", repoKey));
    const needle = args.search?.trim().toLowerCase() ?? "";
    // Newest first; the remaining filters are cheap in-memory checks over a bounded page.
    const rows = await base.order("desc").take(LIST_LIMIT * 5);
    return rows
      .filter((thread) => {
        if (args.machineId !== undefined && thread.machineId !== args.machineId) return false;
        if (args.source !== undefined && thread.source !== args.source) return false;
        if (thread.archived !== (args.archived ?? false)) return false;
        if (needle === "") return true;
        return (
          thread.title.toLowerCase().includes(needle) ||
          thread.brief.toLowerCase().includes(needle) ||
          (thread.itemsSearchText ?? "").toLowerCase().includes(needle)
        );
      })
      .slice(0, LIST_LIMIT)
      .map((thread) => ({
        ...thread,
        openQuestionsCount: thread.openQuestionsCount ?? 0,
        confirmedDecisionsCount: thread.confirmedDecisionsCount ?? 0,
      }));
  },
});

export const getWithMemory = query({
  args: { token: v.string(), canonicalThreadId: v.string() },
  handler: async (ctx, args) => {
    assertToken(args.token);
    const thread = await findThread(ctx, args.canonicalThreadId);
    if (thread === null) return null;
    const rows = await loadItemRows(ctx, args.canonicalThreadId);
    return { thread, items: rows.map(rowToItem) };
  },
});

export const requestRefresh = mutation({
  args: { token: v.string(), canonicalThreadId: v.string() },
  handler: async (ctx, args) => {
    assertToken(args.token);
    const thread = await findThread(ctx, args.canonicalThreadId);
    if (thread === null) throw new ConvexError("thread_not_found");
    await ctx.db.patch(thread._id, { refreshRequestedAt: Date.now() });
  },
});

export const setArchived = mutation({
  args: { token: v.string(), canonicalThreadId: v.string(), archived: v.boolean() },
  handler: async (ctx, args) => {
    assertToken(args.token);
    const thread = await findThread(ctx, args.canonicalThreadId);
    if (thread === null) throw new ConvexError("thread_not_found");
    await ctx.db.patch(thread._id, { archived: args.archived, updatedAt: Date.now() });
    return { archived: args.archived };
  },
});

async function pendingRefreshIds(ctx: QueryCtx, machineId: string): Promise<string[]> {
  const rows = await ctx.db
    .query("threads")
    .withIndex("byMachineAndRefresh", (q) =>
      q.eq("machineId", machineId).gt("refreshRequestedAt", 0),
    )
    .collect();
  return rows.map((thread) => thread.canonicalThreadId);
}

/** Threads of `machineId` that a human asked to refresh. Public so a daemon may also subscribe over WebSocket. */
export const pendingRefreshes = query({
  args: { token: v.string(), machineId: v.string() },
  handler: async (ctx, args) => {
    assertToken(args.token);
    return await pendingRefreshIds(ctx, args.machineId);
  },
});

/** Used by the HTTP route, which has already validated the Bearer token. */
export const pendingRefreshesInternal = internalQuery({
  args: { machineId: v.string() },
  handler: async (ctx, args) => await pendingRefreshIds(ctx, args.machineId),
});

/**
 * Used by the HTTP route, which has already validated the Bearer token. Lets the
 * daemon answer a refresh request that produced no patch (no new turns, or no
 * applied ops). Only the thread's owning machine can clear it.
 */
export const ackRefreshInternal = internalMutation({
  args: { canonicalThreadId: v.string(), machineId: v.string() },
  handler: async (ctx, args) => {
    const thread = await findThread(ctx, args.canonicalThreadId);
    if (
      thread === null ||
      thread.machineId !== args.machineId ||
      thread.refreshRequestedAt === undefined
    ) {
      return { cleared: false };
    }
    await ctx.db.patch(thread._id, { refreshRequestedAt: undefined });
    return { cleared: true };
  },
});
