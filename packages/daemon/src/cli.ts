import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";

import { createAdapterManager } from "./adapters/manager";
import { createClaudeCodeAdapter, resolveClaudeConfigDir } from "./adapters/claude-code";
import { createT3CodeAdapter, resolveT3UserdataDir } from "./adapters/t3code";
import { CliUsageError, USAGE, parseCli, type CliCommand } from "./cli/args";
import { readConfigFile, resolveConfigPath, type CliConfig } from "./cli/config-file";
import { runInit, type InitDeps, type SpawnResult } from "./cli/init";
import { collectStatus, formatStatus, latestThreadId } from "./cli/status";
import { resolveDbPath } from "./config";
import { openDb, type NotekeeperDb } from "./db/client";
import { createExtractionRuntime, type ExtractionScheduler } from "./extractor";
import type { RunOutcome } from "./extractor/scheduler";
import { DAEMON_VERSION } from "./index";
import { createOutboxSyncWorker, createSyncClient, type OutboxSyncWorker } from "./sync";

export interface CliRuntimeDeps {
  env: Record<string, string | undefined>;
  print(line: string): void;
  printError(line: string): void;
  openDb(path: string): NotekeeperDb;
  /** Resolves on SIGINT/SIGTERM (or when the test says so). */
  waitForShutdown(): Promise<void>;
  init(): InitDeps;
}

const logLine =
  (deps: Pick<CliRuntimeDeps, "printError">) => (level: "info" | "warn" | "error", msg: string) =>
    deps.printError(`${new Date().toISOString()} [${level}] ${msg}`);

function loadConfigOrThrow(env: CliRuntimeDeps["env"]): CliConfig {
  const path = resolveConfigPath(env);
  const config = readConfigFile(path);
  if (!config) throw new CliUsageError(`No config at ${path}. Run \`notekeeper init\` first.`);
  return config;
}

function openMigrated(deps: CliRuntimeDeps): NotekeeperDb {
  const db = deps.openDb(resolveDbPath(deps.env));
  db.migrate();
  return db;
}

/** `cadence.initialLookbackDays` in ms; `0` is kept (no lookback), `undefined` means adapter default. */
export function initialLookbackMs(cadence: CliConfig["cadence"]): number | undefined {
  return cadence.initialLookbackDays !== undefined
    ? cadence.initialLookbackDays * 86_400_000
    : undefined;
}

/** What the sync worker needs to know: did this refresh queue a patch (which clears the request)? */
export function refreshResult(outcome: RunOutcome): { enqueuedPatch: boolean } {
  return { enqueuedPatch: outcome.status === "succeeded" && outcome.appliedOps > 0 };
}

interface Pipeline {
  db: NotekeeperDb;
  scheduler: ExtractionScheduler;
  worker: OutboxSyncWorker;
  manager: ReturnType<typeof createAdapterManager>;
}

function buildPipeline(deps: CliRuntimeDeps, config: CliConfig): Pipeline {
  const log = logLine(deps);
  const db = openMigrated(deps);
  let scheduler!: ExtractionScheduler;
  let worker!: OutboxSyncWorker;
  scheduler = createExtractionRuntime({
    db,
    newId: () => crypto.randomUUID(),
    cadence: config.cadence,
    onCommit: () => worker.wake(),
  });
  worker = createOutboxSyncWorker({
    db,
    machineId: config.machineId,
    daemonVersion: DAEMON_VERSION,
    client: createSyncClient({ siteUrl: config.convexSiteUrl, token: config.token }),
    onRefreshRequested: async (id) => refreshResult(await scheduler.refresh(id)),
    log,
  });
  const lookbackMs = initialLookbackMs(config.cadence);
  const manager = createAdapterManager({
    db,
    machineId: config.machineId,
    adapters: [
      createT3CodeAdapter({
        userdataDir: resolveT3UserdataDir(deps.env),
        initialLookbackMs: lookbackMs,
      }),
      createClaudeCodeAdapter({
        configDir: resolveClaudeConfigDir(deps.env),
        initialLookbackMs: lookbackMs,
      }),
    ],
    log,
    onIngested: (ids) => {
      for (const id of ids) scheduler.notifyTurn(id);
    },
  });
  return { db, scheduler, worker, manager };
}

