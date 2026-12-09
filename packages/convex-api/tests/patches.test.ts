// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("../convex/**/*.ts");
const TOKEN = "secret-token";
const CTID = "t3code:abc";

const threadMeta = {
  canonicalThreadId: CTID,
  source: "t3code" as const,
  repoKey: "github.com/niway-dev/notekeeper",
  branch: "main",
  title: "A thread",
  lastTurnAt: 1000,
  hostname: "box",
  platform: "linux",
  daemonVersion: "0.1.0",
};

const addItem = (id: string, text = "text") => ({
  op: "add" as const,
  item: {
    id,
    kind: "decision" as const,
    status: "proposed" as const,
    text,
    sourceRef: { messageId: "m1", quote: "q" },
  },
});

const sync = (overrides: Record<string, unknown> = {}) => ({
  token: TOKEN,
  patchId: "p1",
  machineId: "m1",
  threadMeta,
  brief: null,
  ops: [addItem("d1")],
  knownStateVersion: 0,
  ...overrides,
});

const httpSync = (body: unknown, token: string | null = TOKEN) => ({
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
  },
  body: JSON.stringify(body),
});

function setup() {
  return convexTest(schema, modules);
}

beforeEach(() => {
  process.env.NOTEKEEPER_TOKEN = TOKEN;
});

describe("token rejection", () => {
  it("rejects queries and mutations with a missing, wrong or unconfigured token", async () => {
    const t = setup();
    await expect(t.query(api.threads.list, { token: "nope" })).rejects.toThrow(/unauthorized/);
    await expect(t.mutation(api.patches.applyFromDaemon, sync({ token: "nope" }))).rejects.toThrow(
      /unauthorized/,
    );
    await expect(
      t.mutation(api.threads.requestRefresh, { token: "", canonicalThreadId: CTID }),
    ).rejects.toThrow(/unauthorized/);
    await expect(
      t.mutation(api.memory.humanEdit, {
        token: "nope",
        canonicalThreadId: CTID,
        action: { type: "setBrief", brief: "x" },
      }),
    ).rejects.toThrow(/unauthorized/);
    delete process.env.NOTEKEEPER_TOKEN;
    await expect(t.query(api.threads.list, { token: "" })).rejects.toThrow(/unauthorized/);
  });

  it("rejects HTTP routes without a valid Bearer token", async () => {
    const t = setup();
    for (const token of [null, "nope"]) {
      const res = await t.fetch("/api/sync", httpSync({}, token));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
    const pending = await t.fetch("/api/pending-refreshes?machineId=m1");
    expect(pending.status).toBe(401);
  });
});

describe("applyFromDaemon", () => {
  it("applies a patch, then treats a repeated patchId as a duplicate no-op", async () => {
    const t = setup();
    const first = await t.mutation(api.patches.applyFromDaemon, sync());
    expect(first).toMatchObject({ status: "applied", stateVersion: 1, humanEditedItems: [] });

    const again = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ ops: [addItem("d2")], brief: "different" }),
    );
    expect(again).toMatchObject({ status: "duplicate", stateVersion: 1 });

    const view = await t.query(api.threads.getWithMemory, {
      token: TOKEN,
      canonicalThreadId: CTID,
    });
    expect(view?.items.map((i) => i.id)).toEqual(["d1"]);
    expect(view?.thread.brief).toBe("");
    const patches = await t.run((ctx) => ctx.db.query("memoryPatches").collect());
    expect(patches).toHaveLength(1);
  });

  it("sets the brief and records the device", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync({ brief: "where we left off", ops: [] }));
    const view = await t.query(api.threads.getWithMemory, {
      token: TOKEN,
      canonicalThreadId: CTID,
    });
    expect(view?.thread.brief).toBe("where we left off");
    const devices = await t.run((ctx) => ctx.db.query("devices").collect());
    expect(devices).toMatchObject([{ machineId: "m1", hostname: "box" }]);
  });

  it("never overwrites or deletes an editedByHuman item and reports it back", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "edit", itemId: "d1", text: "human text" },
    });

    const result = await t.mutation(
      api.patches.applyFromDaemon,
      sync({
        patchId: "p2",
        ops: [
          { op: "update", itemId: "d1", text: "machine text" },
          { op: "resolve", itemId: "d1" },
          { op: "remove", itemId: "d1" },
        ],
        knownStateVersion: 1,
      }),
    );
    expect(result.status).toBe("applied");
    expect(result.humanEditedItems).toMatchObject([
      { id: "d1", text: "human text", editedByHuman: true },
    ]);

    const view = await t.query(api.threads.getWithMemory, {
      token: TOKEN,
      canonicalThreadId: CTID,
    });
    expect(view?.items).toMatchObject([{ id: "d1", text: "human text", status: "proposed" }]);
    const audit = await t.run((ctx) =>
      ctx.db
        .query("memoryPatches")
        .withIndex("byPatchId", (q) => q.eq("patchId", "p2"))
        .unique(),
    );
    expect(audit).toMatchObject({ appliedCount: 0, skippedCount: 3 });

    // A daemon that already knows the human edit's version is not sent it again.
    const known = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p3", ops: [], knownStateVersion: result.stateVersion }),
    );
    expect(known.humanEditedItems).toEqual([]);
  });

  it("keeps a human-edited brief against extractor briefs", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync({ ops: [] }));
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "setBrief", brief: "mine" },
    });
    await t.mutation(api.patches.applyFromDaemon, sync({ patchId: "p2", brief: "machine" }));
    const view = await t.query(api.threads.getWithMemory, {
      token: TOKEN,
      canonicalThreadId: CTID,
    });
    expect(view?.thread.brief).toBe("mine");
  });
});

