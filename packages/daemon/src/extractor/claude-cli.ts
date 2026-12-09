import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type {
  ExtractionInput,
  ExtractionOutput,
  ExtractorPort,
} from "@notekeeper/application/working-memory";

import { buildExtractionPrompt } from "./prompt";
import { EXTRACTION_JSON_SCHEMA, ExtractionResultSchema } from "./schema";
import { runSubprocess } from "./spawn";
import type { SpawnFn } from "./spawn";

export const CLAUDE_MODEL = "haiku";
export const EXTRACT_TIMEOUT_MS = 45_000;

const POSIX_ENV = ["PATH", "HOME", "TMPDIR", "TERM", "LANG", "CLAUDE_CONFIG_DIR"] as const;
const WIN32_ENV = [
  "USERPROFILE",
  "USERNAME",
  "SystemRoot",
  "SystemDrive",
  "APPDATA",
  "LOCALAPPDATA",
  "PATHEXT",
] as const;
export const CHILD_ENV_ALLOWLIST: readonly string[] = [...POSIX_ENV, ...WIN32_ENV];

export class ExtractorError extends Error {
  override name = "ExtractorError";
}
export class ExtractorParseError extends ExtractorError {
  override name = "ExtractorParseError";
}
export class ExtractorTimeoutError extends ExtractorError {
  override name = "ExtractorTimeoutError";
}

/** Layer 2: the subprocess cwd. Auto-created empty directory outside any project. */
export function workerSandboxPath(env: Record<string, string | undefined> = process.env): string {
  const state = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(state, "notekeeper", "worker-sandbox");
}

export function buildChildEnv(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): Record<string, string> {
  const keys = platform === "win32" ? [...POSIX_ENV, ...WIN32_ENV] : POSIX_ENV;
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Layer 1: `--no-session-persistence` is always present. */
export function buildClaudeArgv(): string[] {
  return [
    "-p",
    "--model",
    CLAUDE_MODEL,
    "--effort",
    "low",
    "--tools",
    "",
    "--no-session-persistence",
    "--output-format",
    "json",
    "--json-schema",
    EXTRACTION_JSON_SCHEMA,
  ];
}

export interface ClaudeCliExtractorOptions {
  spawn?: SpawnFn;
  command?: string;
  env?: Record<string, string | undefined>;
  platform?: string;
  sandboxDir?: string;
  timeoutMs?: number;
}

export function createClaudeCliExtractor(options: ClaudeCliExtractorOptions = {}): ExtractorPort {
  const run = options.spawn ?? runSubprocess;
  const command = options.command ?? "claude";
  const timeoutMs = options.timeoutMs ?? EXTRACT_TIMEOUT_MS;

  return {
    name: "claude-cli",
    async extract(input: ExtractionInput, signal?: AbortSignal): Promise<ExtractionOutput> {
      signal?.throwIfAborted();
      const cwd = options.sandboxDir ?? workerSandboxPath(options.env);
      mkdirSync(cwd, { recursive: true });
      const startedAt = Date.now();
      const result = await run({
        command,
        args: buildClaudeArgv(),
        cwd,
        env: buildChildEnv(options.env, options.platform),
        stdin: buildExtractionPrompt(input),
        timeoutMs,
        signal,
      });
      if (result.aborted) throw signal?.reason ?? new DOMException("Aborted", "AbortError");
      if (result.timedOut) throw new ExtractorTimeoutError(`claude timed out after ${timeoutMs}ms`);
      if (result.exitCode !== 0) {
        throw new ExtractorError(
          `claude exited with ${result.exitCode}: ${result.stderr.slice(0, 500)}`,
        );
      }
      return {
        ops: parseEnvelope(result.stdout),
        provider: "claude-cli",
        model: CLAUDE_MODEL,
        durationMs: Date.now() - startedAt,
      };
    },
  };
}

function parseEnvelope(stdout: string): ExtractionOutput["ops"] {
  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw new ExtractorParseError("claude output is not valid JSON");
  }
  if (!envelope || typeof envelope !== "object") {
    throw new ExtractorParseError("claude envelope is not an object");
  }
  const env = envelope as { is_error?: unknown; structured_output?: unknown };
  if (env.is_error === true) throw new ExtractorParseError("claude reported is_error");
  const parsed = ExtractionResultSchema.safeParse(env.structured_output);
  if (!parsed.success) {
    throw new ExtractorParseError(`invalid structured_output: ${parsed.error.message}`);
  }
  return parsed.data.ops;
}
