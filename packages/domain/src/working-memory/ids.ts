import { z } from "zod";

export const ThreadSourceSchema = z.enum(["t3code", "claude-code", "codex"]);
export type ThreadSource = z.infer<typeof ThreadSourceSchema>;

/** Builds the globally unique thread id: `<source>:<nativeId>`. */
export function canonicalThreadId(source: ThreadSource, nativeId: string): string {
  return `${source}:${nativeId}`;
}

/**
 * Well-known providers reached through custom SSH host aliases
 * (for example `github-csdev` in `~/.ssh/config`). The first matching prefix wins.
 */
const KNOWN_HOSTS: ReadonlyArray<readonly [prefix: string, hostname: string]> = [
  ["github", "github.com"],
  ["gitlab", "gitlab.com"],
  ["bitbucket", "bitbucket.org"],
];

function normalizeHost(rawHost: string): string {
  const host = rawHost.toLowerCase();
  for (const [prefix, hostname] of KNOWN_HOSTS) {
    // A real domain such as `github.example.com` is kept; only bare aliases collapse.
    if (host === hostname || (!host.includes(".") && host.startsWith(prefix))) return hostname;
  }
  return host;
}

function cleanPath(path: string): string {
  return path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
}

function localKey(input: string): string {
  const segments = input
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[\\/]/);
  const base = segments[segments.length - 1] ?? "";
  return `local:${base || "unknown"}`;
}

/**
 * Normalizes a git remote URL (or a local path) into a stable repository key such as
 * `github.com/niway-dev/notekeeper`. Anything that is not a recognizable remote
 * falls back to `local:<basename>`.
 */
export function normalizeRepoKey(remoteUrlOrPath: string): string {
  const input = remoteUrlOrPath.trim();
  if (input === "") return "local:unknown";

  // scp-like SSH: user@host:owner/repo(.git)
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(input);
  if (scp && !/^[a-zA-Z]:[\\/]/.test(input)) {
    const path = cleanPath(scp[2] ?? "");
    if (path.includes("/")) return `${normalizeHost(scp[1] ?? "")}/${path}`;
    return localKey(input);
  }

  // URL form: https://, http://, ssh://, git://
  const url = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(input);
  if (url) {
    const path = cleanPath(url[2] ?? "");
    if (path.includes("/")) return `${normalizeHost(url[1] ?? "")}/${path}`;
  }

  return localKey(input);
}