describe("humanEdit", () => {
  it("marks the item editedByHuman and bumps stateVersion", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    const outcome = await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "confirmDecision", itemId: "d1" },
    });
    expect(outcome).toMatchObject({ stateVersion: 2, appliedCount: 1 });

    const view = await t.query(api.threads.getWithMemory, {
      token: TOKEN,
      canonicalThreadId: CTID,
    });
    expect(view?.thread.stateVersion).toBe(2);
    expect(view?.items).toMatchObject([{ id: "d1", status: "confirmed", editedByHuman: true }]);
    const audit = await t.run((ctx) => ctx.db.query("memoryPatches").collect());
    expect(audit.filter((p) => p.actor === "human")).toHaveLength(1);
  });

  it("adds manual notes and removes items", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "addNote", kind: "next_step", text: "ship it", itemId: "n1" },
    });
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "remove", itemId: "d1" },
    });
    const view = await t.query(api.threads.getWithMemory, {
      token: TOKEN,
      canonicalThreadId: CTID,
    });
    expect(view?.items).toMatchObject([
      { id: "n1", kind: "next_step", status: "pending", editedByHuman: true },
    ]);
  });
});

describe("refresh requests and HTTP routes", () => {
  it("surfaces a requested refresh to the owning machine until a patch answers it", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    expect(await t.query(api.threads.pendingRefreshes, { token: TOKEN, machineId: "m1" })).toEqual(
      [],
    );

    await t.mutation(api.threads.requestRefresh, { token: TOKEN, canonicalThreadId: CTID });
    const res = await t.fetch("/api/pending-refreshes?machineId=m1", {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ canonicalThreadIds: [CTID] });
    expect(
      await t.query(api.threads.pendingRefreshes, { token: TOKEN, machineId: "other" }),
    ).toEqual([]);

    await t.mutation(api.patches.applyFromDaemon, sync({ patchId: "p2", ops: [] }));
    expect(await t.query(api.threads.pendingRefreshes, { token: TOKEN, machineId: "m1" })).toEqual(
      [],
    );
  });

  it("POST /api/sync applies, dedupes and validates", async () => {
    const t = setup();
    const { token: _token, ...body } = sync();
    const res = await t.fetch("/api/sync", httpSync(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "applied",
      stateVersion: 1,
      humanEditedItems: [],
    });

    const dup = await t.fetch("/api/sync", httpSync(body));
    expect(await dup.json()).toMatchObject({ status: "duplicate", stateVersion: 1 });

    const bad = await t.fetch("/api/sync", httpSync({ patchId: "x" }));
    expect(bad.status).toBe(400);
  });
});

