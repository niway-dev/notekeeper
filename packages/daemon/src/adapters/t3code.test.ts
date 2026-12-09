import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDb, type NotekeeperDb } from "../db/client";
import { T3Fixture } from "../__fixtures__/t3-statev2.fixture";
import { createT3CodeAdapter, type T3CodeAdapterOptions } from "./t3code";
import type { AdapterContext, SourceAdapter } from "./types";

let dir: string;
let fx: T3Fixture;
let db: NotekeeperDb;
let logs: Array<{ level: string; message: string }>;

const resolveRepoKey = (root: string) => `test:${root.split("/").pop()}`;
// Fixture runs are dated 2026-02-01; lookback is disabled unless a test opts in.
const makeAdapter = (extra: Partial<T3CodeAdapterOptions> = {}): SourceAdapter =>
  createT3CodeAdapter({
    userdataDir: dir,
    resolveRepoKey,
    pollMs: 50,
    initialLookbackMs: 0,
    ...extra,
  });

const makeCtx = (): AdapterContext => ({
  db,
  machineId: "m1",
  ownedProviderSessionIds: new Set(),
  log: (level, message) => logs.push({ level, message }),
});

/** Persists what the manager would, so restarts see a realistic buffer. */
function buffer(result: Awaited<ReturnType<SourceAdapter["ingest"]>>): void {
  for (const t of result.threads) {
    db.threads.upsert({
      canonical_thread_id: t.canonicalThreadId,
      source: t.source,
      native_id: t.nativeId,
      repo_key: t.repoKey,
      workspace_path: t.workspacePath,
      branch: t.branch,
      title: t.title,
      machine_id: "m1",
      archived: t.archived ? 1 : 0,
      last_turn_at: t.lastTurnAt,
    });
  }
  for (const t of result.turns) {
    db.turns.insertIfAbsent({
      turn_id: t.turnId,
      canonical_thread_id: t.canonicalThreadId,
      user_message_id: t.userMessage.id,
      user_text: t.userMessage.text,
      assistant_message_id: t.assistantMessage.id,
      assistant_text: t.assistantMessage.text,
      assistant_model: t.assistantMessage.model ?? null,
      turn_created_at: t.userMessage.createdAt,
    });
  }
  for (const c of result.cursors) db.cursors.upsert(c);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "t3code-test-"));
  logs = [];
  db = openDb(":memory:");
  db.migrate();
  fx = new T3Fixture(dir);
  fx.addProject("p1", "/work/notekeeper");
  fx.addThread({ id: "th1", projectId: "p1", title: "Main thread", branch: "feat/x" });
});

