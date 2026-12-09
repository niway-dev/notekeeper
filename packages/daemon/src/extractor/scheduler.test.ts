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

describe("global concurrency cap", () => {
  interface Held {
    id: string;
    release: () => void;
    fail: (error: Error) => void;
  }

  let active: number;
  let peak: number;
  let started: string[];
  let held: Map<string, Held>;
  let capped: ExtractionScheduler;

  const makeCapped = (maxConcurrent?: number) => {
    let runSeq = 0;
    capped = createExtractionScheduler({
      db,
      newId: () => `capped-run-${++runSeq}`,
      provider: "fake",
      model: "fake-model",
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
      runExtraction: ({ input }) =>
        new Promise<ExtractionRunResult>((resolve, reject) => {
          const id = input.canonicalThreadId;
          started.push(id);
          active++;
          peak = Math.max(peak, active);
          held.set(id, {
            id,
            release: () => {
              active--;
              resolve(okResult([addOp(started.length)]));
            },
            fail: (error) => {
              active--;
              reject(error);
            },
          });
        }),
    });
  };

  const addThread = (id: string, lastTurnAt: number) =>
    db.threads.upsert({
      canonical_thread_id: id,
      source: "t3code",
      native_id: id,
      repo_key: "github.com/acme/repo",
      workspace_path: null,
      branch: "main",
      title: id,
      machine_id: "m1",
      archived: 0,
      last_turn_at: lastTurnAt,
    });

  const addTurnsTo = (id: string, count: number, notify = true) => {
    for (let n = 1; n <= count; n++) {
      db.turns.insertIfAbsent({
        turn_id: `${id}-turn-${n}`,
        canonical_thread_id: id,
        user_message_id: `${id}-u-${n}`,
        user_text: "hi",
        assistant_message_id: `${id}-a-${n}`,
        assistant_text: "hello",
        assistant_model: null,
        turn_created_at: n,
      });
      if (notify) capped.notifyTurn(id);
    }
  };

  const releaseRun = async (id: string) => {
    const entry = held.get(id);
    if (!entry) throw new Error(`${id} is not running`);
    held.delete(id);
    entry.release();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  beforeEach(() => {
    active = 0;
    peak = 0;
    started = [];
    held = new Map();
    makeCapped(2);
  });

  it("never runs more than maxConcurrent extractions at once and drains the rest", async () => {
    const threads = ["a", "b", "c", "d", "e"];
    threads.forEach((id, i) => addThread(id, (i + 1) * 10));
    for (const id of threads) addTurnsTo(id, 4);

    expect(started).toEqual(["a", "b"]);
    expect(peak).toBe(2);

    for (let i = 0; i < 5; i++) {
      const [next] = [...held.keys()];
      await releaseRun(next!);
    }
    await capped.whenIdle();
    expect(started.length).toBe(5);
    expect(new Set(started)).toEqual(new Set(threads));
    expect(peak).toBe(2);
  });

  it("drains the queue newest last_turn_at first", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("old", 30);
    addThread("mid", 50);
    addThread("new", 90);
    for (const id of ["a", "b", "old", "new", "mid"]) addTurnsTo(id, 4);
    expect(started).toEqual(["a", "b"]);

    await releaseRun("a");
    expect(started).toEqual(["a", "b", "new"]);
    await releaseRun("b");
    expect(started).toEqual(["a", "b", "new", "mid"]);
    await releaseRun("new");
    expect(started).toEqual(["a", "b", "new", "mid", "old"]);
    await releaseRun("mid");
    await releaseRun("old");
    await capped.whenIdle();
  });

  it("runs a queued manual refresh ahead of newer queued automatic runs", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("stale", 1);
    addThread("fresh", 99);
    addTurnsTo("a", 4);
    addTurnsTo("b", 4);
    addTurnsTo("fresh", 4);
    addTurnsTo("stale", 1, false);
    const manual = capped.refresh("stale");
    expect(started).toEqual(["a", "b"]);

    await releaseRun("a");
    expect(started).toEqual(["a", "b", "stale"]);
    await releaseRun("stale");
    expect((await manual).status).toBe("succeeded");
    expect(started).toEqual(["a", "b", "stale", "fresh"]);
    await releaseRun("b");
    await releaseRun("fresh");
    await capped.whenIdle();
  });

  it("deduplicates a thread queued twice and upgrades it to the stronger trigger", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("q", 1);
    addThread("newer", 99);
    addTurnsTo("a", 4);
    addTurnsTo("b", 4);
    addTurnsTo("newer", 4);
    addTurnsTo("q", 4); // queued as a ceiling run
    const manual = capped.refresh("q"); // upgrades the queued entry to manual
    expect(await capped.refresh("a")).toEqual({ status: "skipped", reason: "in_flight" });

    await releaseRun("a");
    expect(started).toEqual(["a", "b", "q"]);
    await releaseRun("q");
    expect((await manual).status).toBe("succeeded");
    await releaseRun("b");
    await releaseRun("newer");
    await capped.whenIdle();
    expect(started.filter((id) => id === "q").length).toBe(1);
  });

  it("whenIdle waits for queued runs, not only in-flight ones", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("c", 30);
    for (const id of ["a", "b", "c"]) addTurnsTo(id, 4);
    let idle = false;
    void capped.whenIdle().then(() => {
      idle = true;
    });
    await releaseRun("a");
    await releaseRun("b");
    expect(idle).toBe(false);
    await releaseRun("c");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(idle).toBe(true);
  });

  it("frees the slot when a run fails", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("c", 30);
    for (const id of ["a", "b", "c"]) addTurnsTo(id, 4);
    held.get("a")!.fail(new Error("boom"));
    held.delete("a");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["a", "b", "c"]);
    await releaseRun("b");
    await releaseRun("c");
    await capped.whenIdle();
  });

  it("dispose resolves queued refresh calls as paused and starts nothing new", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("c", 30);
    addTurnsTo("a", 4);
    addTurnsTo("b", 4);
    addTurnsTo("c", 1, false);
    const queued = capped.refresh("c");
    capped.dispose();
    expect(await queued).toMatchObject({ status: "skipped", reason: "paused" });

    await releaseRun("a");
    await releaseRun("b");
    await capped.whenIdle();
    expect(started).toEqual(["a", "b"]);
  });

  it("clamps a non-positive cap to 1 and falls back to the default for NaN or Infinity", async () => {
    for (const [cap, expected] of [
      [0, 1],
      [-1, 1],
      [Number.NaN, 2],
      [Number.POSITIVE_INFINITY, 2],
    ] as const) {
      active = 0;
      peak = 0;
      started = [];
      held = new Map();
      makeCapped(cap);
      const ids = ["x1", "x2", "x3"].map((id) => `${id}-${cap}`);
      ids.forEach((id, i) => addThread(id, i + 1));
      for (const id of ids) addTurnsTo(id, 4);
      expect(started.length).toBe(expected);
      for (let i = 0; i < 3; i++) await releaseRun([...held.keys()][0]!);
      await capped.whenIdle();
      expect(started.length).toBe(3);
    }
  });

  const seedRun = (id: string, status: "succeeded" | "failed", at: number, n: number) => {
    const runId = `seed-${id}-${n}`;
    db.extractorRuns.insert({
      run_id: runId,
      canonical_thread_id: id,
      provider: "fake",
      model: "fake-model",
      turns_count: 1,
      started_at: at,
    });
    db.extractorRuns.finish(runId, {
      status,
      duration_ms: 1,
      finished_at: at,
      ...(status === "failed" ? { error_message: "seed" } : {}),
    });
  };

  it("resolves a queued refresh as failed when post-run bookkeeping throws", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("c", 30);
    addThread("d", 5);
    addTurnsTo("a", 4);
    addTurnsTo("b", 4);
    addTurnsTo("c", 1, false);
    addTurnsTo("d", 4);
    const queued = capped.refresh("c");
    const original = db.turns.listUnextracted;
    db.turns.listUnextracted = (id: string) => {
      if (id === "c") throw new Error("bookkeeping boom");
      return original(id);
    };

    await releaseRun("a");
    const outcome = await Promise.race([
      queued,
      new Promise<string>((resolve) => setTimeout(() => resolve("hung"), 200)),
    ]);
    expect(outcome).toMatchObject({ status: "failed" });
    // The slot and the queue entry were released: d started and whenIdle drains.
    expect(started).toEqual(["a", "b", "d"]);
    db.turns.listUnextracted = original;
    await releaseRun("b");
    await releaseRun("d");
    await capped.whenIdle();
  });

  it("evaluates the cooldown when a queued run starts, not when it is queued", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("c", 30);
    addTurnsTo("a", 4);
    addTurnsTo("b", 4);
    seedRun("c", "succeeded", clock.time, 1);
    clock.time += 1_000; // c ran 1s ago: inside the 15s cooldown
    addTurnsTo("c", 4); // queued as a ceiling run
    expect(started).toEqual(["a", "b"]);

    clock.time += 20_000; // cooldown elapsed while c waited
    await releaseRun("a");
    expect(started).toEqual(["a", "b", "c"]);
    await releaseRun("b");
    await releaseRun("c");
    await capped.whenIdle();
  });

  it("evaluates the circuit breaker when a queued run starts, not when it is queued", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("c", 30);
    addTurnsTo("a", 4);
    addTurnsTo("b", 4);
    for (let n = 1; n <= 3; n++) seedRun("c", "failed", clock.time, n); // breaker open for 5 min
    clock.time += 1_000;
    addTurnsTo("c", 4); // queued as a ceiling run while the breaker is open
    expect(started).toEqual(["a", "b"]);

    clock.time += 6 * 60_000; // breaker pause ended while c waited
    await releaseRun("a");
    expect(started).toEqual(["a", "b", "c"]);
    await releaseRun("b");
    await releaseRun("c");
    await capped.whenIdle();
  });

  it("skips a queued run whose breaker is still open at dequeue time", async () => {
    addThread("a", 10);
    addThread("b", 20);
    addThread("c", 30);
    addTurnsTo("a", 4);
    addTurnsTo("b", 4);
    for (let n = 1; n <= 3; n++) seedRun("c", "failed", clock.time, n);
    addTurnsTo("c", 4);
    await releaseRun("a");
    expect(started).toEqual(["a", "b"]);
    await releaseRun("b");
    await capped.whenIdle();
  });
});
