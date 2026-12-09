// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("../convex/**/*.ts");
const TOKEN = "secret-token";
const CTID = "t3code:read-model";

const threadMeta = {
  canonicalThreadId: CTID,
  source: "t3code" as const,
  repoKey: "github.com/niway-dev/notekeeper",
  branch: "main",
  title: "Database choice",
  lastTurnAt: 1000,
  hostname: "box",
  platform: "linux",
  daemonVersion: "0.1.0",
};

const addDecision = (id: string, text: string) => ({
  op: "add" as const,
  item: {
    id,
    kind: "decision" as const,
    status: "proposed" as const,
    text,
    sourceRef: { messageId: "m1", quote: "q" },
  },
});

const addQuestion = (id: string, text: string) => ({
  op: "add" as const,
  item: {
    id,
    kind: "open_question" as const,
    status: "open" as const,
    text,
    sourceRef: { messageId: "m1", quote: "q" },
  },
});

function sync(overrides: Record<string, unknown> = {}) {
  return {
    token: TOKEN,
    patchId: "p1",
    machineId: "m1",
    threadMeta,
    brief: null,
    ops: [
      addDecision("d1", "Use PostgreSQL"),
      addDecision("d2", "Ship on Fridays"),
      addQuestion("q1", "Which region?"),
      addQuestion("q2", "Who owns backups?"),
    ],
    knownStateVersion: 0,
    ...overrides,
  };
}

function setup() {
  return convexTest(schema, modules);
}

async function onlyThread(t: ReturnType<typeof setup>, args: Record<string, unknown> = {}) {
  const rows = await t.query(api.threads.list, { token: TOKEN, ...args });
  return rows[0];
}

beforeEach(() => {
  process.env.NOTEKEEPER_TOKEN = TOKEN;
});

describe("threads.list counts", () => {
  it("counts open questions and confirmed decisions after a daemon sync and each human edit", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());

    // Proposed decisions do not count; both questions are open.
    expect(await onlyThread(t)).toMatchObject({
      openQuestionsCount: 2,
      confirmedDecisionsCount: 0,
    });

    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "confirmDecision", itemId: "d1" },
    });
    expect(await onlyThread(t)).toMatchObject({
      openQuestionsCount: 2,
      confirmedDecisionsCount: 1,
    });

    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "resolve", itemId: "q1" },
    });
    expect(await onlyThread(t)).toMatchObject({
      openQuestionsCount: 1,
      confirmedDecisionsCount: 1,
    });

    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "remove", itemId: "d1" },
    });
    expect(await onlyThread(t)).toMatchObject({
      openQuestionsCount: 1,
      confirmedDecisionsCount: 0,
    });
  });

  it("reports zero counts for a thread row written before the counts existed", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("threads", {
        canonicalThreadId: "t3code:legacy",
        source: "t3code",
        repoKey: "github.com/niway-dev/notekeeper",
        machineId: "m1",
        title: "Legacy thread",
        brief: "",
        stateVersion: 0,
        archived: false,
        lastTurnAt: 1,
        updatedAt: 1,
      });
    });
    const thread = await onlyThread(t);
    expect(thread).toMatchObject({ openQuestionsCount: 0, confirmedDecisionsCount: 0 });
    // A search over a row without itemsSearchText must not throw.
    expect(await t.query(api.threads.list, { token: TOKEN, search: "nothing" })).toEqual([]);
  });
});

describe("threads.list search", () => {
  it("matches text that only appears inside an item, case-insensitively", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "confirmDecision", itemId: "d1" },
    });

    const hits = await t.query(api.threads.list, { token: TOKEN, search: "postgresql" });
    expect(hits.map((thread) => thread.canonicalThreadId)).toEqual([CTID]);
    const questionHits = await t.query(api.threads.list, { token: TOKEN, search: "BACKUPS" });
    expect(questionHits).toHaveLength(1);
    expect(await t.query(api.threads.list, { token: TOKEN, search: "mongodb" })).toEqual([]);
    // Title matching keeps working.
    expect(await t.query(api.threads.list, { token: TOKEN, search: "database" })).toHaveLength(1);
  });

  it("stops matching text of an item a human removed", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await t.mutation(api.memory.humanEdit, {
      token: TOKEN,
      canonicalThreadId: CTID,
      action: { type: "remove", itemId: "d1" },
    });
    expect(await t.query(api.threads.list, { token: TOKEN, search: "postgresql" })).toEqual([]);
    expect(await t.query(api.threads.list, { token: TOKEN, search: "fridays" })).toHaveLength(1);
  });
});

describe("threads.setArchived", () => {
  it("moves a thread between the active and archived views", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());

    const archivedResult = await t.mutation(api.threads.setArchived, {
      token: TOKEN,
      canonicalThreadId: CTID,
      archived: true,
    });
    expect(archivedResult).toEqual({ archived: true });
    expect(await t.query(api.threads.list, { token: TOKEN })).toEqual([]);
    expect(await t.query(api.threads.list, { token: TOKEN, archived: true })).toHaveLength(1);

    await t.mutation(api.threads.setArchived, {
      token: TOKEN,
      canonicalThreadId: CTID,
      archived: false,
    });
    expect(await t.query(api.threads.list, { token: TOKEN })).toHaveLength(1);
    expect(await t.query(api.threads.list, { token: TOKEN, archived: true })).toEqual([]);
  });

  it("rejects an invalid token and a missing thread", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    await expect(
      t.mutation(api.threads.setArchived, {
        token: "nope",
        canonicalThreadId: CTID,
        archived: true,
      }),
    ).rejects.toThrow(/unauthorized/);
    await expect(
      t.mutation(api.threads.setArchived, {
        token: TOKEN,
        canonicalThreadId: "t3code:missing",
        archived: true,
      }),
    ).rejects.toThrow(/thread_not_found/);
  });
});

describe("devices.list", () => {
  it("returns devices ordered by lastSeenAt, newest first", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      const base = { platform: "linux", daemonVersion: "0.1.0" };
      await ctx.db.insert("devices", { machineId: "old", hostname: "a", lastSeenAt: 100, ...base });
      await ctx.db.insert("devices", { machineId: "new", hostname: "b", lastSeenAt: 300, ...base });
      await ctx.db.insert("devices", { machineId: "mid", hostname: "c", lastSeenAt: 200, ...base });
    });
    const devices = await t.query(api.devices.list, { token: TOKEN });
    expect(devices.map((device) => device.machineId)).toEqual(["new", "mid", "old"]);
  });

  it("lists the machine that synced a patch and rejects an invalid token", async () => {
    const t = setup();
    await t.mutation(api.patches.applyFromDaemon, sync());
    const devices = await t.query(api.devices.list, { token: TOKEN });
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ machineId: "m1", hostname: "box" });
    await expect(t.query(api.devices.list, { token: "nope" })).rejects.toThrow(/unauthorized/);
  });
});
