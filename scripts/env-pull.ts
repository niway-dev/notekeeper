/**
 * `bun run env:pull [--app=apps/<name>]`: generates `<app>/.env` from the Infisical `dev`
 * environment.
 *
 * Only the secrets tagged `<project>-<app>` (for example `my-project-web-hono`) are requested, one
 * Infisical CLI export call per folder (the CLI has no `--recursive`). The result is merged,
 * checked, and written atomically with mode 600: a failure leaves the previous file untouched. A
 * tool such as the Convex CLI may own `<app>/.env.local`; this script never writes it, and only
 * reads its key names to warn when it hides a pulled key. Production values are never written to a
 * laptop file.
 *
 * Before the first pull, set `workspaceId` in `.infisical.json` (the Infisical project id) and tag
 * each secret in Infisical with the app tag. It prints key names and counts, never a value.
 * Playbook: https://github.com/csdev19/general-knowledge/blob/main/infra/infisical-secrets.md
 */
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

/**
 * Every Infisical folder that can hold a value. Adding a folder in Infisical means adding it
 * here: a tag filter over a missing folder yields nothing instead of failing.
 */
export const FOLDERS = ["/public", "/cloudflare", "/auth", "/database", "/convex"] as const;
/**
 * Keys `env:pull` insists on (the app cannot start without them). Empty by default: list the
 * names your app needs, for example `["DATABASE_URL", "BETTER_AUTH_SECRET"]`.
 */
export const REQUIRED_KEYS: readonly string[] = [];
const ATTEMPTS = 3;
// A stalled network call counts as a failed attempt instead of hanging the pull.
const CALL_TIMEOUT_MS = 30_000;
const NAME_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/;

export type RunResult = { exitCode: number; stdout: string; stderr: string };
export type Runner = (args: string[]) => RunResult;

export type PullOptions = {
  run: Runner;
  /** Absolute path of the app that receives `.env`. */
  appDir: string;
  /** The same app relative to the repository root, for messages. */
  appLabel: string;
  repoRoot: string;
  /** Infisical tag that marks the secrets this app consumes. */
  tag: string;
  /** `workspaceId` from `.infisical.json`, or null when the file is missing. */
  workspaceId: string | null;
  required: readonly string[];
  env: string;
  log: (line: string) => void;
  sleep: (ms: number) => void;
  hasCli: () => boolean;
};

export function parseArgs(
  argv: string[],
): { env: string; app: string | undefined } | { error: string } {
  let env = "dev";
  let app: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith("--env=")) env = arg.slice("--env=".length);
    else if (arg === "--env") env = argv[(i += 1)] ?? "";
    else if (arg.startsWith("--app=")) app = arg.slice("--app=".length);
    else if (arg === "--app") app = argv[(i += 1)] ?? "";
    else {
      return {
        error: `unknown argument ${arg}. Usage: bun run env:pull [--app=apps/<name>] [--env=dev]`,
      };
    }
  }
  if (env === "dev") return { env, app };
  if (env === "prod") {
    return {
      error:
        "refusing --env=prod: production values are never written to a laptop file. Production values reach the runtime through the GitHub `production` environment.",
    };
  }
  return { error: `unknown environment "${env}". Only dev can be pulled.` };
}

/** An Infisical project id is a UUID; the committed placeholder is not one. */
export function isWorkspaceId(value: string | null | undefined): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value ?? "");
}

/** The Infisical tag of an app: the project name (scope and `@` removed) plus the folder name. */
export function tagFor(packageName: string, appLabel: string): string {
  const project = packageName.replace(/^@/, "").split("/")[0]!;
  return `${project}-${basename(appLabel)}`;
}

/**
 * The app that receives `.env`: the given `apps/<name>` folder, or the only app that ships an
 * `.env.schema` (or a legacy `.env.example`). With several candidates the caller must say which one.
 */