describe("POST /api/ack-refresh", () => {
  const ack = (body: unknown, token: string | null = TOKEN) => httpSync(body, token) as RequestInit;

  const pending = (t: ReturnType<typeof setup>) =>
    t.query(api.threads.pendingRefreshes, { token: TOKEN, machineId: "m1" });

  it("clears a pending refresh for the owning machine without a patch", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.threads.requestRefresh, { token: TOKEN, canonicalThreadId: CTID });
    expect(await pending(t)).toEqual([CTID]);

    const res = await t.fetch(
      "/api/ack-refresh",
      ack({ canonicalThreadId: CTID, machineId: "m1" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cleared: true });
    expect(await pending(t)).toEqual([]);

    const again = await t.fetch(
      "/api/ack-refresh",
      ack({ canonicalThreadId: CTID, machineId: "m1" }),
    );
    expect(await again.json()).toEqual({ cleared: false });
  });

  it("does not clear another machine's refresh or an unknown thread", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.threads.requestRefresh, { token: TOKEN, canonicalThreadId: CTID });

    const wrongMachine = await t.fetch(
      "/api/ack-refresh",
      ack({ canonicalThreadId: CTID, machineId: "other" }),
    );
    expect(wrongMachine.status).toBe(200);
    expect(await wrongMachine.json()).toEqual({ cleared: false });
    expect(await pending(t)).toEqual([CTID]);

    const unknown = await t.fetch(
      "/api/ack-refresh",
      ack({ canonicalThreadId: "nope", machineId: "m1" }),
    );
    expect(await unknown.json()).toEqual({ cleared: false });
  });

  it("rejects a bad token, invalid JSON and an invalid body", async () => {
    const t = setup();
    for (const token of [null, "nope"]) {
      const res = await t.fetch(
        "/api/ack-refresh",
        ack({ canonicalThreadId: CTID, machineId: "m1" }, token),
      );
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }

    const badJson = await t.fetch("/api/ack-refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: "{not json",
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: "invalid_json" });

    const badBody = await t.fetch("/api/ack-refresh", ack({ canonicalThreadId: CTID }));
    expect(badBody.status).toBe(400);
    expect(await badBody.json()).toEqual({ error: "invalid_request" });
  });
});

