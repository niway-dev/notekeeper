import {
  MAX_QUOTE_TEXT,
  applyMemoryPatch,
  type MemoryPatch,
  type PatchOp,
  type SkippedOp,
  type WorkingMemoryState,
} from "@notekeeper/domain/working-memory";
import type { ExtractionInput, ExtractionOutput, ExtractorPort } from "./ports";

export type DropReason = "unknown_message_id" | "missing_quote" | "quote_too_long";

export interface DroppedOp {
  op: PatchOp;
  reason: DropReason;
}

export interface ExtractThreadMemoryParams {
  extractor: ExtractorPort;
  input: ExtractionInput;
  now: () => number;
  newId: () => string;
  signal?: AbortSignal;
}

export interface ExtractThreadMemoryResult {
  /** Null when no op survived validation (a valid no-op). */
  patch: MemoryPatch | null;
  nextState: WorkingMemoryState;
  appliedOps: PatchOp[];
  skippedOps: SkippedOp[];
  droppedOps: DroppedOp[];
  output: ExtractionOutput;
}

function dropReason(op: PatchOp, knownMessageIds: ReadonlySet<string>): DropReason | null {
  // Only `add` carries a sourceRef; other ops have no provenance to validate.
  if (op.op !== "add") return null;
  const { messageId, quote } = op.item.sourceRef;
  if (!knownMessageIds.has(messageId)) return "unknown_message_id";
  if (typeof quote !== "string" || quote.trim().length === 0) return "missing_quote";
  if (quote.length > MAX_QUOTE_TEXT) return "quote_too_long";
  return null;
}

/**
 * Runs the extractor and validates provenance before reducing: every `add` op must cite a
 * message id present in the buffered turns plus a verbatim quote of at most 280 chars.
 * Human-edited items are protected by the reducer (actor "extractor"). Pure apart from the
 * extractor call; clock and ids are injected.
 */
export async function extractThreadMemory(
  params: ExtractThreadMemoryParams,
): Promise<ExtractThreadMemoryResult> {
  const { extractor, input, now, newId, signal } = params;
  const output = await extractor.extract(input, signal);

  const knownMessageIds = new Set<string>();
  for (const turn of input.bufferedTurns) {
    knownMessageIds.add(turn.userMessage.id);
    knownMessageIds.add(turn.assistantMessage.id);
  }

  const validOps: PatchOp[] = [];
  const droppedOps: DroppedOp[] = [];
  for (const op of output.ops) {
    const reason = dropReason(op, knownMessageIds);
    if (reason === null) validOps.push(op);
    else droppedOps.push({ op, reason });
  }

  if (validOps.length === 0) {
    return {
      patch: null,
      nextState: input.currentState,
      appliedOps: [],
      skippedOps: [],
      droppedOps,
      output,
    };
  }

  const patch: MemoryPatch = {
    patchId: newId(),
    canonicalThreadId: input.canonicalThreadId,
    actor: "extractor",
    ops: validOps,
    sourceTurnIds: input.bufferedTurns.map((turn) => turn.turnId),
    createdAt: now(),
  };
  const { nextState, appliedOps, skippedOps } = applyMemoryPatch(input.currentState, patch);
  return { patch, nextState, appliedOps, skippedOps, droppedOps, output };
}
