import { z } from "zod";

export const MemoryItemKindSchema = z.enum([
  "decision",
  "open_question",
  "next_step",
  "parked_topic",
]);
export type MemoryItemKind = z.infer<typeof MemoryItemKindSchema>;

export const DecisionStatusSchema = z.enum(["confirmed", "proposed", "superseded"]);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const QuestionStatusSchema = z.enum(["open", "resolved"]);
export type QuestionStatus = z.infer<typeof QuestionStatusSchema>;

export const StepStatusSchema = z.enum(["pending", "done"]);
export type StepStatus = z.infer<typeof StepStatusSchema>;

export const TopicStatusSchema = z.enum(["parked", "revisited"]);
export type TopicStatus = z.infer<typeof TopicStatusSchema>;

export const MemoryItemStatusSchema = z.union([
  DecisionStatusSchema,
  QuestionStatusSchema,
  StepStatusSchema,
  TopicStatusSchema,
]);
export type MemoryItemStatus = z.infer<typeof MemoryItemStatusSchema>;

export const MAX_ITEM_TEXT = 240;
export const MAX_BRIEF_TEXT = 500;
export const MAX_QUOTE_TEXT = 280;
/** Soft cap on active items per thread, to prevent unbounded bloat. */
export const MAX_ACTIVE_ITEMS = 20;

export const SourceRefSchema = z.object({
  messageId: z.string().min(1),
  quote: z.string().max(MAX_QUOTE_TEXT),
  turnOrdinal: z.number().int().nonnegative().optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const MemoryItemSchema = z.object({
  id: z.string().min(1),
  kind: MemoryItemKindSchema,
  status: MemoryItemStatusSchema,
  text: z.string().min(1).max(MAX_ITEM_TEXT),
  sourceRef: SourceRefSchema,
  editedByHuman: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type MemoryItem = z.infer<typeof MemoryItemSchema>;

export const WorkingMemoryStateSchema = z.object({
  canonicalThreadId: z.string().min(1),
  brief: z.string().max(MAX_BRIEF_TEXT),
  items: z.array(MemoryItemSchema),
  stateVersion: z.number().int().nonnegative(),
  updatedAt: z.number(),
});
export type WorkingMemoryState = z.infer<typeof WorkingMemoryStateSchema>;

/** Statuses that count as finished: such items no longer count toward the active cap. */
const INACTIVE_STATUSES: ReadonlySet<MemoryItemStatus> = new Set([
  "superseded",
  "resolved",
  "done",
  "revisited",
]);

export function isActiveItem(item: Pick<MemoryItem, "status">): boolean {
  return !INACTIVE_STATUSES.has(item.status);
}

/** The status an item reaches when it is resolved, per kind. */
export const RESOLVED_STATUS: Record<MemoryItemKind, MemoryItemStatus> = {
  decision: "superseded",
  open_question: "resolved",
  next_step: "done",
  parked_topic: "revisited",
};

export function emptyWorkingMemory(canonicalThreadId: string, now: number): WorkingMemoryState {
  return { canonicalThreadId, brief: "", items: [], stateVersion: 0, updatedAt: now };
}
