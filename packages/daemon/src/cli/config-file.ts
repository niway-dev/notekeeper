import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

export const CliConfigSchema = z.object({
  convexUrl: z.string().min(1),
  convexSiteUrl: z.string().min(1),
  token: z.string().min(1),
  machineId: z.string().min(1),
  extractor: z.literal("claude-cli").default("claude-cli"),
  cadence: z
    .object({
      idleMs: z.number().int().positive().optional(),
      turnCeiling: z.number().int().positive().optional(),
      cooldownMs: z.number().int().nonnegative().optional(),
      maxConcurrent: z.number().int().positive().optional(),
      initialLookbackDays: z.number().int().nonnegative().optional(),
    })
    .default({}),
});

export type CliConfig = z.infer<typeof CliConfigSchema>;

/** `${XDG_CONFIG_HOME ?? ~/.config}/notekeeper/config.json`. */
export function resolveConfigPath(env: Record<string, string | undefined> = process.env): string {
  const configHome = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(configHome, "notekeeper", "config.json");
}

/** Returns null when the file does not exist; throws a readable error when it is invalid. */
export function readConfigFile(path: string): CliConfig | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const parsed = CliConfigSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(`Invalid config at ${path}: ${parsed.error.message}. Run \`notekeeper init\`.`);
  }
  return parsed.data;
}

/** Writes the config with mode 0600 (it holds the sync token), also when the file already existed. */
export function writeConfigFile(path: string, config: CliConfig): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** 32 random bytes as 64 hex characters. */
export function generateToken(random: (size: number) => Buffer = randomBytes): string {
  return random(32).toString("hex");
}

/** Keeps the first and last 4 characters; short values are fully masked. */
export function maskToken(token: string): string {
  if (token.length <= 12) return "*".repeat(token.length);
  return `${token.slice(0, 4)}${"*".repeat(8)}${token.slice(-4)}`;
}

/** `notekeeper://connect/<base64url JSON>`: the Web App's one-click connection string. */
export function buildConnectionString(config: CliConfig, options: { showToken: boolean }): string {
  const payload = {
    convexUrl: config.convexUrl,
    convexSiteUrl: config.convexSiteUrl,
    token: options.showToken ? config.token : maskToken(config.token),
  };
  return `notekeeper://connect/${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
}

/** `https://x.convex.cloud` -> `https://x.convex.site`; null when it does not match. */
export function deriveSiteUrl(convexUrl: string): string | null {
  return /\.convex\.cloud\/?$/.test(convexUrl)
    ? convexUrl.replace(/\.convex\.cloud\/?$/, ".convex.site")
    : null;
}
