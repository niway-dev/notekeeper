import { z } from "zod";
import {
  MAX_BRIEF_TEXT,
  MAX_ITEM_TEXT,
  MemoryItemKindSchema,
  MemoryItemStatusSchema,
  SourceRefSchema,
} from "./memory";

export const NewMemoryItemSchema = z.object({
  id: z.string().min(1),
  kind: MemoryItemKindSchema,
  status: MemoryItemStatusSchema,
  text: z.string().min(1).max(MAX_ITEM_TEXT),
  sourceRef: SourceRefSchema,
});
export type NewMemoryItem = z.infer<typeof NewMemoryItemSchema>;

export const PatchOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_brief"), brief: z.string().max(MAX_BRIEF_TEXT) }),
  z.object({ op: z.literal("add"), item: NewMemoryItemSchema }),
  z.object({
    op: z.literal("update"),
    itemId: z.string().min(1),
    text: z.string().min(1).max(MAX_ITEM_TEXT).optional(),
    status: MemoryItemStatusSchema.optional(),
  }),
  z.object({ op: z.literal("resolve"), itemId: z.string().min(1) }),
  z.object({ op: z.literal("remove"), itemId: z.string().min(1) }),
]);
export type PatchOp = z.infer<typeof PatchOpSchema>;

export const PatchActorSchema = z.enum(["extractor", "human"]);
export type PatchActor = z.infer<typeof PatchActorSchema>;

export const MemoryPatchSchema = z.object({
  patchId: z.string().min(1),
  canonicalThreadId: z.string().min(1),
  actor: PatchActorSchema,
  ops: z.array(PatchOpSchema),
  sourceTurnIds: z.array(z.string()),
  createdAt: z.number(),
});
export type MemoryPatch = z.infer<typeof MemoryPatchSchema>;
