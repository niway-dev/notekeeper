import {
  MAX_ACTIVE_ITEMS,
  RESOLVED_STATUS,
  isActiveItem,
  type MemoryItem,
  type WorkingMemoryState,
} from "./memory";
import type { MemoryPatch, PatchOp } from "./patch";

export type SkipReason =
  | "human_edited"
  | "not_found"
  | "duplicate_id"
  | "active_cap_reached"
  | "wrong_thread";

export interface SkippedOp {
  op: PatchOp;
  reason: SkipReason;
}

export interface ApplyPatchResult {
  nextState: WorkingMemoryState;
  appliedOps: PatchOp[];
  skippedOps: SkippedOp[];
}

/**
 * Pure reducer: applies a validated patch to a working-memory state.
 *
 * - Extractor ops on items with `editedByHuman` are skipped (human edits are locked).
 * - Human ops mark the touched items `editedByHuman`.
 * - Adds beyond `MAX_ACTIVE_ITEMS` active items are skipped.
 * - `stateVersion` increments by one only when at least one op was applied.
 */
export function applyMemoryPatch(state: WorkingMemoryState, patch: MemoryPatch): ApplyPatchResult {
  if (patch.canonicalThreadId !== state.canonicalThreadId) {
    return {
      nextState: state,
      appliedOps: [],
      skippedOps: patch.ops.map((op) => ({ op, reason: "wrong_thread" as const })),
    };
  }

  const isHuman = patch.actor === "human";
  const now = patch.createdAt;
  let brief = state.brief;
  let items = [...state.items];
  const appliedOps: PatchOp[] = [];
  const skippedOps: SkippedOp[] = [];

  const skip = (op: PatchOp, reason: SkipReason) => skippedOps.push({ op, reason });

  const modify = (op: PatchOp, itemId: string, change: (item: MemoryItem) => MemoryItem | null) => {
    const index = items.findIndex((item) => item.id === itemId);
    const current = items[index];
    if (current === undefined) return skip(op, "not_found");
    if (!isHuman && current.editedByHuman) return skip(op, "human_edited");
    const changed = change(current);
    if (changed === null) items.splice(index, 1);
    else items[index] = changed;
    appliedOps.push(op);
  };

  for (const op of patch.ops) {
    switch (op.op) {
      case "set_brief":
        brief = op.brief;
        appliedOps.push(op);
        break;
      case "add": {
        if (items.some((item) => item.id === op.item.id)) {
          skip(op, "duplicate_id");
          break;
        }
        if (isActiveItem(op.item) && items.filter(isActiveItem).length >= MAX_ACTIVE_ITEMS) {
          skip(op, "active_cap_reached");
          break;
        }
        items.push({ ...op.item, editedByHuman: isHuman, createdAt: now, updatedAt: now });
        appliedOps.push(op);
        break;
      }
      case "update":
        modify(op, op.itemId, (item) => ({
          ...item,
          text: op.text ?? item.text,
          status: op.status ?? item.status,
          editedByHuman: isHuman || item.editedByHuman,
          updatedAt: now,
        }));
        break;
      case "resolve":
        modify(op, op.itemId, (item) => ({
          ...item,
          status: RESOLVED_STATUS[item.kind],
          editedByHuman: isHuman || item.editedByHuman,
          updatedAt: now,
        }));
        break;
      case "remove":
        modify(op, op.itemId, () => null);
        break;
    }
  }

  if (appliedOps.length === 0) {
    return { nextState: state, appliedOps, skippedOps };
  }

  return {
    nextState: {
      ...state,
      brief,
      items,
      stateVersion: state.stateVersion + 1,
      updatedAt: now,
    },
    appliedOps,
    skippedOps,
  };
}