afterEach(() => {
  fx.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("t3code adapter", () => {
  it("reads a WAL-mode database read-only and pairs user with the final assistant text", async () => {
    expect(existsSync(join(dir, "statev2.sqlite-wal"))).toBe(true);
    fx.addExchange({
      threadId: "th1",
      runId: "run1",
      ordinal: 1,
      model: "claude-opus-5-5",
      at: "2026-02-01T10:00:00.000Z",
      user: "How do we model turns?",
      intermediate: "Let me look at the code.",
      final: "Use one row per run.",
    });
    const result = await makeAdapter().ingest(makeCtx());
    expect(result.turns).toHaveLength(1);
    const turn = result.turns[0]!;
    expect(turn.turnId).toBe("t3code:run1");
    expect(turn.canonicalThreadId).toBe("t3code:th1");
    expect(turn.userMessage.text).toBe("How do we model turns?");
    expect(turn.assistantMessage.text).toBe("Use one row per run.");
    expect(turn.assistantMessage.model).toBe("claude-opus-5-5");
    expect(turn.repoKey).toBe("test:notekeeper");
    expect(turn.branch).toBe("feat/x");
    expect(turn.threadTitle).toBe("Main thread");
    expect(result.threads).toHaveLength(1);
    expect(result.threads[0]).toMatchObject({
      canonicalThreadId: "t3code:th1",
      nativeId: "th1",
      workspacePath: "/work/notekeeper",
    });
  });

  it("keeps multi-model runs of one thread_id under one canonicalThreadId", async () => {
    fx.addExchange({
      threadId: "th1",
      runId: "run1",
      ordinal: 1,
      model: "claude-opus-5-5",
      at: "2026-02-01T10:00:00.000Z",
      user: "first",
      final: "a1",
    });
    fx.addExchange({
      threadId: "th1",
      runId: "run2",
      ordinal: 2,
      model: "gpt-6.2-sol",
      at: "2026-02-01T11:00:00.000Z",
      user: "second",
      final: "a2",
    });
    const result = await makeAdapter().ingest(makeCtx());
    expect(result.turns).toHaveLength(2);
    expect(new Set(result.turns.map((t) => t.canonicalThreadId))).toEqual(new Set(["t3code:th1"]));
    expect(result.turns.map((t) => t.assistantMessage.model)).toEqual([
      "claude-opus-5-5",
      "gpt-6.2-sol",
    ]);
    expect(result.threads).toHaveLength(1);
  });

  it("skips streaming=1 messages until they finish", async () => {
    fx.addRun({ id: "run1", threadId: "th1", ordinal: 1, model: "claude-opus-5-5" });
    fx.addMessage("th1", "run1", {
      id: "u1",
      role: "user",
      text: "question",
      at: "2026-02-01T10:00:00.000Z",
    });
    fx.addMessage("th1", "run1", {
      id: "a1",
      role: "assistant",
      text: "partial",
      streaming: true,
      at: "2026-02-01T10:00:01.000Z",
    });
    const adapter = makeAdapter();
    const first = await adapter.ingest(makeCtx());
    expect(first.turns).toHaveLength(0);

    fx.finishMessage("a1", "complete answer", "2026-02-01T10:00:05.000Z");
    const second = await adapter.ingest(makeCtx());
    expect(second.turns).toHaveLength(1);
    expect(second.turns[0]!.assistantMessage.text).toBe("complete answer");
  });

  it("only emits completed runs and picks up a run that completes later", async () => {
    fx.addExchange({
      threadId: "th1",
      runId: "run1",
      ordinal: 1,
      model: "claude-opus-5-5",
      at: "2026-02-01T10:00:00.000Z",
      user: "q",
      final: "a",
    });
    fx.setRunStatus("run1", "running");
    const adapter = makeAdapter();
    expect((await adapter.ingest(makeCtx())).turns).toHaveLength(0);
    fx.setRunStatus("run1", "completed", "2026-02-01T10:00:09.000Z");
    expect((await adapter.ingest(makeCtx())).turns).toHaveLength(1);
  });

  it("excludes subagent child threads and deleted threads", async () => {
    fx.addThread({ id: "child", projectId: "p1", title: "Subagent" });
    fx.addSubagent("th1", "child");
    fx.addThread({ id: "gone", projectId: "p1", deletedAt: "2026-02-02T00:00:00.000Z" });
    fx.addExchange({
      threadId: "th1",
      runId: "run1",
      ordinal: 1,
      model: "claude-opus-5-5",
      at: "2026-02-01T10:00:00.000Z",
      user: "q",
      final: "a",
    });
    fx.addExchange({
      threadId: "child",
      runId: "runChild",
      ordinal: 1,
      model: "claude-haiku-5-5",
      at: "2026-02-01T10:01:00.000Z",
      user: "sub q",
      final: "sub a",
    });
    fx.addExchange({
      threadId: "gone",
      runId: "runGone",
      ordinal: 1,
      model: "claude-opus-5-5",
      at: "2026-02-01T10:02:00.000Z",
      user: "deleted q",
      final: "deleted a",
    });
    const result = await makeAdapter().ingest(makeCtx());
    expect(result.turns.map((t) => t.turnId)).toEqual(["t3code:run1"]);
  });

  it("resumes from cursors after a restart without duplicating turns", async () => {
    fx.addExchange({
      threadId: "th1",
      runId: "run1",
      ordinal: 1,
      model: "claude-opus-5-5",
      at: "2026-02-01T10:00:00.000Z",
      user: "q1",
      final: "a1",
    });
    const first = await makeAdapter().ingest(makeCtx());
    buffer(first);
    expect(first.turns).toHaveLength(1);

    const cursor = db.cursors.get("t3code", "statev2");
    expect(cursor?.last_timestamp).toBe("2026-02-01T10:00:02.000Z");
    expect(cursor?.last_id).toBe("run1");

    // "Restart": a brand-new adapter instance over the same notekeeper db.
    const restarted = makeAdapter();
    expect((await restarted.ingest(makeCtx())).turns).toHaveLength(0);

    fx.addExchange({
      threadId: "th1",
      runId: "run2",
      ordinal: 2,
      model: "claude-opus-5-5",
      at: "2026-02-01T12:00:00.000Z",
      user: "q2",
      final: "a2",
    });
    const next = await restarted.ingest(makeCtx());
    expect(next.turns.map((t) => t.turnId)).toEqual(["t3code:run2"]);
    buffer(next);
    expect(db.turns.listUnextracted("t3code:th1")).toHaveLength(2);
  });

  it("does not re-emit a turn already buffered when the cursor is lost", async () => {
    fx.addExchange({
      threadId: "th1",
      runId: "run1",
      ordinal: 1,
      model: "claude-opus-5-5",
      at: "2026-02-01T10:00:00.000Z",
      user: "q1",
      final: "a1",
    });
    buffer(await makeAdapter().ingest(makeCtx()));
    db.raw.run("DELETE FROM cursors");
    expect((await makeAdapter().ingest(makeCtx())).turns).toHaveLength(0);
  });

  it("strips tool payloads and falls back to search_text", async () => {
    fx.addRun({ id: "run1", threadId: "th1", ordinal: 1, model: "claude-opus-5-5" });
    fx.addMessage("th1", "run1", {
      id: "u1",
      role: "user",
      text: "",
      payload: { id: "u1", text: "" },
      searchText: "user from search_text",
      at: "2026-02-01T10:00:00.000Z",
    });
    fx.addMessage("th1", "run1", {
      id: "a1",
      role: "assistant",
      text: "",
      payload: {
        id: "a1",
        content: [
          { type: "tool_use", name: "Bash", input: { command: "ls" } },
          { type: "text", text: "Final prose." },
          { type: "tool_result", content: "SECRET TOOL OUTPUT" },
        ],
      },
      at: "2026-02-01T10:00:01.000Z",
    });
    const result = await makeAdapter().ingest(makeCtx());
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]!.userMessage.text).toBe("user from search_text");
    expect(result.turns[0]!.assistantMessage.text).toBe("Final prose.");
    expect(result.turns[0]!.assistantMessage.text).not.toContain("SECRET");
  });

  it("ownedSessionIds returns provider session ids and native session ids", async () => {
    fx.addProviderSession("provider-session:abc", "th1");
    fx.addProviderThread("pt1", "th1", "claude-native-uuid-1");
    const ids = await makeAdapter().ownedSessionIds!(makeCtx());
    expect(ids.has("provider-session:abc")).toBe(true);
    expect(ids.has("claude-native-uuid-1")).toBe(true);
    expect(ids.size).toBe(2);
  });

  it("is disabled with a warning when the database file is missing", async () => {
    const empty = mkdtempSync(join(tmpdir(), "t3code-empty-"));
    try {
      const adapter = createT3CodeAdapter({ userdataDir: empty, resolveRepoKey });
      const ctx = makeCtx();
      expect(await adapter.ingest(ctx)).toEqual({ turns: [], threads: [], cursors: [] });
      expect((await adapter.ownedSessionIds!(ctx)).size).toBe(0);
      const warns = logs.filter((l) => l.level === "warn");
      expect(warns).toHaveLength(1);
      expect(warns[0]!.message).toContain("t3code adapter disabled");
      expect(warns[0]!.message).toContain("not found");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("is disabled with a warning on schema drift", async () => {
    fx.dropTable("orchestration_v2_projection_subagents");
    const result = await makeAdapter().ingest(makeCtx());
    expect(result.turns).toHaveLength(0);
    const warn = logs.find((l) => l.level === "warn");
    expect(warn?.message).toContain("schema drift");
    expect(warn?.message).toContain("orchestration_v2_projection_subagents");
  });

  it("warns and disables on a corrupt file instead of throwing", async () => {
    const bad = mkdtempSync(join(tmpdir(), "t3code-bad-"));
    try {
      writeFileSync(join(bad, "statev2.sqlite"), "this is not a sqlite database at all");
      const adapter = createT3CodeAdapter({ userdataDir: bad, resolveRepoKey });
      expect((await adapter.ingest(makeCtx())).turns).toHaveLength(0);
      expect(logs.some((l) => l.level === "warn")).toBe(true);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });

  it("watch fires on statev2.sqlite changes and via the poll fallback, and stops", async () => {
    let calls = 0;
    const stop = makeAdapter().watch(() => calls++);
    await Bun.sleep(200); // poll fallback (50ms) fires without any file change
    expect(calls).toBeGreaterThan(0);

    const before = calls;
    writeFileSync(join(dir, "unrelated.txt"), "x");
    stop();
    await Bun.sleep(150);
    expect(calls).toBe(before);
  });

  describe("atomic cursors, initial lookback and archived state", () => {
    const DAY = 86_400_000;
    const now = () => Date.parse("2026-02-10T00:00:00.000Z");

    it("returns its cursor in the result and never writes the cursors table itself", async () => {
      fx.addExchange({
        threadId: "th1",
        runId: "run1",
        ordinal: 1,
        model: "m",
        at: "2026-02-01T10:00:00.000Z",
        user: "q",
        final: "a",
      });
      const result = await makeAdapter().ingest(makeCtx());
      expect(result.cursors).toHaveLength(1);
      expect(result.cursors[0]).toMatchObject({
        source: "t3code",
        last_timestamp: "2026-02-01T10:00:02.000Z",
        last_id: "run1",
      });
      expect(db.raw.query("SELECT COUNT(*) AS n FROM cursors").get()).toEqual({ n: 0 });
    });

    it("on an empty cursor skips runs older than the lookback window and ingests recent ones", async () => {
      fx.addExchange({
        threadId: "th1",
        runId: "old",
        ordinal: 1,
        model: "m",
        at: "2026-01-20T10:00:00.000Z",
        user: "old q",
        final: "old a",
      });
      fx.addExchange({
        threadId: "th1",
        runId: "recent",
        ordinal: 2,
        model: "m",
        at: "2026-02-08T10:00:00.000Z",
        user: "recent q",
        final: "recent a",
      });
      const result = await makeAdapter({ initialLookbackMs: 7 * DAY, now }).ingest(makeCtx());
      expect(result.turns.map((t) => t.turnId)).toEqual(["t3code:recent"]);
    });

    it("emits an anchor cursor at the window start when nothing is recent, so the window stops sliding", async () => {
      fx.addExchange({
        threadId: "th1",
        runId: "old",
        ordinal: 1,
        model: "m",
        at: "2026-01-20T10:00:00.000Z",
        user: "old q",
        final: "old a",
      });
      const adapter = makeAdapter({ initialLookbackMs: 7 * DAY, now });
      const result = await adapter.ingest(makeCtx());
      expect(result.turns).toHaveLength(0);
      expect(result.cursors).toHaveLength(1);
      expect(result.cursors[0]?.last_timestamp).toBe("2026-02-03T00:00:00.000Z");
      buffer(result);

      // A later pass resumes from the anchor even though `now` has moved on.
      const later = makeAdapter({ initialLookbackMs: 7 * DAY, now: () => now() + 30 * DAY });
      fx.addExchange({
        threadId: "th1",
        runId: "mid",
        ordinal: 2,
        model: "m",
        at: "2026-02-05T10:00:00.000Z",
        user: "mid q",
        final: "mid a",
      });
      const next = await later.ingest(makeCtx());
      expect(next.turns.map((t) => t.turnId)).toEqual(["t3code:mid"]);
    });

    it("ignores the lookback when a cursor already exists", async () => {
      fx.addExchange({
        threadId: "th1",
        runId: "old",
        ordinal: 1,
        model: "m",
        at: "2026-01-20T10:00:00.000Z",
        user: "old q",
        final: "old a",
      });
      db.cursors.upsert({
        source: "t3code",
        cursor_key: "statev2",
        file_path: "x",
        byte_offset: 0,
        last_timestamp: "2026-01-01T00:00:00.000Z",
        last_id: null,
        mtime_ms: 0,
      });
      const result = await makeAdapter({ initialLookbackMs: 7 * DAY, now }).ingest(makeCtx());
      expect(result.turns.map((t) => t.turnId)).toEqual(["t3code:old"]);
    });

    it("marks threads with archived_at as archived and others as not", async () => {
      fx.addThread({
        id: "th2",
        projectId: "p1",
        title: "Archived",
        archivedAt: "2026-02-02T00:00:00.000Z",
      });
      fx.addExchange({
        threadId: "th1",
        runId: "r1",
        ordinal: 1,
        model: "m",
        at: "2026-02-01T10:00:00.000Z",
        user: "q",
        final: "a",
      });
      fx.addExchange({
        threadId: "th2",
        runId: "r2",
        ordinal: 1,
        model: "m",
        at: "2026-02-01T11:00:00.000Z",
        user: "q",
        final: "a",
      });
      const result = await makeAdapter().ingest(makeCtx());
      const byId = new Map(result.threads.map((t) => [t.nativeId, t.archived]));
      expect(byId.get("th1")).toBe(false);
      expect(byId.get("th2")).toBe(true);
    });
  });
});
