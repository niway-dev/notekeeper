import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { initialLookbackMs, refreshResult } from "./cli";
import { CliUsageError, parseCli } from "./cli/args";
import {
  buildConnectionString,
  deriveSiteUrl,
  generateToken,
  maskToken,
  readConfigFile,
  resolveConfigPath,
  writeConfigFile,
  type CliConfig,
} from "./cli/config-file";
import { runInit, type InitDeps } from "./cli/init";
import { collectStatus, latestThreadId } from "./cli/status";
import { openDb } from "./db/client";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "nk-cli-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sample: CliConfig = {
  convexUrl: "https://x.convex.cloud",
  convexSiteUrl: "https://x.convex.site",
  token: "a".repeat(64),
  machineId: "box-1",
  extractor: "claude-cli",
  cadence: {},
};

describe("arg parsing", () => {
  test("parses commands", () => {
    expect(parseCli(["init", "--show-token"])).toEqual({ command: "init", showToken: true });
    expect(parseCli(["up"])).toEqual({ command: "up" });
    expect(parseCli(["refresh"])).toEqual({ command: "refresh", threadId: null });
    expect(parseCli(["refresh", "t3:abc"])).toEqual({ command: "refresh", threadId: "t3:abc" });
    expect(parseCli([])).toEqual({ command: "help" });
  });
  test("rejects bad input", () => {
    expect(() => parseCli(["nope"])).toThrow(CliUsageError);
    expect(() => parseCli(["status", "--show-token"])).toThrow(CliUsageError);
    expect(() => parseCli(["refresh", "a", "b"])).toThrow(CliUsageError);
    expect(() => parseCli(["up", "--bogus"])).toThrow(CliUsageError);
  });
});

describe("config file", () => {
  test("XDG aware path", () => {
    expect(resolveConfigPath({ XDG_CONFIG_HOME: "/x" })).toBe("/x/notekeeper/config.json");
  });
  test("round trips with mode 0600, also when overwriting", () => {
    const path = join(tmp(), "nested", "config.json");
    expect(readConfigFile(path)).toBeNull();
    writeConfigFile(path, sample);
    writeConfigFile(path, sample);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readConfigFile(path)).toEqual(sample);
  });
  test("accepts cadence maxConcurrent and initialLookbackDays, optional when missing", () => {
    const dir = tmp();
    const write = (body: unknown) => {
      const path = join(dir, `config-${crypto.randomUUID()}.json`);
      writeFileSync(path, JSON.stringify({ ...sample, ...(body as object) }));
      return path;
    };
    const withCadence = readConfigFile(
      write({ cadence: { maxConcurrent: 3, initialLookbackDays: 14 } }),
    );
    expect(withCadence?.cadence).toEqual({ maxConcurrent: 3, initialLookbackDays: 14 });
    expect(readConfigFile(write({ cadence: {} }))?.cadence).toEqual({});
    expect(readConfigFile(write({}))?.cadence).toEqual({});
  });
  test("rejects maxConcurrent 0 and negative initialLookbackDays", () => {
    const dir = tmp();
    const write = (cadence: unknown) => {
      const path = join(dir, `config-${crypto.randomUUID()}.json`);
      writeFileSync(path, JSON.stringify({ ...sample, cadence }));
      return path;
    };
    expect(() => readConfigFile(write({ maxConcurrent: 0 }))).toThrow(/Invalid config/);
    expect(() => readConfigFile(write({ initialLookbackDays: -1 }))).toThrow(/Invalid config/);
  });
});

describe("pipeline wiring", () => {
  test("converts initialLookbackDays to milliseconds and preserves 0 and undefined", () => {
    expect(initialLookbackMs({ initialLookbackDays: 14 })).toBe(14 * 86_400_000);
    expect(initialLookbackMs({ initialLookbackDays: 0 })).toBe(0);
    expect(initialLookbackMs({})).toBeUndefined();
  });

  test("reports enqueuedPatch only when an extraction applied ops", () => {
    const succeeded = { status: "succeeded", runId: "r", turnsCount: 1 } as const;
    expect(refreshResult({ ...succeeded, appliedOps: 2 })).toEqual({ enqueuedPatch: true });
    expect(refreshResult({ ...succeeded, appliedOps: 0 })).toEqual({ enqueuedPatch: false });
    expect(refreshResult({ status: "skipped", reason: "no_turns" })).toEqual({
      enqueuedPatch: false,
    });
  });
});

