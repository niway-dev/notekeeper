import { beforeEach, describe, expect, it } from "bun:test";
import type { MemoryItem, MemoryPatch } from "@notekeeper/domain/working-memory";

import { openDb, type NotekeeperDb } from "../db/client";
import { createSyncClient, type FetchLike } from "./client";
import {
  assertPayloadSafe,
  createOutboxSyncWorker,
  PayloadGuardError,
  type OutboxSyncWorker,
} from "./worker";

const THREAD = "t3code:abc";
let t = 1_000_000;
let db: NotekeeperDb;
let worker: OutboxSyncWorker;
let logs: string[];
let seen: Array<{ url: string; body: any; auth: string | null }>;
let respond: (url: string, body: any) => Response | Promise<Response>;
let refreshed: string[];
let refreshOutcome: (id: string) => { enqueuedPatch: boolean } | void | Promise<unknown>;

const ok = (
  extra: Partial<{
    status: string;
    stateVersion: number;
    items: MemoryItem[];
    removedIds: string[];
    humanBrief: { brief: string; editedByHuman: true } | null;
  }> = {},
) =>
  Response.json({
    status: extra.status ?? "applied",
    stateVersion: extra.stateVersion ?? 1,
    humanEditedItems: extra.items ?? [],
    humanRemovedItemIds: extra.removedIds ?? [],
    humanBrief: extra.humanBrief ?? null,
  });

const item = (id: string, text: string, editedByHuman = true): MemoryItem => ({
  id,
  kind: "next_step",
  status: "pending",
  text,
  sourceRef: { messageId: "m1", quote: "q" },
  editedByHuman,
  createdAt: 1,
  updatedAt: 2,
});

const patch = (n: number): MemoryPatch => ({
  patchId: `p${n}`,
  canonicalThreadId: THREAD,
  actor: "extractor",
  ops: [
    { op: "set_brief", brief: `brief ${n}` },
    { op: "add", item: { ...item(`i${n}`, `step ${n}`), editedByHuman: undefined } as never },
  ],
  sourceTurnIds: [`turn${n}`],
  createdAt: t,
});

const enqueue = (n: number) => {
  t += 10;
  db.outbox.enqueue({
    patch_id: `p${n}`,
    canonical_thread_id: THREAD,
    payload_json: JSON.stringify(patch(n)),
    created_at: t,
  });
};

beforeEach(() => {
  t = 1_000_000;
  db = openDb(":memory:");
  db.migrate();
  db.threads.upsert({
    canonical_thread_id: THREAD,
    source: "t3code",
    native_id: "abc",
    repo_key: "r/k",
    workspace_path: null,
    branch: "main",
    title: "Thread",
    machine_id: "m",
    archived: 0,
    last_turn_at: 5,
  });
  db.memory.put({
    canonical_thread_id: THREAD,
    state_json: JSON.stringify({
      canonicalThreadId: THREAD,
      brief: "",
      items: [item("h1", "old text", false)],
      stateVersion: 3,
      updatedAt: 1,
    }),
    state_version: 3,
  });
  logs = [];
  seen = [];
  refreshed = [];
  refreshOutcome = () => undefined;
  respond = () => ok();
  const fetchImpl: FetchLike = async (url, init) => {
    seen.push({
      url,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      auth: new Headers(init?.headers as Record<string, string>).get("Authorization"),
    });
    return respond(url, seen.at(-1)!.body);
  };
  worker = createOutboxSyncWorker({
    db,
    client: createSyncClient({ siteUrl: "https://x.convex.site/", token: "tok", fetch: fetchImpl }),
    machineId: "mach",
    daemonVersion: "1.2.3",
    now: () => t,
    log: (l, m) => logs.push(`${l}: ${m}`),
    onRefreshRequested: (id) => {
      refreshed.push(id);
      return refreshOutcome(id) as never;
    },
  });
});