describe("human removal and brief reconciliation", () => {
  it("returns ids a human removed after knownStateVersion, on applied and duplicate syncs", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "remove", itemId: "d1" },
    });

    const next = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], knownStateVersion: 1 }),
    );
    expect(next.humanRemovedItemIds).toEqual(["d1"]);
    expect(next.humanBrief).toBeNull();

    const dup = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], knownStateVersion: 1 }),
    );
    expect(dup).toMatchObject({ status: "duplicate", humanRemovedItemIds: ["d1"] });

    const caughtUp = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p3", ops: [], knownStateVersion: 2 }),
    );
    expect(caughtUp.humanRemovedItemIds).toEqual([]);
  });

  it("does not report a removed id that exists again, and ignores extractor removals", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "remove", itemId: "d1" },
    });
    const readd = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [addItem("d1")], knownStateVersion: 1 }),
    );
    expect(readd.humanRemovedItemIds).toEqual([]);

    await t.mutation(api.patches.applyFromDaemon, sync({ patchId: "p3", ops: [addItem("d2")] }));
    const removal = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p4", ops: [{ op: "remove", itemId: "d2" }], knownStateVersion: 0 }),
    );
    expect(removal.humanRemovedItemIds).toEqual([]);
  });

  it("skips legacy human patch rows that have no stateVersion", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.run(async (ctx) => {
      await ctx.db.insert("memoryPatches", {
        patchId: "legacy",
        canonicalThreadId: CTID,
        machineId: "m1",
        actor: "human",
        opsJson: JSON.stringify([{ op: "remove", itemId: "gone" }]),
        appliedCount: 1,
        skippedCount: 0,
        createdAt: Date.now(),
      });
    });
    const res = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], knownStateVersion: 0 }),
    );
    expect(res.humanRemovedItemIds).toEqual([]);
  });

  it("stops scanning the patch log at the first row the caller already knows about", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    const removal = (patchId: string, itemId: string, stateVersion: number, createdAt: number) => ({
      patchId,
      canonicalThreadId: CTID,
      machineId: "m1",
      actor: "human" as const,
      opsJson: JSON.stringify([{ op: "remove", itemId }]),
      appliedCount: 1,
      skippedCount: 0,
      stateVersion,
      createdAt,
    });
    await t.run(async (ctx) => {
      // Put the thread at v7 (the patch the test syncs next is stamped 7) and push the first
      // sync's row to the very start of the log.
      const thread = await ctx.db
        .query("threads")
        .withIndex("byCanonicalThreadId", (q) => q.eq("canonicalThreadId", CTID))
        .unique();
      await ctx.db.patch(thread!._id, { stateVersion: 7 });
      const first = await ctx.db
        .query("memoryPatches")
        .withIndex("byPatchId", (q) => q.eq("patchId", "p1"))
        .unique();
      await ctx.db.patch(first!._id, { createdAt: 0 });
      // Oldest first. "unreachable" sits below the boundary row with a version above what the
      // caller knows, which cannot happen in a real log; it is only reachable by a full scan.
      await ctx.db.insert("memoryPatches", removal("h-old", "unreachable", 50, 1));
      for (let i = 0; i < 40; i += 1) {
        await ctx.db.insert("memoryPatches", {
          ...removal(`x-${i}`, `noise-${i}`, 5, 10 + i),
          actor: "extractor",
        });
      }
      await ctx.db.insert("memoryPatches", removal("h-new", "fresh", 7, 1_000));
    });

    const res = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], knownStateVersion: 5 }),
    );
    expect(res.humanRemovedItemIds).toEqual(["fresh"]);
  });

  it("stops at a legacy row but still reports newer human removals", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.run(async (ctx) => {
      const base = {
        canonicalThreadId: CTID,
        machineId: "m1",
        actor: "human" as const,
        appliedCount: 1,
        skippedCount: 0,
      };
      await ctx.db.insert("memoryPatches", {
        ...base,
        patchId: "legacy",
        opsJson: JSON.stringify([{ op: "remove", itemId: "legacy-gone" }]),
        createdAt: 1,
      });
      await ctx.db.insert("memoryPatches", {
        ...base,
        patchId: "stamped",
        opsJson: JSON.stringify([{ op: "remove", itemId: "stamped-gone" }]),
        stateVersion: 3,
        createdAt: 2,
      });
    });
    const res = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], knownStateVersion: 0 }),
    );
    expect(res.humanRemovedItemIds).toEqual(["stamped-gone"]);
  });

  it("stops reporting a human brief once a later edit moves the thread past knownStateVersion", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "setBrief", brief: "Edited" },
    }); // v2
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "remove", itemId: "d1" },
    }); // v3
    await t.mutation(api.patches.applyFromDaemon, sync({ patchId: "p2", ops: [addItem("d9")] })); // v4

    const known2 = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p3", ops: [], knownStateVersion: 2 }),
    );
    expect(known2.humanBrief).toBeNull();

    const known1 = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p4", ops: [], knownStateVersion: 1 }),
    );
    expect(known1.humanBrief).toEqual({ brief: "Edited", editedByHuman: true });
  });

  it("returns a human-edited brief newer than knownStateVersion", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "setBrief", brief: "Edited" },
    });

    const res = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], knownStateVersion: 1 }),
    );
    expect(res.humanBrief).toEqual({ brief: "Edited", editedByHuman: true });

    const dup = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], knownStateVersion: 1 }),
    );
    expect(dup.humanBrief).toEqual({ brief: "Edited", editedByHuman: true });

    const caughtUp = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p3", ops: [], knownStateVersion: 2 }),
    );
    expect(caughtUp.humanBrief).toBeNull();
  });

  it("falls back to the thread stateVersion for a legacy human-edited brief", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.run(async (ctx) => {
      const thread = await ctx.db
        .query("threads")
        .withIndex("byCanonicalThreadId", (q) => q.eq("canonicalThreadId", CTID))
        .unique();
      await ctx.db.patch(thread!._id, { brief: "Legacy", briefEditedByHuman: true });
    });
    const res = await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], knownStateVersion: 0 }),
    );
    expect(res.humanBrief).toEqual({ brief: "Legacy", editedByHuman: true });
  });
});

describe("threadMeta.archived", () => {
  const archivedOf = (t: ReturnType<typeof setup>) =>
    t.query(api.threads.getWithMemory, { token: TOKEN, canonicalThreadId: CTID });

  it("sets archived when provided and leaves it alone when omitted", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    expect((await archivedOf(t))?.thread.archived).toBe(false);

    await t.mutation(
      api.patches.applyFromDaemon,
      sync({ patchId: "p2", ops: [], threadMeta: { ...threadMeta, archived: true } }),
    );
    expect((await archivedOf(t))?.thread.archived).toBe(true);

    await t.mutation(api.patches.applyFromDaemon, sync({ patchId: "p3", ops: [] }));
    expect((await archivedOf(t))?.thread.archived).toBe(true);
  });

  it("accepts archived over POST /api/sync", async () => {
    const t = setup();
    const { token: _token, ...body } = sync({ threadMeta: { ...threadMeta, archived: true } });
    const res = await t.fetch("/api/sync", httpSync(body));
    expect(res.status).toBe(200);
    expect((await archivedOf(t))?.thread.archived).toBe(true);
  });
});
