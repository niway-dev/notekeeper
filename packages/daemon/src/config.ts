import { homedir } from "node:os";
import { join } from "node:path";

export interface DaemonConfig {
  /** Absolute path of the local SQLite database file. */
  dbPath: string;
}

/**
 * Resolves the database path: `NOTEKEEPER_DB_PATH` wins, then
 * `${XDG_STATE_HOME ?? ~/.local/state}/notekeeper/notekeeper.sqlite`.
 */
export function resolveDbPath(env: Record<string, string | undefined> = process.env): string {
  const override = env.NOTEKEEPER_DB_PATH;
  if (override) return override;
  const stateHome = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "notekeeper", "notekeeper.sqlite");
}

export function loadConfig(env: Record<string, string | undefined> = process.env): DaemonConfig {
  return { dbPath: resolveDbPath(env) };
}
