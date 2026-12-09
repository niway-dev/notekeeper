import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INTERNAL_EXTRACT_SENTINEL, createClaudeCodeAdapter } from "../adapters/claude-code";
import { createRepoKeyResolver } from "../adapters/repo-key";
import type { AdapterContext } from "../adapters/types";
import { openDb } from "../db/client";
import type { NotekeeperDb } from "../db/client";
import { buildClaudeArgv, createClaudeCliExtractor, workerSandboxPath } from "./claude-cli";
import { buildExtractionPrompt, EXTRACT_SENTINEL } from "./prompt";
import type { SpawnRequest } from "./spawn";

const fixture = readFileSync(
  new URL("../__fixtures__/claude-session.jsonl", import.meta.url),
  "utf8",
);
const SESSION = "11111111-aaaa-4bbb-8ccc-000000000001";

let root: string;
let db: NotekeeperDb;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nk-antirec-"));
  db = openDb(":memory:");
  db.migrate();
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const ctx = (): AdapterContext => ({
  db,
  machineId: "test",
  ownedProviderSessionIds: new Set(),
  log: () => {},
});

describe("anti-recursion layers", () => {
  test("sentinel constants agree between extractor and adapter", () => {
    expect(EXTRACT_SENTINEL).toBe(INTERNAL_EXTRACT_SENTINEL);
  });

  test("layer 1: argv always has --no-session-persistence", () => {
    expect(buildClaudeArgv()).toContain("--no-session-persistence");
  });

  test("layers 1-3: the real spawn request carries flag, sandbox cwd and sentinel", async () => {
    const calls: SpawnRequest[] = [];
    const sandboxDir = join(root, "state", "notekeeper", "worker-sandbox");
    const extractor = createClaudeCliExtractor({
      sandboxDir,
      spawn: async (req) => {
        calls.push(req);
        return {
          stdout: JSON.stringify({ structured_output: { ops: [] } }),
          stderr: "",
          exitCode: 0,
          timedOut: false,
          aborted: false,
        };
      },
    });
    const { makeInput } = await import("./claude-cli.test");
    await extractor.extract(makeInput());
    const req = calls[0]!;
    expect(req.args).toContain("--no-session-persistence");
    expect(req.cwd).toBe(sandboxDir);
    expect(req.cwd.split("/")).toContain("worker-sandbox");
    expect(req.stdin.startsWith(EXTRACT_SENTINEL)).toBe(true);
    expect(workerSandboxPath({ XDG_STATE_HOME: "/s" }).split("/")).toContain("worker-sandbox");
    expect(buildExtractionPrompt(makeInput()).startsWith(INTERNAL_EXTRACT_SENTINEL)).toBe(true);
  });

  function adapter() {
    return createClaudeCodeAdapter({
      configDir: root,
      repoKeys: createRepoKeyResolver({ spawn: async () => null }),
    });
  }
  function write(slug: string, id: string, transform: (line: string) => string) {
    const dir = join(root, "projects", slug);
    mkdirSync(dir, { recursive: true });
    const lines = fixture.split("\n").filter(Boolean).slice(0, 9);
    writeFileSync(
      join(dir, `${id}.jsonl`),
      lines.map((l) => transform(l.replaceAll(SESSION, id))).join("\n") + "\n",
    );
  }

  test("adapter drops a session a mock subprocess wrote under the sandbox cwd", async () => {
    const cwd = workerSandboxPath({ XDG_STATE_HOME: "/home/x/.local/state" });
    write("-sandbox", "44444444-aaaa-4bbb-8ccc-000000000004", (l) =>
      l.replaceAll("/work/demo/app", cwd),
    );
    expect((await adapter().ingest(ctx())).turns).toHaveLength(0);
  });

  test("adapter drops a session whose prompt contains the sentinel", async () => {
    write("-work-demo-app", "33333333-aaaa-4bbb-8ccc-000000000003", (l) =>
      l.replace("How should we structure", `${EXTRACT_SENTINEL} How should we structure`),
    );
    expect((await adapter().ingest(ctx())).turns).toHaveLength(0);
  });

  test("control: an ordinary session is still ingested", async () => {
    write("-work-demo-app", "55555555-aaaa-4bbb-8ccc-000000000005", (l) => l);
    expect((await adapter().ingest(ctx())).turns.length).toBeGreaterThan(0);
  });
});
