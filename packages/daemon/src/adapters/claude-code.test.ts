import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDb } from "../db/client";
import type { NotekeeperDb } from "../db/client";
import { createClaudeCodeAdapter, INTERNAL_EXTRACT_SENTINEL } from "./claude-code";
import { createRepoKeyResolver } from "./repo-key";
import type { AdapterContext } from "./types";

const SESSION = "11111111-aaaa-4bbb-8ccc-000000000001";
const fixture = readFileSync(
  new URL("../__fixtures__/claude-session.jsonl", import.meta.url),
  "utf8",
);

let root: string;
let db: NotekeeperDb;
let spawnCalls: string[];

function makeAdapter() {
  return createClaudeCodeAdapter({
    configDir: root,
    repoKeys: createRepoKeyResolver({
      spawn: async (cwd) => {
        spawnCalls.push(cwd);
        return "git@github-csdev:niway-dev/notekeeper.git";
      },
    }),
  });
}

function ctx(owned: ReadonlySet<string> = new Set()): AdapterContext {
  return { db, machineId: "test", ownedProviderSessionIds: owned, log: () => {} };
}

function sessionFile(slug = "-work-demo-app", id = SESSION): string {
  const dir = join(root, "projects", slug);
  mkdirSync(dir, { recursive: true });
  return join(dir, `${id}.jsonl`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nk-claude-"));
  db = openDb(":memory:");
  db.migrate();
  spawnCalls = [];
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe("claude-code adapter", () => {
  test("pairs human text with final assistant text and strips tool and sidechain content", async () => {
    writeFileSync(sessionFile(), fixture);
    const { turns, threads } = await makeAdapter().ingest(ctx());

    expect(turns).toHaveLength(2);
    expect(turns[0]?.userMessage.text).toBe("How should we structure the cache layer?");
    expect(turns[0]?.assistantMessage.text).toBe("Use a write-through cache keyed by thread id.");
    expect(turns[0]?.assistantMessage.model).toBe("claude-test-1");
    expect(turns[1]?.userMessage.text).toBe("Okay, and eviction?");
    const blob = JSON.stringify(turns);
    for (const leaked of [
      "TOOL_OUTPUT_SHOULD_BE_STRIPPED",
      "SECRET_TOOL_INPUT",
      "SIDECHAIN_TEXT",
      "meta context",
    ]) {
      expect(blob).not.toContain(leaked);
    }
    expect(turns[0]?.canonicalThreadId).toBe(`claude-code:${SESSION}`);
    expect(turns[0]?.repoKey).toBe("github.com/niway-dev/notekeeper");
    expect(turns[0]?.branch).toBe("feat/demo");
    expect(threads).toHaveLength(1);
    expect(threads[0]?.title).toBe("Synthetic demo session");
    expect(threads[0]?.workspacePath).toBe("/work/demo/app");
    expect(new Set(turns.map((t) => t.turnId)).size).toBe(2);
  });

  test("is idempotent: a second pass yields nothing and turn ids are deterministic", async () => {
    writeFileSync(sessionFile(), fixture);
    const first = await makeAdapter().ingest(ctx());
    expect((await makeAdapter().ingest(ctx())).turns).toHaveLength(0);
    db.cursors.upsert({ ...db.cursors.get("claude-code", sessionFile())!, byte_offset: 0 });
    const replay = await makeAdapter().ingest(ctx());
    expect(replay.turns.map((t) => t.turnId)).toEqual(first.turns.map((t) => t.turnId));
  });

  test("partial trailing line is never parsed; completing it loses and duplicates nothing", async () => {
    const path = sessionFile();
    const lines = fixture.split("\n").filter(Boolean);
    const head = lines.slice(0, 9).join("\n") + "\n"; // through the first end_turn
    const secondUser = lines[10]!;
    writeFileSync(path, head + secondUser.slice(0, 40)); // half a line, no newline

    const adapter = makeAdapter();
    const one = await adapter.ingest(ctx());
    expect(one.turns).toHaveLength(1);
    expect(db.cursors.get("claude-code", path)?.byte_offset).toBe(Buffer.byteLength(head));

    appendFileSync(path, secondUser.slice(40) + "\n" + lines[11]! + "\n");
    const two = await adapter.ingest(ctx());
    expect(two.turns).toHaveLength(1);
    expect(two.turns[0]?.userMessage.text).toBe("Okay, and eviction?");
    expect((await adapter.ingest(ctx())).turns).toHaveLength(0);
  });

  test("an in-flight turn is re-read once its assistant reply completes", async () => {
    const path = sessionFile();
    const lines = fixture.split("\n").filter(Boolean);
    writeFileSync(path, lines.slice(0, 6).join("\n") + "\n"); // user + tool calls, no end_turn yet
    const adapter = makeAdapter();
    expect((await adapter.ingest(ctx())).turns).toHaveLength(0);
    appendFileSync(path, lines.slice(6, 9).join("\n") + "\n");
    const { turns } = await adapter.ingest(ctx());
    expect(turns).toHaveLength(1);
    expect(turns[0]?.userMessage.text).toBe("How should we structure the cache layer?");
  });

  test("sidechain records and subagents/ files are excluded", async () => {
    writeFileSync(sessionFile(), fixture);
    const subDir = join(root, "projects", "-work-demo-app", SESSION, "subagents");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(
      join(subDir, "agent-1.jsonl"),
      fixture.replaceAll(SESSION, "22222222-aaaa-4bbb-8ccc-000000000002"),
    );
    const { turns } = await makeAdapter().ingest(ctx());
    expect(turns.every((t) => t.canonicalThreadId === `claude-code:${SESSION}`)).toBe(true);
    expect(turns).toHaveLength(2);
  });

  test("sentinel content and worker-sandbox cwd are filtered, and stay filtered on append", async () => {
    const sentinelPath = sessionFile("-work-demo-app", "33333333-aaaa-4bbb-8ccc-000000000003");
    const lines = fixture.split("\n").filter(Boolean);
    const tainted = lines
      .slice(0, 9)
      .map((l) => l.replaceAll(SESSION, "33333333-aaaa-4bbb-8ccc-000000000003"));
    tainted[2] = tainted[2]!.replace(
      "How should we structure",
      `${INTERNAL_EXTRACT_SENTINEL} How should we structure`,
    );
    writeFileSync(sentinelPath, tainted.join("\n") + "\n");

    const sandboxId = "44444444-aaaa-4bbb-8ccc-000000000004";
    writeFileSync(
      sessionFile("-sandbox", sandboxId),
      lines
        .slice(0, 9)
        .map((l) =>
          l
            .replaceAll(SESSION, sandboxId)
            .replaceAll("/work/demo/app", "/home/x/.notekeeper/worker-sandbox"),
        )
        .join("\n") + "\n",
    );

    const adapter = makeAdapter();
    expect((await adapter.ingest(ctx())).turns).toHaveLength(0);
    appendFileSync(
      sentinelPath,
      lines
        .slice(10)
        .map((l) => l.replaceAll(SESSION, "33333333-aaaa-4bbb-8ccc-000000000003"))
        .join("\n") + "\n",
    );
    expect((await adapter.ingest(ctx())).turns).toHaveLength(0);
  });

  test("falls back to local:<basename> and caches git lookups with a TTL", async () => {
    let now = 0;
    let calls = 0;
    const resolver = createRepoKeyResolver({
      spawn: async () => {
        calls++;
        return null;
      },
      ttlMs: 1000,
      now: () => now,
    });
    expect(await resolver.resolve("/work/demo/app")).toBe("local:app");
    expect(await resolver.resolve("/work/demo/app")).toBe("local:app");
    expect(calls).toBe(1);
    now = 2000;
    await resolver.resolve("/work/demo/app");
    expect(calls).toBe(2);
  });

  test("git is spawned once per cwd across passes", async () => {
    writeFileSync(sessionFile(), fixture);
    await makeAdapter().ingest(ctx());
    expect(spawnCalls).toEqual(["/work/demo/app"]);
  });

  test("watch fires on jsonl changes and stops cleanly", async () => {
    mkdirSync(join(root, "projects", "-work-demo-app"), { recursive: true });
    let fired = 0;
    const stop = createClaudeCodeAdapter({ configDir: root, pollMs: 50 }).watch(() => fired++);
    await new Promise((r) => setTimeout(r, 200));
    stop();
    expect(fired).toBeGreaterThan(0);
  });
});
