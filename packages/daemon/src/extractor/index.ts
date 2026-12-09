import { extractThreadMemory, type ExtractorPort } from "@notekeeper/application/working-memory";

import type { NotekeeperDb } from "../db/client";
import { createClaudeCliExtractor } from "./claude-cli";
import {
  createExtractionScheduler,
  type ExtractionScheduler,
  type SchedulerOptions,
} from "./scheduler";

export * from "./claude-cli";
export * from "./scheduler";
export { EXTRACT_SENTINEL } from "./prompt";

export interface ExtractionRuntimeOptions {
  db: NotekeeperDb;
  newId: () => string;
  /** Defaults to the logged-in Claude CLI (Haiku, low effort). */
  extractor?: ExtractorPort;
  /** Called after a run committed a patch to the outbox. */
  onCommit?: (canonicalThreadId: string) => void;
  /** Cadence overrides; unset fields keep the scheduler defaults. */
  cadence?: Pick<SchedulerOptions, "idleMs" | "turnCeiling" | "cooldownMs" | "maxConcurrent">;
}

/** Wires the pure extraction use case and an extractor port into the cadence scheduler. */
export function createExtractionRuntime(options: ExtractionRuntimeOptions): ExtractionScheduler {
  const extractor = options.extractor ?? createClaudeCliExtractor();
  return createExtractionScheduler({
    db: options.db,
    newId: options.newId,
    provider: extractor.name,
    onCommit: options.onCommit,
    ...options.cadence,
    runExtraction: ({ input, now }) =>
      extractThreadMemory({ extractor, input, now: () => now, newId: options.newId }),
  });
}
