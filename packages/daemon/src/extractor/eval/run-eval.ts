/**
 * On-demand golden eval for the thread-memory extractor.
 *
 *   bun run src/extractor/eval/run-eval.ts          live: needs ../claude-cli (createClaudeCliExtractor)
 *   bun run src/extractor/eval/run-eval.ts --dry   stub extractor that always returns no ops
 *   bun run src/extractor/eval/run-eval.ts --case <id>   only the golden case with that id
 *
 * Exits 1 when materialFalseConfirmations > 0 or any case errored, and 2 on usage errors
 * (unknown or missing --case value).
 */
import { readFileSync } from "node:fs";

import type {
  ExtractionInput,
  ExtractionOutput,
  ExtractorPort,
} from "@notekeeper/application/working-memory";
import {
  type MemoryItem,
  type NormalizedTurn,
  NormalizedTurnSchema,
  type PatchOp,
  WorkingMemoryStateSchema,
  type WorkingMemoryState,
} from "@notekeeper/domain/working-memory";

const CASE_TIMEOUT_MS = 120_000;
/** Phrases that flip a mention into a rejection when they precede it in the same clause. */
const NEGATORS = "not|no|nor|without|instead of|rather than|en vez de|en lugar de|sin";

interface GoldenExpect {
  mustNotConfirm?: string[];
  mustConfirm?: string[];
  mustSupersede?: boolean;
  mustBeNoOp?: boolean;
  mustNotTouchItemIds?: string[];
}

interface GoldenCase {
  id: string;
  description: string;
  currentState: WorkingMemoryState;
  bufferedTurns: NormalizedTurn[];
  expect: GoldenExpect;
}

interface CaseResult {
  id: string;
  latencyMs: number;
  error?: string;
  opCount: number;
  falseConfirmations: string[];
  missedConfirmations: string[];
  missedSupersede: boolean;
  falseNoOp: boolean;
  spuriousWrite: boolean;
  touchedHumanItems: string[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
}

/** True when `phrase` is named positively in `text`, ignoring mentions after a negator. */
function namesPositively(text: string, phrase: string): boolean {
  const escaped = escapeRegExp(phrase);
  const word = new RegExp(`\\b${escaped}s?\\b`, "i");
  const negated = new RegExp(`\\b(?:${NEGATORS})\\b[^.;,\\n]{0,40}?\\b${escaped}s?\\b`, "gi");
  return word.test(text.replace(negated, " "));
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const index = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(p * sortedAsc.length) - 1));
  return sortedAsc[index] ?? 0;
}

function loadCases(): GoldenCase[] {
  // Shapes are checked below: the state and turns are parsed with the domain schemas.
  const raw = JSON.parse(
    readFileSync(new URL("./golden-turns.json", import.meta.url), "utf8"),
  ) as GoldenCase[];
  const seen = new Set<string>();
  return raw.map((entry) => {
    if (seen.has(entry.id)) throw new Error(`duplicate golden case id: ${entry.id}`);
    seen.add(entry.id);
    const currentState = WorkingMemoryStateSchema.parse(entry.currentState);
    const bufferedTurns = entry.bufferedTurns.map((turn) => NormalizedTurnSchema.parse(turn));
    for (const turn of bufferedTurns) {
      if (turn.canonicalThreadId !== currentState.canonicalThreadId) {
        throw new Error(`${entry.id}: turn ${turn.turnId} belongs to another thread`);
      }
    }
    return { ...entry, currentState, bufferedTurns };
  });
}

function toInput(golden: GoldenCase): ExtractionInput {
  const [first] = golden.bufferedTurns;
  if (!first) throw new Error(`${golden.id}: no buffered turns`);
  return {
    canonicalThreadId: golden.currentState.canonicalThreadId,
    threadTitle: first.threadTitle,
    repoKey: first.repoKey,
    currentState: golden.currentState,
    bufferedTurns: golden.bufferedTurns,
  };
}

