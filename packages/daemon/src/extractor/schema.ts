import { PatchOpSchema } from "@notekeeper/domain/working-memory";
import { z } from "zod";

/** Strict result shape the extractor must return: the domain patch ops and nothing else. */
export const ExtractionResultSchema = z.object({ ops: z.array(PatchOpSchema) }).strict();
export type ExtractionResult = z.infer<typeof ExtractionResultSchema>;

/** JSON Schema string passed to `claude --json-schema`. */
export const EXTRACTION_JSON_SCHEMA: string = JSON.stringify(
  z.toJSONSchema(ExtractionResultSchema, { target: "draft-7" }),
);
