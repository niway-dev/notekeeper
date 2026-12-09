import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { NormalizedTurn } from "@notekeeper/domain/working-memory";

import { openDb } from "../db/client";
import type { NotekeeperDb } from "../db/client";
import { createAdapterManager } from "./manager";
import type {
  AdapterContext,
  CursorUpdate,
  IngestResult,
  SourceAdapter,
  ThreadMeta,
} from "./types";

type Source = SourceAdapter["source"];
type LogEntry = { level: string; message: string };

let root: string;
let db: NotekeeperDb;
let logs: LogEntry[];
const log = (level: "info" | "warn" | "error", message: string) => {
  logs.push({ level, message });
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nk-manager-"));
  db = openDb(join(root, "notekeeper.db"));
  db.migrate();
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function thread(source: Source, nativeId: string): ThreadMeta {
  return {
    canonicalThreadId: `${source}:${nativeId}`,
    source,
    nativeId,
    repoKey: "github.com/acme/demo",
    workspacePath: "/work/demo",
    branch: "main",
    title: `thread ${nativeId}`,
    lastTurnAt: 1_000,
  };
}

function turn(source: Source, nativeId: string, n: number): NormalizedTurn {
  return {
    turnId: `${source}:${nativeId}:${n}`,
    canonicalThreadId: `${source}:${nativeId}`,
    source,
    repoKey: "github.com/acme/demo",
    branch: "main",
    threadTitle: `thread ${nativeId}`,
    userMessage: { id: `u-${nativeId}-${n}`, text: "question", createdAt: 100 + n },
    assistantMessage: { id: `a-${nativeId}-${n}`, text: "answer", model: "m", createdAt: 200 + n },
  };
}

function resultFor(source: Source, nativeId: string, turns = 1): IngestResult {
  const turnList = Array.from({ length: turns }, (_, i) => turn(source, nativeId, i + 1));
  return { threads: [thread(source, nativeId)], turns: turnList, cursors: [] };
}

interface FakeOptions {
  source: Source;
  owned?: string[] | (() => Promise<string[]>);
  ingest?: (ctx: AdapterContext) => Promise<IngestResult>;
  watch?: (onChange: () => void) => () => void;
}

function fakeAdapter(opts: FakeOptions): SourceAdapter & { seenContexts: AdapterContext[] } {
  const seenContexts: AdapterContext[] = [];
  const adapter: SourceAdapter & { seenContexts: AdapterContext[] } = {
    source: opts.source,
    seenContexts,
    ingest: async (ctx) => {
      seenContexts.push(ctx);
      return opts.ingest ? opts.ingest(ctx) : resultFor(opts.source, "default");
    },
    watch: opts.watch ?? (() => () => undefined),
  };
  if (opts.owned !== undefined) {
    const owned = opts.owned;
    adapter.ownedSessionIds = async () =>
      new Set(typeof owned === "function" ? await owned() : owned);
  }
  return adapter;
}

function countTurns(): number {
  return (db.raw.query("SELECT COUNT(*) AS n FROM turns_buffer").get() as { n: number }).n;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("T3 Code owned session ids reach the other adapter's context, even when listed after it", async () => {
  const callOrder: string[] = [];
  const claude = fakeAdapter({
    source: "claude-code",
    ingest: async () => {
      callOrder.push("claude-code");
      return resultFor("claude-code", "c1");
    },
  });
  const t3 = fakeAdapter({
    source: "t3code",
    owned: ["sess-1", "sess-2"],
    ingest: async () => {
      callOrder.push("t3code");
      return resultFor("t3code", "t1");
    },
  });

  const manager = createAdapterManager({
    db,
    machineId: "machine-a",
    adapters: [claude, t3],
    log,
  });
  await manager.runOnce();

  expect(callOrder).toEqual(["t3code", "claude-code"]);
  const claudeCtx = claude.seenContexts[0];
  expect([...(claudeCtx?.ownedProviderSessionIds ?? [])].sort()).toEqual(["sess-1", "sess-2"]);
});

test("a failing adapter is logged and does not block the others", async () => {
  const broken = fakeAdapter({
    source: "claude-code",
    ingest: async () => {
      throw new Error("disk on fire");
    },
  });
  const healthy = fakeAdapter({
    source: "t3code",
    ingest: async () => resultFor("t3code", "t1", 2),
  });
  const brokenOwned = fakeAdapter({
    source: "codex",
    owned: async () => {
      throw new Error("sqlite locked");
    },
    ingest: async () => resultFor("codex", "x1"),
  });

  const manager = createAdapterManager({
    db,
    machineId: "machine-a",
    adapters: [broken, brokenOwned, healthy],
    log,
  });
  const result = await manager.runOnce();

  expect(result.turnsIngested).toBe(3);
  expect(result.perSource).toEqual({ t3code: 2, "claude-code": 0, codex: 1 });
  expect(countTurns()).toBe(3);
  expect(logs.some((l) => l.level === "error" && l.message.includes("disk on fire"))).toBe(true);
  expect(logs.some((l) => l.level === "error" && l.message.includes("sqlite locked"))).toBe(true);
});

test("threads are written before their turns, with machine_id set", async () => {
  const adapter = fakeAdapter({
    source: "t3code",
    ingest: async () => resultFor("t3code", "t1", 2),
  });
  const manager = createAdapterManager({
    db,
    machineId: "machine-a",
    adapters: [adapter],
    log,
  });
  const result = await manager.runOnce();

  expect(result.turnsIngested).toBe(2);
  expect(logs).toEqual([]);
  const row = db.threads.get("t3code:t1");
  expect(row?.machine_id).toBe("machine-a");
  expect(row?.repo_key).toBe("github.com/acme/demo");
  expect(row?.native_id).toBe("t1");
  expect(row?.archived).toBe(0);
});

function cursorFor(source: Source, key: string): CursorUpdate {
  return {
    source,
    cursor_key: key,
    file_path: `/tmp/${key}`,
    byte_offset: 10,
    last_timestamp: null,
    last_id: null,
    mtime_ms: 0,
  };
}

test("a failed persist rolls back threads, turns and cursors together", async () => {
  db.raw.run(
    "CREATE TRIGGER fail_turns BEFORE INSERT ON turns_buffer BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  const adapter = fakeAdapter({
    source: "t3code",
    ingest: async () => ({
      ...resultFor("t3code", "t1", 1),
      cursors: [cursorFor("t3code", "k1")],
    }),
  });
  const manager = createAdapterManager({ db, machineId: "machine-a", adapters: [adapter], log });
  await manager.runOnce();

  expect(db.cursors.get("t3code", "k1")).toBeNull();
  expect(db.threads.get("t3code:t1")).toBeNull();
  expect(countTurns()).toBe(0);
  expect(logs.some((l) => l.level === "error" && l.message.includes("disk full"))).toBe(true);
});

test("a rolled-back pass does not notify onIngested", async () => {
  db.raw.run(
    "CREATE TRIGGER fail_turns BEFORE INSERT ON cursors BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  const adapter = fakeAdapter({
    source: "t3code",
    ingest: async () => ({
      ...resultFor("t3code", "t1", 1),
      cursors: [cursorFor("t3code", "k1")],
    }),
  });
  const notified: string[][] = [];
  const manager = createAdapterManager({
    db,
    machineId: "machine-a",
    adapters: [adapter],
    log,
    onIngested: (ids) => notified.push(ids),
  });
  await manager.runOnce();

  expect(countTurns()).toBe(0);

  expect(notified.flat()).toEqual([]);
});

