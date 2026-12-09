import { execFile } from "node:child_process";

import { normalizeRepoKey } from "@notekeeper/domain/working-memory";

/** Runs `git remote get-url origin` in `cwd`; resolves to the URL or null when unavailable. */
export type GitRemoteSpawner = (cwd: string) => Promise<string | null>;

export const defaultGitRemoteSpawner: GitRemoteSpawner = (cwd) =>
  new Promise((resolve) => {
    execFile(
      "git",
      ["remote", "get-url", "origin"],
      { cwd, timeout: 5_000, windowsHide: true },
      (error, stdout) => {
        const url = String(stdout ?? "").trim();
        resolve(error || url === "" ? null : url);
      },
    );
  });

export interface RepoKeyResolverOptions {
  spawn?: GitRemoteSpawner;
  /** How long a resolved key stays cached per cwd. Default 5 minutes. */
  ttlMs?: number;
  now?: () => number;
}

export interface RepoKeyResolver {
  resolve(cwd: string): Promise<string>;
}

/**
 * Resolves a repo key for a working directory from its `origin` remote, caching per cwd
 * with a TTL so git is not spawned on every pass. Falls back to `local:<basename>`.
 */
export function createRepoKeyResolver(options: RepoKeyResolverOptions = {}): RepoKeyResolver {
  const spawn = options.spawn ?? defaultGitRemoteSpawner;
  const ttlMs = options.ttlMs ?? 5 * 60_000;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { expiresAt: number; value: Promise<string> }>();

  return {
    resolve(cwd) {
      const hit = cache.get(cwd);
      if (hit && hit.expiresAt > now()) return hit.value;
      const value = spawn(cwd)
        .catch(() => null)
        .then((remote) => normalizeRepoKey(remote ?? cwd));
      cache.set(cwd, { expiresAt: now() + ttlMs, value });
      return value;
    },
  };
}