describe("token", () => {
  test("generates 32 bytes of hex", () => {
    expect(generateToken()).toMatch(/^[0-9a-f]{64}$/);
    expect(generateToken()).not.toBe(generateToken());
  });
  test("masks and only reveals on request", () => {
    expect(maskToken(sample.token)).not.toContain(sample.token);
    expect(maskToken("short")).toBe("*****");
    expect(buildConnectionString(sample, { showToken: false })).not.toContain(
      Buffer.from(sample.token).toString("base64url"),
    );
    const shown = buildConnectionString(sample, { showToken: true });
    const payload = JSON.parse(
      Buffer.from(shown.replace("notekeeper://connect/", ""), "base64url").toString(),
    );
    expect(payload.token).toBe(sample.token);
    const masked = JSON.parse(
      Buffer.from(
        buildConnectionString(sample, { showToken: false }).replace("notekeeper://connect/", ""),
        "base64url",
      ).toString(),
    );
    expect(masked.token).toBe(maskToken(sample.token));
  });
  test("derives the site url", () => {
    expect(deriveSiteUrl("https://x.convex.cloud")).toBe("https://x.convex.site");
    expect(deriveSiteUrl("https://example.com")).toBeNull();
  });
});

describe("status", () => {
  test("counts threads, buffered turns and outbox", () => {
    const db = openDb(":memory:");
    db.migrate();
    expect(latestThreadId(db)).toBeNull();
    for (const [id, at] of [
      ["t1", 1],
      ["t2", 5],
    ] as const) {
      db.threads.upsert({
        canonical_thread_id: id,
        source: "t3code",
        native_id: id,
        repo_key: "r",
        workspace_path: null,
        branch: null,
        title: id,
        machine_id: "m",
        archived: 0,
        last_turn_at: at,
      });
    }
    db.turns.insertIfAbsent({
      turn_id: "u1",
      canonical_thread_id: "t1",
      user_message_id: "a",
      user_text: "q",
      assistant_message_id: "b",
      assistant_text: "r",
      assistant_model: null,
      turn_created_at: 1,
    });
    db.outbox.enqueue({ patch_id: "p1", canonical_thread_id: "t1", payload_json: "{}" });
    db.outbox.enqueue({ patch_id: "p2", canonical_thread_id: "t1", payload_json: "{}" });
    db.outbox.markSynced("p2", 1234);
    db.outbox.markFailed("p1", "boom");
    expect(latestThreadId(db)).toBe("t2");
    expect(collectStatus(db)).toEqual({
      threads: 2,
      bufferedTurns: 1,
      pendingOutbox: 1,
      lastSyncedAt: 1234,
      lastError: "boom",
    });
    db.close();
  });
});

describe("init", () => {
  function fakeDeps(dir: string, confirmAll: boolean) {
    const calls: { command: string; args: readonly string[] }[] = [];
    const printed: string[] = [];
    const deps: InitDeps = {
      run: async (command, args) => {
        calls.push({ command, args });
        return { code: 0, stdout: "1.2.3 (Claude Code)\n" };
      },
      exists: (p) => existsSync(p) || p.startsWith("/fake"),
      confirm: async () => confirmAll,
      prompt: async (_q, def) => def || "https://x.convex.cloud",
      print: (l) => printed.push(l),
      configPath: join(dir, "config.json"),
      t3UserdataDir: "/fake/t3",
      claudeConfigDir: "/fake/claude",
      cwd: dir,
      token: () => "b".repeat(64),
      machineId: () => "box-1",
    };
    return { deps, calls, printed };
  }

  test("confirmed: sets the env var, writes config, masks token", async () => {
    const dir = tmp();
    const { deps, calls, printed } = fakeDeps(dir, true);
    expect(await runInit(deps, { showToken: false })).toBe(0);
    expect(calls.some((c) => c.args.includes("NOTEKEEPER_TOKEN"))).toBe(true);
    expect(readConfigFile(deps.configPath)?.token).toBe("b".repeat(64));
    expect(readConfigFile(deps.configPath)?.convexSiteUrl).toBe("https://x.convex.site");
    expect(printed.join("\n")).not.toContain("b".repeat(64));
  });

  test("declined: no network command runs", async () => {
    const dir = tmp();
    const { deps, calls } = fakeDeps(dir, false);
    expect(await runInit(deps, { showToken: false })).toBe(0);
    expect(calls.map((c) => c.command)).toEqual(["claude"]);
  });

  test("fails when claude is missing", async () => {
    const { deps } = fakeDeps(tmp(), true);
    deps.run = async () => ({ code: 127, stdout: "" });
    expect(await runInit(deps, { showToken: false })).toBe(1);
  });
});