test("cursors returned with zero turns are still committed", async () => {
  const adapter = fakeAdapter({
    source: "claude-code",
    ingest: async () => ({ threads: [], turns: [], cursors: [cursorFor("claude-code", "k2")] }),
  });
  const manager = createAdapterManager({ db, machineId: "machine-a", adapters: [adapter], log });
  await manager.runOnce();

  expect(db.cursors.get("claude-code", "k2")?.byte_offset).toBe(10);
  expect(logs).toEqual([]);
});

test("archived thread metadata persists as archived = 1", async () => {
  const adapter = fakeAdapter({
    source: "t3code",
    ingest: async () => {
      const base = resultFor("t3code", "t1");
      return { ...base, threads: base.threads.map((t) => ({ ...t, archived: true })) };
    },
  });
  const manager = createAdapterManager({ db, machineId: "machine-a", adapters: [adapter], log });
  await manager.runOnce();

  expect(db.threads.get("t3code:t1")?.archived).toBe(1);
});

test("a second runOnce over the same results inserts zero turns", async () => {
  const adapter = fakeAdapter({
    source: "claude-code",
    ingest: async () => resultFor("claude-code", "c1", 3),
  });
  const manager = createAdapterManager({
    db,
    machineId: "machine-a",
    adapters: [adapter],
    log,
  });

  expect((await manager.runOnce()).turnsIngested).toBe(3);
  const second = await manager.runOnce();
  expect(second.turnsIngested).toBe(0);
  expect(second.perSource).toEqual({ "claude-code": 0 });
  expect(countTurns()).toBe(3);
});

