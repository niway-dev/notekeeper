import { beforeEach, describe, expect, it } from "bun:test";
import {
  emptyWorkingMemory,
  type MemoryPatch,
  type PatchOp,
} from "@notekeeper/domain/working-memory";

import { openDb, type NotekeeperDb } from "../db/client";
import {
  createExtractionScheduler,
  type ExtractionRunResult,
  type ExtractionScheduler,
  type RunExtraction,
} from "./scheduler";

const THREAD = "t3code:abc";

class FakeClock {
  time = 1_000_000;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private seq = 0;
  now = () => this.time;
  setTimer = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.time + ms, fn });
    return id;
  };
  clearTimer = (h: unknown) => void this.timers.delete(h as number);
  get pending() {
    return this.timers.size;
  }
  /** Advances time, firing due timers in order and letting async work settle. */
  async advance(ms: number, idle: () => Promise<void>) {
    const target = this.time + ms;
    for (;;) {
      const next = [...this.timers.entries()]
        .filter(([, t]) => t.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.time = Math.max(this.time, next[1].at);
      next[1].fn();
      await idle();
    }
    this.time = target;
  }
}

let db: NotekeeperDb;
let clock: FakeClock;
let scheduler: ExtractionScheduler;
let calls: number;
let behavior: (n: number) => Promise<ExtractionRunResult>;
let ids: number;

const addOp = (n: number): PatchOp => ({
  op: "add",
  item: {
    id: `item-${n}`,
    kind: "next_step",
    status: "pending",
    text: "do it",
    sourceRef: { messageId: "m", quote: "q" },
  },
});

const okResult = (ops: PatchOp[]): ExtractionRunResult => {
  const patch: MemoryPatch | null =
    ops.length > 0
      ? {
          patchId: `patch-${ids++}`,
          canonicalThreadId: THREAD,
          actor: "extractor",
          ops,
          sourceTurnIds: [],
          createdAt: clock.time,
        }
      : null;
  return {
    patch,
    nextState: {
      ...emptyWorkingMemory(THREAD, clock.time),
      brief: ops.length > 0 ? "changed" : "",
      stateVersion: ops.length > 0 ? 1 : 0,
    },
    appliedOps: ops,
    skippedOps: [],
    output: { ops, provider: "fake", model: "fake-model", durationMs: 1 },
    droppedOps: [],
  };
};

const runExtraction: RunExtraction = () => behavior(++calls);

const addTurn = (n: number) => {
  db.turns.insertIfAbsent({
    turn_id: `turn-${n}`,
    canonical_thread_id: THREAD,
    user_message_id: `u-${n}`,
    user_text: "hi",
    assistant_message_id: `a-${n}`,
    assistant_text: "hello",
    assistant_model: null,
    turn_created_at: n,
  });
  scheduler.notifyTurn(THREAD);
};

const advance = (ms: number) => clock.advance(ms, () => scheduler.whenIdle());
const runs = () =>
  db.raw
    .query("SELECT status, error_message FROM extractor_runs ORDER BY started_at, rowid")
    .all() as {
    status: string;
    error_message: string | null;
  }[];
const unextracted = () => db.turns.listUnextracted(THREAD).length;
const outboxCount = () =>
  (db.raw.query("SELECT COUNT(*) AS c FROM sync_outbox").get() as { c: number }).c;

