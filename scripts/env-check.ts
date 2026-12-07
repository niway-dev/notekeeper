/**
 * `bun run env:check`: fails when an app's committed `src/env.generated.ts` no longer matches its
 * `.env.schema`.
 *
 * For every `apps/<name>` that has a `.env.schema`, it runs that app's `env:generate` script
 * (`varlock codegen`) and compares the result with the file on disk. `varlock codegen` reads the
 * schema only, never the values, so this needs no dotenv file and no secret: it is safe in
 * `bun run verify` on a fresh clone. A stale file is put back as it was (a missing one stays generated), so the check does not dirty
 * the working tree; run `bun run env:generate` in the app to refresh it, then commit the result.
 * A generated file that is not tracked by git also fails, because a fresh clone would not have it.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const GENERATED_FILE = "src/env.generated.ts";

export type RunResult = { exitCode: number; stdout: string; stderr: string };
export type Runner = (cmd: string[], cwd: string) => RunResult;

export type CheckOptions = {
  repoRoot: string;
  run: Runner;
  /** True when git tracks the file (path relative to the repository root). */
  isTracked: (relativePath: string) => boolean;
  log: (line: string) => void;
};

/** The `apps/<name>` folders that declare a `.env.schema`, sorted. */
export function findSchemaApps(repoRoot: string): string[] {
  const appsDir = join(repoRoot, "apps");
  if (!existsSync(appsDir)) return [];
  return readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(appsDir, entry.name, ".env.schema")))
    .map((entry) => entry.name)
    .sort();
}

/** Returns the process exit code: 0 when every generated file is current and tracked. */
export function check(options: CheckOptions): number {
  const { repoRoot, run, isTracked, log } = options;
  const apps = findSchemaApps(repoRoot);
  if (apps.length === 0) {
    log("env:check: no app declares a .env.schema, nothing to check.");
    return 0;
  }

  const problems: string[] = [];
  for (const app of apps) {
    const appDir = join(repoRoot, "apps", app);
    const file = join(appDir, GENERATED_FILE);
    const relative = `apps/${app}/${GENERATED_FILE}`;
    const before = existsSync(file) ? readFileSync(file, "utf8") : null;

    const result = run(["bun", "run", "env:generate"], appDir);
    if (result.exitCode !== 0) {
      problems.push(`${app}: env:generate failed.\n${(result.stderr || result.stdout).trim()}`);
      continue;
    }

    const after = existsSync(file) ? readFileSync(file, "utf8") : null;
    if (after === null) {
      problems.push(`${app}: env:generate did not write ${GENERATED_FILE}.`);
      continue;
    }
    if (before !== after) {
      if (before !== null) writeFileSync(file, before);
      problems.push(
        before === null
          ? `${app}: ${GENERATED_FILE} is missing.`
          : `${app}: ${GENERATED_FILE} is stale against .env.schema.`,
      );
      continue;
    }
    if (!isTracked(relative)) {
      problems.push(`${app}: ${GENERATED_FILE} is not tracked by git; run git add on it.`);
      continue;
    }
    log(`env:check: ${app} is current.`);
  }

  if (problems.length === 0) return 0;
  for (const problem of problems) log(`env:check: ${problem}`);
  log("env:check: run `bun run env:generate` in each app named above and commit the result.");
  return 1;
}

function spawnRunner(cmd: string[], cwd: string): RunResult {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

if (import.meta.main) {
  const repoRoot = join(import.meta.dir, "..");
  process.exit(
    check({
      repoRoot,
      run: spawnRunner,
      isTracked: (relativePath) =>
        Bun.spawnSync(["git", "ls-files", "--error-unmatch", relativePath], {
          cwd: repoRoot,
          stdout: "ignore",
          stderr: "ignore",
        }).exitCode === 0,
      log: (line) => console.log(line),
    }),
  );
}