test("passes never overlap, including passes triggered by watchers", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let runs = 0;
  const ingest = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    runs += 1;
    await sleep(15);
    inFlight -= 1;
    return resultFor("claude-code", `c${runs}`);
  };

  let fire: (() => void) | undefined;
  const adapter = fakeAdapter({
    source: "claude-code",
    ingest,
    watch: (onChange) => {
      fire = onChange;
      return () => undefined;
    },
  });
  const other = fakeAdapter({ source: "t3code", ingest });

  const manager = createAdapterManager({
    db,
    machineId: "machine-a",
    adapters: [adapter, other],
    log,
    debounceMs: 5,
  });

  // Direct calls overlap in time but must still run one at a time.
  await Promise.all([manager.runOnce(), manager.runOnce(), manager.runOnce()]);
  expect(maxInFlight).toBe(1);

  const stop = manager.start();
  for (let i = 0; i < 10; i += 1) {
    fire?.();
    await sleep(2);
  }
  await sleep(120);
  stop();
  await sleep(30);

  expect(maxInFlight).toBe(1);
  expect(runs).toBeGreaterThan(3);
});

test("start() debounces change events into a single pass and stop() stops all watchers", async () => {
  let ingests = 0;
  const onChanges: Array<() => void> = [];
  let stopped = 0;
  const watchFor = (onChange: () => void) => {
    onChanges.push(onChange);
    return () => {
      stopped += 1;
    };
  };
  const adapterA = fakeAdapter({
    source: "t3code",
    watch: watchFor,
    ingest: async () => {
      ingests += 1;
      return resultFor("t3code", "t1");
    },
  });
  const adapterB = fakeAdapter({
    source: "claude-code",
    watch: watchFor,
    ingest: async () => {
      ingests += 1;
      return resultFor("claude-code", "c1");
    },
  });

  const manager = createAdapterManager({
    db,
    machineId: "machine-a",
    adapters: [adapterA, adapterB],
    log,
    debounceMs: 20,
  });
  const stop = manager.start();
  expect(onChanges).toHaveLength(2);

  await sleep(40);
  expect(ingests).toBe(2); // initial catch-up pass, two adapters

  for (let i = 0; i < 5; i += 1) onChanges[0]?.();
  await sleep(80);
  expect(ingests).toBe(4); // one debounced pass, two adapters

  stop();
  expect(stopped).toBe(2);
  onChanges[1]?.();
  await sleep(80);
  expect(ingests).toBe(4);
});
