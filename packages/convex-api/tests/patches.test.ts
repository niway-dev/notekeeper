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
