import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveDbPath } from "../config";
import { backoffDelayMs, openDb, type NewTurn, type NotekeeperDb } from "./client";

let dir: string;
let db: NotekeeperDb;

const thread = (id = "t3code:abc") => ({
  canonical_thread_id: id,
  source: "t3code",
  native_id: "abc",
  repo_key: "github.com/acme/repo",
  workspace_path: null,
  branch: "main",
  title: "A thread",
  machine_id: "m1",
  archived: 0,
  last_turn_at: 100,
});

const turn = (id: string, at: number, threadId = "t3code:abc"): NewTurn => ({
  turn_id: id,
  canonical_thread_id: threadId,
  user_message_id: `u-${id}`,
  user_text: "hi",
  assistant_message_id: `a-${id}`,
  assistant_text: "hello",
  assistant_model: null,
  turn_created_at: at,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "notekeeper-db-"));
  db = openDb(join(dir, "nested", "test.sqlite"));
  db.migrate();
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("config", () => {
  it("resolves the db path from env", () => {
    expect(resolveDbPath({ NOTEKEEPER_DB_PATH: "/x/y.sqlite" })).toBe("/x/y.sqlite");
    expect(resolveDbPath({ XDG_STATE_HOME: "/state" })).toBe("/state/notekeeper/notekeeper.sqlite");
    expect(resolveDbPath({})).toEndWith("/.local/state/notekeeper/notekeeper.sqlite");
  });
});