describe("OutboxSyncWorker", () => {
  it("sends the wire body with bearer auth and marks rows synced", async () => {
    enqueue(1);
    expect(await worker.flush()).toMatchObject({ sent: 1, failed: 0 });
    expect(seen[0]!.url).toBe("https://x.convex.site/api/sync");
    expect(seen[0]!.auth).toBe("Bearer tok");
    expect(seen[0]!.body).toMatchObject({
      patchId: "p1",
      machineId: "mach",
      brief: "brief 1",
      threadMeta: { canonicalThreadId: THREAD, branch: "main", daemonVersion: "1.2.3" },
    });
    expect(db.outbox.get("p1")!.synced_at).toBe(t);
  });

  it("backs off on 503 and ECONNREFUSED without losing rows, then flushes FIFO", async () => {
    enqueue(1);
    enqueue(2);
    respond = () => new Response("down", { status: 503 });
    await worker.flush();
    const first = db.outbox.get("p1")!;
    expect(first.attempts).toBe(1);
    expect(first.next_retry_at).toBe(t + 2_000);
    expect(first.synced_at).toBeNull();
    expect(db.outbox.get("p2")!.attempts).toBe(0);

    respond = () => {
      throw new Error("connect ECONNREFUSED");
    };
    t += 2_000;
    await worker.flush();
    const second = db.outbox.get("p1")!;
    expect(second.attempts).toBe(2);
    expect(second.next_retry_at).toBe(t + 4_000);
    expect(second.last_error).toContain("ECONNREFUSED");
    expect(db.outbox.listDue(t + 1_000_000)).toHaveLength(2);

    seen.length = 0;
    respond = () => ok();
    t += 4_000;
    await worker.flush();
    expect(seen.map((s) => s.body.patchId)).toEqual(["p1", "p2"]);
    expect(db.outbox.listDue(t + 1_000_000)).toHaveLength(0);
  });

  it("caps backoff at five minutes", async () => {
    enqueue(1);
    respond = () => new Response("x", { status: 500 });
    for (let i = 0; i < 12; i++) {
      t = Math.max(t, db.outbox.get("p1")!.next_retry_at);
      await worker.flush();
    }
    const row = db.outbox.get("p1")!;
    expect(row.next_retry_at - t).toBe(300_000);
  });

  it("pauses on 401, keeps rows and logs token instructions", async () => {
    enqueue(1);
    enqueue(2);
    respond = () => Response.json({ error: "unauthorized" }, { status: 401 });
    const result = await worker.flush();
    expect(result.paused).toBe(true);
    expect(worker.paused).toBe(true);
    expect(logs.join("\n")).toContain("NOTEKEEPER_TOKEN");
    expect(db.outbox.listDue(t)).toHaveLength(2);
    seen.length = 0;
    await worker.flush();
    expect(seen).toHaveLength(0);
    worker.resume();
    respond = () => ok();
    await worker.flush();
    expect(db.outbox.listDue(t)).toHaveLength(0);
  });

  it("treats duplicate responses as success", async () => {
    enqueue(1);
    respond = () => ok({ status: "duplicate" });
    await worker.flush();
    expect(db.outbox.get("p1")!.synced_at).not.toBeNull();
  });

  it("merges human-edited items into memory_cache and bumps state_version", async () => {
    enqueue(1);
    respond = () =>
      ok({
        stateVersion: 9,
        items: [item("h1", "edited in browser"), item("h2", "new human item")],
      });
    await worker.flush();
    const row = db.memory.get(THREAD)!;
    expect(row.state_version).toBe(9);
    const state = JSON.parse(row.state_json);
    expect(state.stateVersion).toBe(9);
    expect(state.items.find((i: MemoryItem) => i.id === "h1")).toMatchObject({
      text: "edited in browser",
      editedByHuman: true,
    });
    expect(state.items.map((i: MemoryItem) => i.id)).toContain("h2");
  });

  it("bumps state_version even when the server version is not ahead", async () => {
    enqueue(1);
    respond = () => ok({ stateVersion: 1, items: [item("h1", "edited")] });
    await worker.flush();
    expect(db.memory.get(THREAD)!.state_version).toBe(4);
  });

  it("removes human-deleted items from memory_cache and bumps state_version", async () => {
    enqueue(1);
    respond = () => ok({ stateVersion: 2, removedIds: ["h1", "never-seen"] });
    await worker.flush();
    const row = db.memory.get(THREAD)!;
    const state = JSON.parse(row.state_json);
    expect(state.items.map((i: MemoryItem) => i.id)).toEqual([]);
    expect(row.state_version).toBe(4);
    expect(state.stateVersion).toBe(4);
    expect(row.last_synced_version).toBe(2);
  });

  it("treats a removal id that is not present locally as a no-op but still advances last_synced_version", async () => {
    enqueue(1);
    respond = () => ok({ stateVersion: 6, removedIds: ["never-seen"] });
    await worker.flush();
    const row = db.memory.get(THREAD)!;
    expect(row.state_version).toBe(3);
    expect(row.last_synced_version).toBe(6);
  });

  it("applies a human-edited brief and flags it", async () => {
    enqueue(1);
    respond = () => ok({ stateVersion: 2, humanBrief: { brief: "Edited", editedByHuman: true } });
    await worker.flush();
    const row = db.memory.get(THREAD)!;
    expect(JSON.parse(row.state_json).brief).toBe("Edited");
    expect(row.brief_edited_by_human).toBe(1);
    expect(row.state_version).toBe(4);
    expect(row.last_synced_version).toBe(2);
  });

  it("does not create a synthetic memory row when the server has nothing for an unknown thread", async () => {
    db.raw.exec("DELETE FROM memory_cache");
    enqueue(1);
    respond = () => ok({ stateVersion: 4 });
    await worker.flush();
    expect(db.memory.get(THREAD)).toBeNull();
  });

  it("sends the persisted last_synced_version as knownStateVersion and keeps it monotonic", async () => {
    db.memory.put({
      canonical_thread_id: THREAD,
      state_json: db.memory.get(THREAD)!.state_json,
      state_version: 3,
      last_synced_version: 5,
    });
    enqueue(1);
    enqueue(2);
    respond = () => ok({ stateVersion: 9 });
    await worker.flush();
    expect(seen.map((s) => s.body.knownStateVersion)).toEqual([5, 9]);
    expect(db.memory.get(THREAD)!.last_synced_version).toBe(9);
    expect(db.memory.get(THREAD)!.state_version).toBe(3);
    respond = () => ok({ stateVersion: 2 });
    enqueue(3);
    await worker.flush();
    expect(db.memory.get(THREAD)!.last_synced_version).toBe(9);
  });

  it("forwards threadMeta.archived from the local thread row", async () => {
    enqueue(1);
    await worker.flush();
    expect(seen[0]!.body.threadMeta.archived).toBe(false);
    db.threads.upsert({ ...db.threads.get(THREAD)!, archived: 1 });
    enqueue(2);
    await worker.flush();
    expect(seen[1]!.body.threadMeta.archived).toBe(true);
  });

  describe("refresh acknowledgement", () => {
    const acks = () => seen.filter((s) => s.url.endsWith("/api/ack-refresh"));
    beforeEach(() => {
      respond = (url) =>
        url.includes("/api/pending-refreshes")
          ? Response.json({ canonicalThreadIds: [THREAD, "other"] })
          : Response.json({ cleared: true });
    });

    it("posts ack-refresh when the refresh produced no patch", async () => {
      refreshOutcome = () => ({ enqueuedPatch: false });
      await worker.checkRefreshes();
      expect(acks().map((a) => a.body)).toEqual([
        { canonicalThreadId: THREAD, machineId: "mach" },
        { canonicalThreadId: "other", machineId: "mach" },
      ]);
      expect(acks()[0]!.auth).toBe("Bearer tok");
    });

    it("skips ack-refresh when a patch was enqueued or the callback returns nothing", async () => {
      refreshOutcome = (id) => (id === THREAD ? { enqueuedPatch: true } : undefined);
      await worker.checkRefreshes();
      expect(acks()).toHaveLength(0);
    });

    it("skips ack-refresh when the refresh throws, and keeps going", async () => {
      refreshOutcome = (id) => {
        if (id === THREAD) throw new Error("boom");
        return { enqueuedPatch: false };
      };
      await worker.checkRefreshes();
      expect(acks().map((a) => a.body.canonicalThreadId)).toEqual(["other"]);
      expect(logs.join("\n")).toContain("boom");
    });

    it("logs and continues when ack-refresh fails", async () => {
      refreshOutcome = () => ({ enqueuedPatch: false });
      respond = (url) =>
        url.includes("/api/pending-refreshes")
          ? Response.json({ canonicalThreadIds: [THREAD, "other"] })
          : new Response("down", { status: 500 });
      await worker.checkRefreshes();
      expect(acks()).toHaveLength(2);
      expect(logs.some((l) => l.startsWith("warn:") && l.includes("ack"))).toBe(true);
      expect(worker.paused).toBe(false);
    });

    it("pauses sync when ack-refresh is unauthorized", async () => {
      refreshOutcome = () => ({ enqueuedPatch: false });
      respond = (url) =>
        url.includes("/api/pending-refreshes")
          ? Response.json({ canonicalThreadIds: [THREAD, "other"] })
          : Response.json({ error: "unauthorized" }, { status: 401 });
      await worker.checkRefreshes();
      expect(worker.paused).toBe(true);
      expect(acks()).toHaveLength(1);
    });
  });

  it("invokes onRefreshRequested for pending refreshes", async () => {
    respond = (url) => {
      expect(url).toContain("/api/pending-refreshes?machineId=mach");
      return Response.json({ canonicalThreadIds: [THREAD, "other"] });
    };
    await worker.checkRefreshes();
    expect(refreshed).toEqual([THREAD, "other"]);
  });

  it("does not send rows whose payload carries raw turn text", async () => {
    const bad = { ...patch(7), userMessage: { text: "secret transcript" } };
    db.outbox.enqueue({
      patch_id: "p7",
      canonical_thread_id: THREAD,
      payload_json: JSON.stringify(bad),
      created_at: t,
    });
    const result = await worker.flush();
    expect(result.failed).toBe(1);
    expect(seen).toHaveLength(0);
    expect(db.outbox.get("p7")!.last_error).toContain("userMessage");
    expect(db.outbox.get("p7")!.synced_at).toBeNull();
  });
});

describe("assertPayloadSafe", () => {
  it("accepts a normal patch", () => {
    expect(assertPayloadSafe(JSON.stringify(patch(1))).patchId).toBe("p1");
  });
  it("rejects raw text fields, oversize and malformed payloads", () => {
    for (const key of ["user_text", "assistant_text", "userMessage"]) {
      expect(() => assertPayloadSafe(JSON.stringify({ ...patch(1), [key]: "x" }))).toThrow(
        PayloadGuardError,
      );
    }
    const big = { ...patch(1), sourceTurnIds: ["x".repeat(70_000)] };
    expect(() => assertPayloadSafe(JSON.stringify(big))).toThrow(/exceeds/);
    expect(() => assertPayloadSafe("{}")).toThrow(PayloadGuardError);
  });
});
