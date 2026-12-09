import { parseArgs } from "node:util";

export type CliCommand =
  | { command: "init"; showToken: boolean }
  | { command: "up" }
  | { command: "status" }
  | { command: "refresh"; threadId: string | null }
  | { command: "help" };

export class CliUsageError extends Error {}

export const USAGE = `Usage: notekeeper <command>

Commands:
  init [--show-token]   Check prerequisites, set up Convex and write the config file
  up                    Run watchers, extraction scheduler and sync worker in the foreground
  status                Show local counts and the last sync status
  refresh [threadId]    Extract and sync now (latest thread when no id is given)
`;

export function parseCli(argv: readonly string[]): CliCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: { "show-token": { type: "boolean" }, help: { type: "boolean", short: "h" } },
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  const [command, ...rest] = parsed.positionals;
  if (parsed.values.help || !command || command === "help") return { command: "help" };
  const showToken = parsed.values["show-token"] === true;
  if (showToken && command !== "init") throw new CliUsageError("--show-token only applies to init");
  switch (command) {
    case "init":
    case "up":
    case "status":
      if (rest.length > 0) throw new CliUsageError(`${command} takes no arguments`);
      return command === "init" ? { command, showToken } : { command };
    case "refresh":
      if (rest.length > 1) throw new CliUsageError("refresh takes at most one thread id");
      return { command, threadId: rest[0] ?? null };
    default:
      throw new CliUsageError(`Unknown command: ${command}`);
  }
}
