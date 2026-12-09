import type {
  NormalizedTurn,
  PatchOp,
  WorkingMemoryState,
} from "@notekeeper/domain/working-memory";

export interface ExtractionInput {
  canonicalThreadId: string;
  threadTitle: string;
  repoKey: string;
  currentState: WorkingMemoryState;
  /** Already stripped of tool blobs. */
  bufferedTurns: NormalizedTurn[];
}

export interface ExtractionOutput {
  ops: PatchOp[];
  provider: string;
  model: string;
  durationMs: number;
}

/** Provider-agnostic extraction boundary (Claude CLI, Codex CLI, Ollama...). */
export interface ExtractorPort {
  readonly name: string;
  extract(input: ExtractionInput, signal?: AbortSignal): Promise<ExtractionOutput>;
}
