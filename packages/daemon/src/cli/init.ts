import { hostname } from "node:os";
import { join } from "node:path";

import {
  buildConnectionString,
  deriveSiteUrl,
  generateToken,
  maskToken,
  readConfigFile,
  writeConfigFile,
  type CliConfig,
} from "./config-file";

export interface SpawnResult {
  code: number | null;
  stdout: string;
}

export interface InitDeps {
  /** Runs a command; `inherit` hands the terminal to the child (for interactive Convex flows). */
  run(
    command: string,
    args: readonly string[],
    options?: { cwd?: string; inherit?: boolean },
  ): Promise<SpawnResult>;
  exists(path: string): boolean;
  confirm(question: string): Promise<boolean>;
  prompt(question: string, defaultValue?: string): Promise<string>;
  print(line: string): void;
  configPath: string;
  /** Directory holding the T3 Code `statev2.sqlite`. */
  t3UserdataDir: string;
  /** Claude Code config dir (`~/.claude`). */
  claudeConfigDir: string;
  /** Working directory used to look for `packages/convex-api`. */
  cwd: string;
  token?: () => string;
  machineId?: () => string;
}

export interface InitOptions {
  showToken: boolean;
}

const DEFAULT_MACHINE_SUFFIX_LENGTH = 6;

/** Returns the process exit code. No network command runs without an interactive yes. */
export async function runInit(deps: InitDeps, options: InitOptions): Promise<number> {
  const { print } = deps;

  const claude = await deps.run("claude", ["--version"]).catch(() => null);
  if (!claude || claude.code !== 0) {
    print(
      "[x] `claude` CLI not found on PATH. Install Claude Code and run `claude` once to log in.",
    );
    return 1;
  }
  print(`[ok] claude CLI ${claude.stdout.trim()} (run \`claude\` once if you are not logged in)`);

  const t3 = join(deps.t3UserdataDir, "statev2.sqlite");
  print(deps.exists(t3) ? `[ok] T3 Code state: ${t3}` : `[--] T3 Code state not found: ${t3}`);
  const projects = join(deps.claudeConfigDir, "projects");
  print(
    deps.exists(projects)
      ? `[ok] Claude Code sessions: ${projects}`
      : `[--] Claude Code sessions not found: ${projects}`,
  );
  if (!deps.exists(t3) && !deps.exists(projects)) {
    print("[x] No thread source found; nothing to capture. Use T3 Code or Claude Code first.");
    return 1;
  }

  const existing = readConfigFile(deps.configPath);
  const convexDir = join(deps.cwd, "packages", "convex-api");
  print("");
  print("Convex backend: deploy packages/convex-api to your own Convex project first.");
  if (deps.exists(convexDir)) {
    if (await deps.confirm(`Run \`npx convex dev --once\` in ${convexDir} now? (network)`)) {
      const res = await deps.run("npx", ["convex", "dev", "--once"], {
        cwd: convexDir,
        inherit: true,
      });
      if (res.code !== 0) {
        print("[x] `npx convex dev --once` failed; fix it and re-run `notekeeper init`.");
        return 1;
      }
    }
  } else {
    print(
      `    Run \`npx convex dev --once\` (or \`npx convex deploy\`) inside packages/convex-api.`,
    );
  }

  const convexUrl = (
    await deps.prompt("Convex deployment URL (https://<name>.convex.cloud)", existing?.convexUrl)
  ).trim();
  if (!/^https?:\/\//.test(convexUrl)) {
    print("[x] The Convex URL must start with https://");
    return 1;
  }
  const convexSiteUrl = (
    await deps.prompt(
      "Convex site URL (https://<name>.convex.site)",
      existing?.convexSiteUrl ?? deriveSiteUrl(convexUrl) ?? undefined,
    )
  ).trim();
  if (!/^https?:\/\//.test(convexSiteUrl)) {
    print("[x] The Convex site URL must start with https://");
    return 1;
  }

  let token = existing?.token;
  if (token && !(await deps.confirm("A token already exists. Keep it?"))) token = undefined;
  token ??= (deps.token ?? generateToken)();

  const shown = options.showToken ? token : maskToken(token);
  if (await deps.confirm("Run `npx convex env set NOTEKEEPER_TOKEN <token>` now? (network)")) {
    const res = await deps.run("npx", ["convex", "env", "set", "NOTEKEEPER_TOKEN", token], {
      cwd: deps.exists(convexDir) ? convexDir : deps.cwd,
    });
    if (res.code !== 0) {
      print("[x] Setting NOTEKEEPER_TOKEN failed; the config was not written.");
      return 1;
    }
    print("[ok] NOTEKEEPER_TOKEN set on the Convex deployment");
  } else {
    print(`Set it yourself: npx convex env set NOTEKEEPER_TOKEN ${shown}`);
    if (!options.showToken) print("(re-run with --show-token to print the full value)");
  }

  const config: CliConfig = {
    convexUrl,
    convexSiteUrl,
    token,
    machineId: existing?.machineId ?? (deps.machineId ?? defaultMachineId)(),
    extractor: "claude-cli",
    cadence: existing?.cadence ?? {},
  };
  writeConfigFile(deps.configPath, config);
  print(`[ok] Config written to ${deps.configPath} (mode 0600)`);
  print("");
  print("Web App connection string:");
  print(buildConnectionString(config, { showToken: options.showToken }));
  print("");
  print("Next: `notekeeper up`");
  return 0;
}

function defaultMachineId(): string {
  const suffix = generateToken().slice(0, DEFAULT_MACHINE_SUFFIX_LENGTH);
  return `${hostname()}-${suffix}`;
}
