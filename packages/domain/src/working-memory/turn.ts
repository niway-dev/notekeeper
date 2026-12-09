import { z } from "zod";
import { ThreadSourceSchema } from "./ids";

export const NormalizedTurnSchema = z.object({
  /** Idempotency key: the same turn is never ingested twice. */
  turnId: z.string().min(1),
  canonicalThreadId: z.string().min(1),
  source: ThreadSourceSchema,
  repoKey: z.string().min(1),
  branch: z.string().nullable(),
  threadTitle: z.string(),
  userMessage: z.object({
    id: z.string().min(1),
    text: z.string(),
    createdAt: z.number(),
  }),
  assistantMessage: z.object({
    id: z.string().min(1),
    text: z.string(),
    model: z.string().optional(),
    createdAt: z.number(),
  }),
});
export type NormalizedTurn = z.infer<typeof NormalizedTurnSchema>;
