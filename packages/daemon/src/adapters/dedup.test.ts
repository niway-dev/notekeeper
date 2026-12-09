import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDb } from "../db/client";
import type { NotekeeperDb } from "../db/client";
import { createClaudeCodeAdapter } from "./claude-code";
import { createRepoKeyResolver } from "./repo-key";
import type { AdapterContext, IngestResult, SourceAdapter } from "./types";

const SESSION = "11111111-aaaa-4bbb-8ccc-000000000001";
const fixture = readFileSync(
  new URL("../__fixtures__/claude-session.jsonl", import.meta.url),
  "utf8",
);

/** Ingests, then commits the returned cursors the way the manager does. */
async function run(adapter: SourceAdapter, context: AdapterContext): Promise<IngestResult> {
  const result = await adapter.ingest(context);
  for (const cursor of result.cursors) db.cursors.upsert(cursor);
  return result;
}

let root: string;
let db: NotekeeperDb;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nk-dedup-"));
  db = openDb(":memory:");
  db.migrate();
  const dir = join(root, "projects", "-work-demo-app");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${SESSION}.jsonl`), fixture);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test("a sessionId owned by T3 Code yields zero Claude Code turns, now and on later passes", async () => {
  const adapter = createClaudeCodeAdapter({
    configDir: root,
    repoKeys: createRepoKeyResolver({ spawn: async () => null }),
  });
  const owned = new Set([SESSION]);
  const ctx = { db, machineId: "m", ownedProviderSessionIds: owned, log: () => {} };

  const first = await run(adapter, ctx);
  expect(first.turns).toHaveLength(0);
  expect(first.threads).toHaveLength(0);
  expect((await run(adapter, ctx)).turns).toHaveLength(0);
  expect(db.threads.get(`claude-code:${SESSION}`)).toBeNull();
});

test("the same session is ingested exactly once when it is not owned", async () => {
  const adapter = createClaudeCodeAdapter({
    configDir: root,
    repoKeys: createRepoKeyResolver({ spawn: async () => null }),
  });
  const ctx = { db, machineId: "m", ownedProviderSessionIds: new Set<string>(), log: () => {} };
  expect((await run(adapter, ctx)).turns).toHaveLength(2);
  expect((await run(adapter, ctx)).turns).toHaveLength(0);
});