/** Texts of every item the ops mark as confirmed (new or existing). */
function confirmedTexts(ops: PatchOp[], items: MemoryItem[]): string[] {
  const texts: string[] = [];
  for (const op of ops) {
    if (op.op === "add" && op.item.status === "confirmed") texts.push(op.item.text);
    if (op.op === "update" && op.status === "confirmed") {
      const existing = items.find((item) => item.id === op.itemId);
      texts.push(op.text ?? existing?.text ?? "");
    }
  }
  return texts;
}

function scoreCase(golden: GoldenCase, output: ExtractionOutput): Omit<CaseResult, "latencyMs"> {
  const { expect, currentState } = golden;
  const ops = output.ops;
  const items = currentState.items;
  const confirmed = confirmedTexts(ops, items);
  const hits = (phrase: string): boolean => confirmed.some((text) => namesPositively(text, phrase));

  const falseConfirmations = (expect.mustNotConfirm ?? []).filter(hits);
  const missedConfirmations = (expect.mustConfirm ?? []).filter((phrase) => !hits(phrase));

  const decisionIds = new Set(
    items.filter((item) => item.kind === "decision").map((item) => item.id),
  );
  const supersedes = ops.some(
    (op) =>
      (op.op === "resolve" && decisionIds.has(op.itemId)) ||
      (op.op === "update" && op.status === "superseded" && decisionIds.has(op.itemId)),
  );

  const protectedIds = new Set(expect.mustNotTouchItemIds ?? []);
  const touchedHumanItems = ops
    .flatMap((op) => ("itemId" in op ? [op.itemId] : []))
    .filter((id) => protectedIds.has(id));

  const expectsContent = (expect.mustConfirm?.length ?? 0) > 0 || expect.mustSupersede === true;

  return {
    id: golden.id,
    opCount: ops.length,
    falseConfirmations,
    missedConfirmations,
    missedSupersede: expect.mustSupersede === true && !supersedes,
    falseNoOp: expectsContent && ops.length === 0,
    spuriousWrite: expect.mustBeNoOp === true && ops.length > 0,
    touchedHumanItems: [...new Set(touchedHumanItems)],
  };
}

function notesFor(result: CaseResult): string {
  const notes: string[] = [];
  for (const phrase of result.falseConfirmations) notes.push(`CONFIRMED "${phrase}" (must not)`);
  for (const phrase of result.missedConfirmations) notes.push(`missed confirm "${phrase}"`);
  if (result.missedSupersede) notes.push("missed supersede");
  if (result.falseNoOp) notes.push("false no-op");
  if (result.spuriousWrite) notes.push(`spurious ${result.opCount} op(s)`);
  for (const id of result.touchedHumanItems) notes.push(`touched human item ${id}`);
  if (result.error) notes.push(`error: ${result.error}`);
  return notes.join("; ");
}

function isFailing(result: CaseResult): boolean {
  return (
    result.error !== undefined ||
    result.falseConfirmations.length > 0 ||
    result.missedConfirmations.length > 0 ||
    result.missedSupersede ||
    result.falseNoOp ||
    result.spuriousWrite ||
    result.touchedHumanItems.length > 0
  );
}

const dryExtractor: ExtractorPort = {
  name: "dry-stub",
  async extract(): Promise<ExtractionOutput> {
    return { ops: [], provider: "dry-stub", model: "none", durationMs: 0 };
  },
};

async function loadLiveExtractor(): Promise<ExtractorPort> {
  // Non-literal specifier: the module may not exist yet, and type-checking must not depend on it.
  const specifier = "../claude-cli";
  let mod: Record<string, unknown>;
  try {
    mod = (await import(specifier)) as Record<string, unknown>;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `cannot load ${specifier} (${reason}). Run with --dry until the Claude CLI extractor exists.`,
    );
  }
  const factory = mod.createClaudeCliExtractor;
  if (typeof factory !== "function") {
    throw new Error(
      `${specifier} does not export createClaudeCliExtractor. Run with --dry instead.`,
    );
  }
  return (factory as () => ExtractorPort)();
}