export function resolveApp(
  repoRoot: string,
  app: string | undefined,
): { label: string; dir: string } | { error: string } {
  const withExample = existsSync(join(repoRoot, "apps"))
    ? readdirSync(join(repoRoot, "apps"))
        .filter((name) =>
          [".env.schema", ".env.example"].some((file) =>
            existsSync(join(repoRoot, "apps", name, file)),
          ),
        )
        .sort()
        .map((name) => `apps/${name}`)
    : [];
  const candidates = withExample.join(", ") || "none";
  if (app === undefined) {
    if (withExample.length === 1) {
      return { label: withExample[0]!, dir: join(repoRoot, withExample[0]!) };
    }
    return {
      error: `pass --app=apps/<name>. Apps with an .env.schema or .env.example: ${candidates}.`,
    };
  }
  const label = app.replace(/\/+$/, "");
  if (!withExample.includes(label)) {
    return {
      error: `${app} is not an app with an .env.schema or .env.example. Apps with one: ${candidates}.`,
    };
  }
  return { label, dir: join(repoRoot, label) };
}

/** Assignments in dotenv text. A line that starts no assignment continues the previous value. */
export function parseDotenvEntries(text: string): { name: string; raw: string }[] {
  const entries: { name: string; raw: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = NAME_LINE.exec(line);
    if (match) entries.push({ name: match[1]!, raw: line });
    else if (entries.length > 0 && line !== "") entries[entries.length - 1]!.raw += `\n${line}`;
  }
  return entries;
}

export function mergeFolders(results: { folder: string; text: string }[]) {
  const seen = new Map<string, string[]>();
  const raws: string[] = [];
  const perFolder = new Map<string, number>();
  for (const { folder, text } of results) {
    const entries = parseDotenvEntries(text);
    perFolder.set(folder, entries.length);
    for (const { name, raw } of entries) {
      const folders = seen.get(name) ?? [];
      if (folders.length === 0) raws.push(raw);
      folders.push(folder);
      seen.set(name, folders);
    }
  }
  const duplicates = [...seen]
    .filter(([, folders]) => folders.length > 1)
    .map(([name, folders]) => ({ name, folders }));
  return { names: [...seen.keys()], raws, duplicates, perFolder };
}

const INSTALL_HELP =
  "the Infisical CLI is not installed. Install it (macOS: `brew install infisical/get-cli/infisical`, other systems: https://infisical.com/docs/cli/overview), then run `infisical login` and retry.";
// The API answers 404 "Folder with path '/x' not found" for a folder that was never created.
const FOLDER_MISSING = /404[\s\S]*folder with path/i;
const LOGIN_PATTERN = /log(?:ged)?[ -]?in|authenticat|unauthori[sz]ed|expired|token/i;

function exportArgs(env: string, folder: string, tag: string): string[] {
  return [
    "export",
    `--env=${env}`,
    `--path=${folder}`,
    "--tags",
    tag,
    "--format=dotenv",
    "--silent",
  ];
}

/** Writes through a unique owner-only temp file in the destination directory, then renames. */
function writeAtomically(path: string, content: string) {
  const temp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (error) {
    if (existsSync(temp)) unlinkSync(temp);
    throw error;
  }
}