async function runUp(deps: CliRuntimeDeps): Promise<number> {
  const config = loadConfigOrThrow(deps.env);
  const { db, scheduler, worker, manager } = buildPipeline(deps, config);
  const stopManager = manager.start();
  worker.start();
  deps.print(`notekeeper up (machine ${config.machineId}); Ctrl+C to stop`);
  await deps.waitForShutdown();
  deps.print("shutting down...");
  stopManager();
  worker.stop();
  scheduler.dispose();
  await scheduler.whenIdle();
  db.close();
  return 0;
}

async function runRefresh(deps: CliRuntimeDeps, threadId: string | null): Promise<number> {
  const config = loadConfigOrThrow(deps.env);
  const { db, scheduler, worker, manager } = buildPipeline(deps, config);
  try {
    await manager.runOnce();
    const id = threadId ?? latestThreadId(db);
    if (!id) throw new CliUsageError("No threads discovered yet.");
    if (!db.threads.get(id)) throw new CliUsageError(`Unknown thread: ${id}`);
    const outcome = await scheduler.refresh(id);
    deps.print(`extraction: ${outcome.status}`);
    const flushed = await worker.flush();
    deps.print(`sync: sent ${flushed.sent}, failed ${flushed.failed}`);
    return outcome.status === "failed" || flushed.failed > 0 ? 1 : 0;
  } finally {
    scheduler.dispose();
    db.close();
  }
}

function runStatus(deps: CliRuntimeDeps): number {
  const db = openMigrated(deps);
  try {
    for (const line of formatStatus(collectStatus(db))) deps.print(line);
  } finally {
    db.close();
  }
  return 0;
}

export async function runCli(argv: readonly string[], deps: CliRuntimeDeps): Promise<number> {
  let command: CliCommand;
  try {
    command = parseCli(argv);
    switch (command.command) {
      case "help":
        deps.print(USAGE);
        return 0;
      case "init":
        return await runInit(deps.init(), { showToken: command.showToken });
      case "up":
        return await runUp(deps);
      case "status":
        return runStatus(deps);
      case "refresh":
        return await runRefresh(deps, command.threadId);
    }
  } catch (error) {
    deps.printError(error instanceof Error ? error.message : String(error));
    if (error instanceof CliUsageError) deps.printError(USAGE);
    return error instanceof CliUsageError ? 2 : 1;
  }
}

function spawnCommand(
  command: string,
  args: readonly string[],
  options: { cwd?: string; inherit?: boolean } = {},
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      stdio: options.inherit ? "inherit" : ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
  });
}

/** Real process wiring; `bin.ts` calls this. */
export async function main(argv: readonly string[]): Promise<number> {
  const env = process.env;
  const rl = () => createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question: string): Promise<string> => {
    const r = rl();
    try {
      return await r.question(question);
    } finally {
      r.close();
    }
  };
  return runCli(argv, {
    env,
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
    openDb: (path) => openDb(path),
    waitForShutdown: () =>
      new Promise((resolve) => {
        process.once("SIGINT", () => resolve());
        process.once("SIGTERM", () => resolve());
      }),
    init: () => ({
      run: spawnCommand,
      exists: existsSync,
      confirm: async (q) => /^y(es)?$/i.test((await ask(`${q} [y/N] `)).trim()),
      prompt: async (q, def) => {
        const answer = (await ask(def ? `${q} [${def}]: ` : `${q}: `)).trim();
        return answer || def || "";
      },
      print: (line) => console.log(line),
      configPath: resolveConfigPath(env),
      t3UserdataDir: resolveT3UserdataDir(env),
      claudeConfigDir: resolveClaudeConfigDir(env),
      cwd: process.cwd(),
    }),
  });
}