describe("store", () => {
  it("migrates idempotently", () => {
    db.migrate();
    db.migrate();
    const tables = db.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    expect(tables.map((t) => t.name).sort()).toEqual([
      "cursors",
      "extractor_runs",
      "memory_cache",
      "sync_outbox",
      "threads",
      "turns_buffer",
    ]);
  });

  it("enables WAL and busy_timeout", () => {
    const mode = db.raw.query("PRAGMA journal_mode").get() as { journal_mode: string };
    const timeout = db.raw.query("PRAGMA busy_timeout").get() as { timeout: number };
    expect(mode.journal_mode).toBe("wal");
    expect(timeout.timeout).toBe(5000);
  });

  it("round-trips a cursor and upserts in place", () => {
    const base = {
      source: "claude-code",
      cursor_key: "/p/s.jsonl",
      file_path: "/p/s.jsonl",
      byte_offset: 10,
      last_timestamp: "2026-01-01T00:00:00Z",
      last_id: "m1",
      mtime_ms: 5,
    };
    expect(db.cursors.get("claude-code", "/p/s.jsonl")).toBeNull();
    db.cursors.upsert({ ...base, updated_at: 1 });
    expect(db.cursors.get("claude-code", "/p/s.jsonl")).toEqual({ ...base, updated_at: 1 });
    db.cursors.upsert({ ...base, byte_offset: 99, updated_at: 2 });
    expect(db.cursors.get("claude-code", "/p/s.jsonl")?.byte_offset).toBe(99);
  });

  it("upserts threads without moving last_turn_at backwards", () => {
    db.threads.upsert({ ...thread(), updated_at: 1 });
    db.threads.upsert({ ...thread(), title: "Renamed", last_turn_at: 50, updated_at: 2 });
    const row = db.threads.get("t3code:abc");
    expect(row?.title).toBe("Renamed");
    expect(row?.last_turn_at).toBe(100);
  });

  it("deduplicates turns on turn_id", () => {
    db.threads.upsert(thread());
    expect(db.turns.insertIfAbsent(turn("x", 1))).toBe(true);
    expect(db.turns.insertIfAbsent({ ...turn("x", 1), assistant_text: "changed" })).toBe(false);
    const rows = db.turns.listUnextracted("t3code:abc");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.assistant_text).toBe("hello");
  });

  it("lists unextracted turns in order and marks them extracted", () => {
    db.threads.upsert(thread());
    db.turns.insertIfAbsent(turn("b", 2));
    db.turns.insertIfAbsent(turn("a", 1));
    expect(db.turns.listUnextracted("t3code:abc").map((t) => t.turn_id)).toEqual(["a", "b"]);
    db.turns.markExtracted(["a"], 10);
    expect(db.turns.listUnextracted("t3code:abc").map((t) => t.turn_id)).toEqual(["b"]);
  });

  it("stores and replaces the memory cache", () => {
    db.threads.upsert(thread());
    const row = {
      canonical_thread_id: "t3code:abc",
      state_json: "{}",
      state_version: 1,
      updated_at: 1,
    };
    db.memory.put(row);
    db.memory.put({ ...row, state_json: '{"a":1}', state_version: 2 });
    expect(db.memory.get("t3code:abc")?.state_version).toBe(2);
    expect(db.memory.get("nope")).toBeNull();
  });

  it("migrates a legacy 4-column memory_cache and preserves sync columns on put", () => {
    const legacyDir = mkdtempSync(join(tmpdir(), "notekeeper-legacy-"));
    const legacyPath = join(legacyDir, "legacy.sqlite");
    try {
      // A database created before the sync columns existed.
      const first = openDb(legacyPath);
      first.migrate();
      first.raw.exec("DROP TABLE memory_cache");
      first.raw.exec(
        `CREATE TABLE memory_cache (
           canonical_thread_id TEXT PRIMARY KEY REFERENCES threads(canonical_thread_id),
           state_json TEXT NOT NULL,
           state_version INTEGER NOT NULL DEFAULT 0,
           updated_at INTEGER NOT NULL
         )`,
      );
      first.threads.upsert(thread());
      first.raw.exec(
        `INSERT INTO memory_cache (canonical_thread_id, state_json, state_version, updated_at)
         VALUES ('t3code:abc', '{}', 3, 1)`,
      );
      first.close();

      const upgraded = openDb(legacyPath);
      upgraded.migrate();
      upgraded.migrate(); // idempotent
      try {
        const migrated = upgraded.memory.get("t3code:abc")!;
        expect(migrated.state_version).toBe(3);
        expect(migrated.last_synced_version).toBe(0);
        expect(migrated.brief_edited_by_human).toBe(0);

        const base = { canonical_thread_id: "t3code:abc", state_json: "{}", state_version: 4 };
        upgraded.memory.put({ ...base, last_synced_version: 7, brief_edited_by_human: 1 });
        // A put that omits the sync columns must keep the stored values.
        upgraded.memory.put({ ...base, state_version: 5 });
        const kept = upgraded.memory.get("t3code:abc")!;
        expect(kept.state_version).toBe(5);
        expect(kept.last_synced_version).toBe(7);
        expect(kept.brief_edited_by_human).toBe(1);

        // New rows default both columns to 0.
        upgraded.threads.upsert(thread("t3code:new"));
        upgraded.memory.put({ ...base, canonical_thread_id: "t3code:new" });
        const fresh = upgraded.memory.get("t3code:new")!;
        expect(fresh.last_synced_version).toBe(0);
        expect(fresh.brief_edited_by_human).toBe(0);
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(legacyDir, { recursive: true, force: true });
    }
  });

  it("returns outbox rows only when due and applies exponential backoff", () => {
    expect(
      db.outbox.enqueue({
        patch_id: "p1",
        canonical_thread_id: "t",
        payload_json: "{}",
        created_at: 1,
      }),
    ).toBe(true);
    expect(
      db.outbox.enqueue({
        patch_id: "p1",
        canonical_thread_id: "t",
        payload_json: "{}",
        created_at: 1,
      }),
    ).toBe(false);
    expect(db.outbox.listDue(1)).toHaveLength(1);

    const backoff = { baseMs: 1000, maxMs: 3000 };
    db.outbox.markFailed("p1", "boom", 100, backoff);
    expect(db.outbox.get("p1")).toMatchObject({
      attempts: 1,
      next_retry_at: 1100,
      last_error: "boom",
    });
    expect(db.outbox.listDue(1099)).toHaveLength(0);
    expect(db.outbox.listDue(1100)).toHaveLength(1);

    db.outbox.markFailed("p1", "boom", 1100, backoff);
    expect(db.outbox.get("p1")?.next_retry_at).toBe(3100);
    db.outbox.markFailed("p1", "boom", 3100, backoff);
    expect(db.outbox.get("p1")?.next_retry_at).toBe(6100);

    db.outbox.markSynced("p1", 7000);
    expect(db.outbox.listDue(10_000)).toHaveLength(0);
  });

  it("computes capped backoff delays", () => {
    expect(backoffDelayMs(1, { baseMs: 10, maxMs: 100 })).toBe(10);
    expect(backoffDelayMs(3, { baseMs: 10, maxMs: 100 })).toBe(40);
    expect(backoffDelayMs(50, { baseMs: 10, maxMs: 100 })).toBe(100);
  });

  it("records and finishes extractor runs", () => {
    db.extractorRuns.insert({
      run_id: "r1",
      canonical_thread_id: "t",
      provider: "claude",
      model: "haiku",
      turns_count: 3,
      started_at: 1,
    });
    expect(db.extractorRuns.get("r1")?.status).toBe("running");
    db.extractorRuns.finish("r1", {
      status: "failed",
      duration_ms: 50,
      error_message: "x",
      finished_at: 51,
    });
    expect(db.extractorRuns.get("r1")).toMatchObject({
      status: "failed",
      duration_ms: 50,
      error_message: "x",
      finished_at: 51,
    });
  });
});