/** Returns the process exit code. */
export function pull(options: PullOptions): number {
  const { run, appDir, appLabel, tag, env, log, sleep } = options;
  const fail = (message: string) => {
    log(`error: ${message}`);
    log(`       ${appLabel}/.env was left untouched.`);
    return 1;
  };

  if (env !== "dev") return fail(`only the dev environment can be pulled (got "${env}").`);
  if (!isWorkspaceId(options.workspaceId)) {
    return fail(
      "`.infisical.json` has no real `workspaceId` yet. Put the Infisical project id there (Project Settings), then retry.",
    );
  }
  if (!options.hasCli()) return fail(INSTALL_HELP);

  const results: { folder: string; text: string }[] = [];
  const absentFolders = new Set<string>();
  for (const folder of FOLDERS) {
    let result: RunResult | undefined;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      result = run(exportArgs(env, folder, tag));
      if (result.exitCode === 0) break;
      if (FOLDER_MISSING.test(result.stderr)) {
        absentFolders.add(folder);
        result = { exitCode: 0, stdout: "", stderr: "" };
        break;
      }
      if (LOGIN_PATTERN.test(result.stderr)) {
        return fail("Infisical rejected the request. Run `infisical login` and retry.");
      }
      if (attempt < ATTEMPTS) sleep(1000 * 2 ** (attempt - 1));
    }
    if (!result || result.exitCode !== 0) {
      return fail(
        `Infisical did not answer for ${folder} (exit ${result?.exitCode}). Check \`infisical login\` and your network, then retry.`,
      );
    }
    results.push({ folder, text: result.stdout });
  }

  const merged = mergeFolders(results);
  for (const folder of FOLDERS) {
    const count = merged.perFolder.get(folder) ?? 0;
    const state = absentFolders.has(folder)
      ? "folder not found in Infisical"
      : count > 0
        ? `${count} variables`
        : "no secrets matched";
    log(`  ${folder.padEnd(12)} ${state}`);
  }
  if (merged.names.length === 0) {
    return fail(
      `no secrets matched tag ${tag} in ${env}. An untagged secret is absent rather than an error: tag it in Infisical.`,
    );
  }
  if (merged.duplicates.length > 0) {
    for (const { name, folders } of merged.duplicates) {
      log(`duplicate key ${name} in ${folders.join(", ")}`);
    }
    return fail("a key may live in one folder only. Remove the extra copies in Infisical.");
  }
  const missing = options.required.filter((name) => !merged.names.includes(name));
  if (missing.length > 0) {
    return fail(
      `required key(s) missing from ${tag}: ${missing.join(", ")}. Check folder and tag in Infisical.`,
    );
  }

  writeAtomically(join(appDir, ".env"), `${merged.raws.join("\n")}\n`);

  const localPath = join(appDir, ".env.local");
  const shadowed = existsSync(localPath)
    ? parseDotenvEntries(readFileSync(localPath, "utf8"))
        .map((entry) => entry.name)
        .filter((name) => merged.names.includes(name))
    : [];

  log("");
  log(`Wrote ${appLabel}/.env (mode 600), ${merged.names.length} variables from Infisical ${env}:`);
  for (const name of merged.names) log(`  ${name}`);
  if (shadowed.length > 0) {
    log(
      `warning: ${appLabel}/.env.local also sets ${shadowed.join(", ")}; .env.local wins over the pulled value. Remove the extra line unless it is intended.`,
    );
  }
  return 0;
}

function realRunner(repoRoot: string): Runner {
  return (args) => {
    const result = Bun.spawnSync(["infisical", ...args], {
      cwd: repoRoot,
      stdin: "ignore",
      timeout: CALL_TIMEOUT_MS,
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: result.exitCode ?? 1,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  };
}

function readJson(repoRoot: string, file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(repoRoot, file), "utf8"));
  } catch {
    return {};
  }
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));
  if ("error" in parsed) {
    process.stderr.write(`error: ${parsed.error}\n`);
    process.exit(1);
  }
  const repoRoot = join(import.meta.dir, "..");
  const app = resolveApp(repoRoot, parsed.app);
  if ("error" in app) {
    process.stderr.write(`error: ${app.error}\n`);
    process.exit(1);
  }
  const workspaceId = readJson(repoRoot, ".infisical.json").workspaceId;
  const packageName = readJson(repoRoot, "package.json").name;
  process.exit(
    pull({
      run: realRunner(repoRoot),
      appDir: app.dir,
      appLabel: app.label,
      repoRoot,
      tag: tagFor(typeof packageName === "string" ? packageName : "app", app.label),
      workspaceId: typeof workspaceId === "string" ? workspaceId : null,
      required: REQUIRED_KEYS,
      env: parsed.env,
      log: (line) => process.stdout.write(`${line}\n`),
      sleep: (ms) => Bun.sleepSync(ms),
      hasCli: () => Bun.which("infisical") !== null,
    }),
  );
}