beforeEach(() => {
  db = openDb(":memory:");
  db.migrate();
  db.threads.upsert({
    canonical_thread_id: THREAD,
    source: "t3code",
    native_id: "abc",
    repo_key: "github.com/acme/repo",
    workspace_path: null,
    branch: "main",
    title: "A thread",
    machine_id: "m1",
    archived: 0,
    last_turn_at: 0,
  });
  clock = new FakeClock();
  calls = 0;
  ids = 0;
  behavior = async () => okResult([addOp(calls)]);
  let runSeq = 0;
  scheduler = createExtractionScheduler({
    db,
    runExtraction,
    newId: () => `run-${++runSeq}`,
    provider: "fake",
    model: "fake-model",
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
});

describe("cadence", () => {
  it("batches turns behind the idle debounce", async () => {
    addTurn(1);
    await advance(30_000);
    addTurn(2); // resets the debounce
    await advance(30_000);
    expect(calls).toBe(0);
    await advance(15_000);
    expect(calls).toBe(1);
    expect(unextracted()).toBe(0);
  });

  it("flushes immediately at the turn ceiling", async () => {
    for (let i = 1; i <= 3; i++) addTurn(i);
    expect(calls).toBe(0);
    addTurn(4);
    await scheduler.whenIdle();
    expect(calls).toBe(1);
    expect(unextracted()).toBe(0);
  });

  it("refresh bypasses the debounce", async () => {
    addTurn(1);
    const outcome = await scheduler.refresh(THREAD);
    expect(outcome.status).toBe("succeeded");
    expect(calls).toBe(1);
  });

  it("is single-flight per thread", async () => {
    let release!: () => void;
    behavior = () =>
      new Promise((resolve) => {
        release = () => resolve(okResult([addOp(1)]));
      });
    addTurn(1);
    const first = scheduler.refresh(THREAD);
    const second = await scheduler.refresh(THREAD);
    expect(second).toEqual({ status: "skipped", reason: "in_flight" });
    release();
    expect((await first).status).toBe("succeeded");
    expect(calls).toBe(1);
  });

  it("defers an automatic run inside the cooldown, manual bypasses it", async () => {
    addTurn(1);
    await scheduler.refresh(THREAD);
    for (let i = 2; i <= 5; i++) addTurn(i); // ceiling flush lands inside the cooldown
    await scheduler.whenIdle();
    expect(calls).toBe(1);
    await advance(15_000);
    expect(calls).toBe(2);
    expect(unextracted()).toBe(0);

    addTurn(6);
    expect((await scheduler.refresh(THREAD)).status).toBe("succeeded");
    expect(calls).toBe(3);
  });
});

describe("circuit breaker", () => {
  it("pauses after 3 failures and recovers after 5 minutes", async () => {
    behavior = async () => {
      throw new Error("boom");
    };
    addTurn(1);
    for (let i = 0; i < 3; i++) {
      expect((await scheduler.refresh(THREAD)).status).toBe("failed");
      await advance(1_000);
    }
    expect(calls).toBe(3);
    expect(await scheduler.refresh(THREAD)).toMatchObject({ status: "skipped", reason: "paused" });
    expect(calls).toBe(3);

    behavior = async () => okResult([addOp(9)]);
    await advance(5 * 60_000);
    expect(calls).toBe(4);
    expect(unextracted()).toBe(0);
    expect(runs().map((r) => r.status)).toEqual(["failed", "failed", "failed", "succeeded"]);
  });
});

describe("atomic commit", () => {
  it("commits memory, turns, outbox and the run together", async () => {
    addTurn(1);
    await scheduler.refresh(THREAD);
    const cache = db.memory.get(THREAD);
    expect(cache?.state_version).toBe(1);
    expect(unextracted()).toBe(0);
    expect(outboxCount()).toBe(1);
    expect(runs()).toEqual([{ status: "succeeded", error_message: null }]);
  });

  it("writes no outbox row and keeps memory on a no-op, but marks turns extracted", async () => {
    behavior = async () => okResult([]);
    addTurn(1);
    const outcome = await scheduler.refresh(THREAD);
    expect(outcome).toMatchObject({ status: "succeeded", appliedOps: 0 });
    expect(outboxCount()).toBe(0);
    expect(db.memory.get(THREAD)).toBeNull();
    expect(unextracted()).toBe(0);
  });

  it("rolls everything back when a step throws, leaving a failed run", async () => {
    db.outbox.enqueue = () => {
      throw new Error("disk full");
    };
    addTurn(1);
    const outcome = await scheduler.refresh(THREAD);
    expect(outcome).toMatchObject({ status: "failed", error: "disk full" });
    expect(db.memory.get(THREAD)).toBeNull();
    expect(unextracted()).toBe(1);
    expect(outboxCount()).toBe(0);
    expect(runs()).toEqual([{ status: "failed", error_message: "disk full" }]);
  });

  it("leaves turns unextracted and memory untouched when the extractor fails", async () => {
    behavior = async () => {
      throw new Error("parse error");
    };
    addTurn(1);
    await scheduler.refresh(THREAD);
    expect(unextracted()).toBe(1);
    expect(db.memory.get(THREAD)).toBeNull();
    expect(outboxCount()).toBe(0);
    expect(runs()).toEqual([{ status: "failed", error_message: "parse error" }]);
  });
});
