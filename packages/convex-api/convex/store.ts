import {
  applyMemoryPatch,
  type MemoryItem,
  type MemoryPatch,
  type WorkingMemoryState,
} from "@notekeeper/domain/working-memory";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

type Ctx = QueryCtx | MutationCtx;

/** Upper bound on the denormalized `threads.itemsSearchText`. */
const ITEMS_SEARCH_TEXT_LIMIT = 8000;

/** Converts a stored row into the domain `MemoryItem` shape the daemon and the web app share. */
export function rowToItem(row: Doc<"memoryItems">): MemoryItem {
  return {
    id: row.itemId,
    kind: row.kind,
    status: row.status as MemoryItem["status"],
    text: row.text,
    sourceRef: {
      messageId: row.sourceMessageId,
      quote: row.sourceQuote,
      ...(row.turnOrdinal === undefined ? {} : { turnOrdinal: row.turnOrdinal }),
    },
    editedByHuman: row.editedByHuman,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function loadItemRows(
  ctx: Ctx,
  canonicalThreadId: string,
): Promise<Doc<"memoryItems">[]> {
  return await ctx.db
    .query("memoryItems")
    .withIndex("byThread", (q) => q.eq("canonicalThreadId", canonicalThreadId))
    .collect();
}

export async function findThread(ctx: Ctx, canonicalThreadId: string) {
  return await ctx.db
    .query("threads")
    .withIndex("byCanonicalThreadId", (q) => q.eq("canonicalThreadId", canonicalThreadId))
    .unique();
}

/** Items a human edited after the version the caller already knows about. */
export async function humanEditedItemsSince(
  ctx: Ctx,
  canonicalThreadId: string,
  knownStateVersion: number,
): Promise<MemoryItem[]> {
  const rows = await loadItemRows(ctx, canonicalThreadId);
  return rows.filter((row) => row.editedByHuman && row.version > knownStateVersion).map(rowToItem);
}

/**
 * Ids a human removed after the version the caller already knows about.
 * Removals leave no row behind, so they are read back from the patch log.
 * An id that exists again (re-added later) is not reported.
 *
 * The scan walks the log newest first and stops at the first row the caller
 * already knows about (`stateVersion <= knownStateVersion`) or at the first
 * legacy row without a `stateVersion`. Every patch row is stamped now and the
 * stamp never decreases in commit order, so nothing older can be newer. This
 * keeps a long-lived thread from reading its whole history on every sync.
 */
export async function humanRemovedItemIdsSince(
  ctx: Ctx,
  canonicalThreadId: string,
  knownStateVersion: number,
): Promise<string[]> {
  const patches = ctx.db
    .query("memoryPatches")
    .withIndex("byThreadCreated", (q) => q.eq("canonicalThreadId", canonicalThreadId))
    .order("desc");
  const removed = new Set<string>();
  for await (const row of patches) {
    if (row.stateVersion === undefined || row.stateVersion <= knownStateVersion) break;
    if (row.actor !== "human") continue;
    let ops: unknown;
    try {
      ops = JSON.parse(row.opsJson);
    } catch {
      continue;
    }
    if (!Array.isArray(ops)) continue;
    for (const op of ops) {
      if (op?.op === "remove" && typeof op.itemId === "string") removed.add(op.itemId);
    }
  }
  if (removed.size === 0) return [];
  for (const row of await loadItemRows(ctx, canonicalThreadId)) removed.delete(row.itemId);
  return [...removed].sort();
}

/** The human-edited brief, when it changed after the version the caller already knows about. */
export function humanBriefSince(
  thread: Doc<"threads"> | null,
  knownStateVersion: number,
): { brief: string; editedByHuman: true } | null {
  if (thread === null || thread.briefEditedByHuman !== true) return null;
  const editedAt = thread.briefEditedAtVersion ?? thread.stateVersion;
  return editedAt > knownStateVersion ? { brief: thread.brief, editedByHuman: true } : null;
}

export interface ApplyOutcome {
  stateVersion: number;
  appliedCount: number;
  skippedCount: number;
}

/**
 * Runs the domain reducer over the thread's stored items and writes the
 * difference back. The reducer is the single source of truth for the
 * `editedByHuman` lock, so server and daemon cannot diverge.
 */
export async function applyPatchToThread(
  ctx: MutationCtx,
  thread: Doc<"threads">,
  patch: MemoryPatch,
  options: { briefLocked?: boolean } = {},
): Promise<ApplyOutcome> {
  const rows = await loadItemRows(ctx, thread.canonicalThreadId);
  const items = rows.map(rowToItem);
  const state: WorkingMemoryState = {
    canonicalThreadId: thread.canonicalThreadId,
    brief: thread.brief,
    items,
    stateVersion: thread.stateVersion,
    updatedAt: thread.updatedAt,
  };

  // A human-edited brief is as locked as a human-edited item.
  const ops =
    options.briefLocked === true ? patch.ops.filter((op) => op.op !== "set_brief") : patch.ops;
  const lockedBriefOps = patch.ops.length - ops.length;

  const result = applyMemoryPatch(state, { ...patch, ops });
  const appliedCount = result.appliedOps.length;
  const skippedCount = result.skippedOps.length + lockedBriefOps;
  if (appliedCount === 0) {
    return { stateVersion: thread.stateVersion, appliedCount, skippedCount };
  }

  const next = result.nextState;
  const rowById = new Map(rows.map((row) => [row.itemId, row]));
  const originals = new Set<MemoryItem>(items);
  const keptIds = new Set<string>();

  for (const item of next.items) {
    keptIds.add(item.id);
    if (originals.has(item)) continue; // The reducer keeps untouched items by reference.
    const fields = {
      kind: item.kind,
      status: item.status,
      text: item.text,
      sourceMessageId: item.sourceRef.messageId,
      sourceQuote: item.sourceRef.quote,
      turnOrdinal: item.sourceRef.turnOrdinal,
      editedByHuman: item.editedByHuman,
      version: next.stateVersion,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
    const existing = rowById.get(item.id);
    if (existing === undefined) {
      await ctx.db.insert("memoryItems", {
        canonicalThreadId: thread.canonicalThreadId,
        itemId: item.id,
        ...fields,
      });
    } else {
      await ctx.db.replace(existing._id, {
        canonicalThreadId: thread.canonicalThreadId,
        itemId: item.id,
        ...fields,
      });
    }
  }
  for (const row of rows) {
    if (!keptIds.has(row.itemId)) await ctx.db.delete(row._id);
  }

  const humanBrief =
    patch.actor === "human" && result.appliedOps.some((op) => op.op === "set_brief");
  await ctx.db.patch(thread._id, {
    brief: next.brief,
    stateVersion: next.stateVersion,
    updatedAt: next.updatedAt,
    openQuestionsCount: next.items.filter((i) => i.kind === "open_question" && i.status === "open")
      .length,
    confirmedDecisionsCount: next.items.filter(
      (i) => i.kind === "decision" && i.status === "confirmed",
    ).length,
    itemsSearchText: next.items
      .map((i) => i.text)
      .join("\n")
      .slice(0, ITEMS_SEARCH_TEXT_LIMIT),
    ...(humanBrief ? { briefEditedByHuman: true, briefEditedAtVersion: next.stateVersion } : {}),
  });
  return { stateVersion: next.stateVersion, appliedCount, skippedCount };
}