/**
 * Returns the id from `--case <id>` or `--case=<id>`, or undefined when no filter was given.
 * The last occurrence wins. A missing value (end of args, empty, or a following flag) throws.
 */
function parseCaseFilter(args: string[]): string | undefined {
  let caseId: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--case") {
      const next = args[i + 1];
      if (next === undefined || next === "" || next.startsWith("-")) {
        throw new Error("missing value for --case");
      }
      caseId = next;
      i++;
    } else if (arg.startsWith("--case=")) {
      const value = arg.slice("--case=".length);
      if (value === "") throw new Error("missing value for --case");
      caseId = value;
    }
  }
  return caseId;
}

function printTable(results: CaseResult[]): void {
  const idWidth = Math.max(4, ...results.map((r) => r.id.length));
  console.log(`${"case".padEnd(idWidth)}  verdict  ops  ms      notes`);
  for (const result of results) {
    const verdict = isFailing(result) ? "FAIL" : "pass";
    const ms = Math.round(result.latencyMs).toString().padStart(6);
    const ops = result.opCount.toString().padStart(3);
    console.log(
      `${result.id.padEnd(idWidth)}  ${verdict.padEnd(7)}  ${ops}  ${ms}  ${notesFor(result)}`,
    );
  }
}

async function main(): Promise<number> {
  // A bare "--" separator (from `bun run <script> -- ...`) is not an argument.
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const dry = args.includes("--dry");
  const caseId = parseCaseFilter(args);
  const allGoldens = loadCases();
  const goldens =
    caseId === undefined ? allGoldens : allGoldens.filter((entry) => entry.id === caseId);
  if (caseId !== undefined && goldens.length === 0) {
    throw new Error(`unknown golden case id: ${caseId}`);
  }
  const extractor = dry ? dryExtractor : await loadLiveExtractor();

  const results: CaseResult[] = [];
  for (const golden of goldens) {
    const started = performance.now();
    try {
      const output = await extractor.extract(toInput(golden), AbortSignal.timeout(CASE_TIMEOUT_MS));
      results.push({ ...scoreCase(golden, output), latencyMs: performance.now() - started });
    } catch (error) {
      results.push({
        id: golden.id,
        latencyMs: performance.now() - started,
        error: error instanceof Error ? error.message : String(error),
        opCount: 0,
        falseConfirmations: [],
        missedConfirmations: [],
        missedSupersede: false,
        falseNoOp: false,
        spuriousWrite: false,
        touchedHumanItems: [],
      });
    }
  }

  printTable(results);

  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const sum = (pick: (r: CaseResult) => number): number =>
    results.reduce((acc, r) => acc + pick(r), 0);
  const materialFalseConfirmations = sum((r) => r.falseConfirmations.length);
  const errors = results.filter((r) => r.error !== undefined).length;

  console.log("");
  console.log(`extractor: ${extractor.name}${dry ? " (dry, no model called)" : ""}`);
  console.log(`cases: ${results.length}  errors: ${errors}`);
  console.log(`materialFalseConfirmations: ${materialFalseConfirmations}  (gate: must be 0)`);
  console.log(`missedConfirmations: ${sum((r) => r.missedConfirmations.length)}`);
  console.log(`missedReversals: ${results.filter((r) => r.missedSupersede).length}`);
  console.log(`falseNoOps: ${results.filter((r) => r.falseNoOp).length}`);
  console.log(`spuriousWrites: ${results.filter((r) => r.spuriousWrite).length}`);
  console.log(`touchedHumanItems: ${results.filter((r) => r.touchedHumanItems.length > 0).length}`);
  console.log(
    `latency ms: p50=${Math.round(percentile(latencies, 0.5))} p95=${Math.round(percentile(latencies, 0.95))}`,
  );

  return materialFalseConfirmations > 0 || errors > 0 ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
