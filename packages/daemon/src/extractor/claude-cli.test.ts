import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtractionInput } from "@notekeeper/application/working-memory";

import {
  buildChildEnv,
  buildClaudeArgv,
  createClaudeCliExtractor,
  ExtractorParseError,
  ExtractorTimeoutError,
  workerSandboxPath,
} from "./claude-cli";
import { buildExtractionPrompt, EXTRACT_SENTINEL, MAX_MESSAGE_CHARS } from "./prompt";
import { EXTRACTION_JSON_SCHEMA } from "./schema";
import type { SpawnRequest, SpawnResult } from "./spawn";

export function makeInput(overrides: Partial<ExtractionInput> = {}): ExtractionInput {
  return {
    canonicalThreadId: "claude-code:abc",
    threadTitle: "Cache layer",
    repoKey: "github.com/x/y",
    currentState: {
      canonicalThreadId: "claude-code:abc",
      brief: "Designing the cache.",
      items: [
        {
          id: "i1",
          kind: "decision",
          status: "confirmed",
          text: "Human edited decision",
          sourceRef: { messageId: "m0", quote: "q" },
          editedByHuman: true,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: "i2",
          kind: "open_question",
          status: "open",
          text: "Eviction policy?",
          sourceRef: { messageId: "m0", quote: "q" },
          editedByHuman: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      stateVersion: 1,
    } as ExtractionInput["currentState"],
    bufferedTurns: [
      {
        turnId: "t1",
        canonicalThreadId: "claude-code:abc",
        source: "claude-code",
        repoKey: "github.com/x/y",
        branch: null,
        threadTitle: "Cache layer",
        userMessage: { id: "u1", text: "go with option B", createdAt: 1 },
        assistantMessage: { id: "a1", text: "Done.", createdAt: 2 },
      },
    ],
    ...overrides,
  };
}

const ok = (stdout: string, extra: Partial<SpawnResult> = {}): SpawnResult => ({
  stdout,
  stderr: "",
  exitCode: 0,
  timedOut: false,
  aborted: false,
  ...extra,
});

const validEnvelope = JSON.stringify({
  type: "result",
  is_error: false,
  structured_output: {
    ops: [
      {
        op: "add",
        item: {
          id: "n1",
          kind: "decision",
          status: "confirmed",
          text: "Use option B",
          sourceRef: { messageId: "u1", quote: "go with option B" },
        },
      },
    ],
  },
});

function harness(result: SpawnResult | (() => Promise<SpawnResult>), env = {}) {
  const calls: SpawnRequest[] = [];
  const sandboxDir = join(mkdtempSync(join(tmpdir(), "nk-sbx-")), "worker-sandbox");
  const extractor = createClaudeCliExtractor({
    sandboxDir,
    env,
    spawn: async (req) => {
      calls.push(req);
      return typeof result === "function" ? result() : result;
    },
  });
  return { extractor, calls, sandboxDir };
}

describe("claude-cli extractor", () => {
  test("argv carries the exact invocation contract and prompt goes via stdin", async () => {
    const { extractor, calls } = harness(ok(validEnvelope));
    const out = await extractor.extract(makeInput());
    expect(out.ops).toHaveLength(1);
    expect(out.provider).toBe("claude-cli");
    expect(out.model).toBe("haiku");
    const req = calls[0]!;
    expect(req.command).toBe("claude");
    expect(req.args).toEqual([
      "-p",
      "--model",
      "haiku",
      "--effort",
      "low",
      "--tools",
      "",
      "--no-session-persistence",
      "--output-format",
      "json",
      "--json-schema",
      EXTRACTION_JSON_SCHEMA,
    ]);
    expect(req.args.join(" ")).not.toContain("go with option B");
    expect(req.stdin).toContain("go with option B");
    expect(req.timeoutMs).toBe(45_000);
  });

  test("child env is the strict allowlist and never carries NOTEKEEPER_TOKEN", async () => {
    const { extractor, calls } = harness(ok(validEnvelope), {
      PATH: "/bin",
      HOME: "/home/x",
      NOTEKEEPER_TOKEN: "secret",
      HTTPS_PROXY: "http://p",
      ANTHROPIC_API_KEY: "k",
      CLAUDE_CONFIG_DIR: "/cfg",
      USERPROFILE: "C:\\u",
    });
    await extractor.extract(makeInput());
    expect(calls[0]!.env).toEqual({ PATH: "/bin", HOME: "/home/x", CLAUDE_CONFIG_DIR: "/cfg" });
    expect(buildChildEnv({ USERPROFILE: "C:\\u", PATH: "p" }, "win32")).toEqual({
      USERPROFILE: "C:\\u",
      PATH: "p",
    });
  });

  test("workerSandboxPath honours XDG_STATE_HOME", () => {
    expect(workerSandboxPath({ XDG_STATE_HOME: "/s" })).toBe("/s/notekeeper/worker-sandbox");
    expect(workerSandboxPath({})).toEndWith(".local/state/notekeeper/worker-sandbox");
  });

  test("timeout and non-zero exit are errors", async () => {
    const t = harness(ok("", { timedOut: true, exitCode: null }));
    await expect(t.extractor.extract(makeInput())).rejects.toBeInstanceOf(ExtractorTimeoutError);
    const f = harness(ok("", { exitCode: 1, stderr: "boom" }));
    await expect(f.extractor.extract(makeInput())).rejects.toThrow(/exited with 1/);
  });

  test("abort signal is forwarded and surfaces as an abort", async () => {
    const ac = new AbortController();
    const h = harness(ok("", { aborted: true, exitCode: null }));
    ac.abort();
    await expect(h.extractor.extract(makeInput(), ac.signal)).rejects.toBeDefined();
    expect(h.calls).toHaveLength(0);
    const ac2 = new AbortController();
    const h2 = harness(async () => {
      ac2.abort();
      return ok("", { aborted: true, exitCode: null });
    });
    await expect(h2.extractor.extract(makeInput(), ac2.signal)).rejects.toBeDefined();
    expect(h2.calls[0]!.signal).toBe(ac2.signal);
  });

  test.each([
    ["not json", "nope"],
    ["not an object", "123"],
    ["is_error", JSON.stringify({ is_error: true, structured_output: { ops: [] } })],
    ["missing structured_output", JSON.stringify({ result: "text" })],
    ["extra keys", JSON.stringify({ structured_output: { ops: [], extra: 1 } })],
    ["bad op", JSON.stringify({ structured_output: { ops: [{ op: "explode" }] } })],
    [
      "bad status",
      JSON.stringify({
        structured_output: {
          ops: [
            {
              op: "add",
              item: {
                id: "x",
                kind: "decision",
                status: "maybe",
                text: "t",
                sourceRef: { messageId: "u1", quote: "q" },
              },
            },
          ],
        },
      }),
    ],
  ])("malformed output (%s) throws ExtractorParseError", async (_name, stdout) => {
    const { extractor } = harness(ok(stdout));
    await expect(extractor.extract(makeInput())).rejects.toBeInstanceOf(ExtractorParseError);
  });

  test("empty ops is valid", async () => {
    const { extractor } = harness(ok(JSON.stringify({ structured_output: { ops: [] } })));
    expect((await extractor.extract(makeInput())).ops).toEqual([]);
  });

  test("sandbox directory is created", async () => {
    const { extractor, sandboxDir } = harness(ok(validEnvelope));
    await extractor.extract(makeInput());
    expect(Bun.file(sandboxDir).name).toBe(sandboxDir);
    expect(require("node:fs").statSync(sandboxDir).isDirectory()).toBe(true);
  });
});

describe("prompt", () => {
  test("starts with the sentinel, marks human items READ-ONLY, truncates messages", () => {
    const long = "x".repeat(MAX_MESSAGE_CHARS + 500);
    const input = makeInput();
    input.bufferedTurns[0]!.userMessage.text = long;
    const prompt = buildExtractionPrompt(input);
    expect(prompt.startsWith(EXTRACT_SENTINEL)).toBe(true);
    expect(prompt).toContain("READ-ONLY item ids (human-edited): i1");
    expect(prompt).toContain('"readOnly":true');
    expect(prompt).not.toContain("x".repeat(MAX_MESSAGE_CHARS + 1));
    expect(prompt).toContain('never "confirmed"');
  });

  test("buildClaudeArgv is stable", () => {
    expect(buildClaudeArgv()).toContain("--no-session-persistence");
  });
});
