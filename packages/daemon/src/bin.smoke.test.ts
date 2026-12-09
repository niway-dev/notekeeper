import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

const binPath = fileURLToPath(new URL("../dist/bin.mjs", import.meta.url));
const distDir = fileURLToPath(new URL("../dist/", import.meta.url));

if (!existsSync(binPath)) {
  throw new Error("dist/bin.mjs not found; run 'bun run build --filter=@notekeeper/daemon' first");
}

describe("built dist/bin.mjs", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "nk-bin-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function run(...args: string[]) {
    return spawnSync(process.execPath, [binPath, ...args], {
      cwd: tmpDir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: tmpDir,
        XDG_CONFIG_HOME: tmpDir,
        XDG_STATE_HOME: tmpDir,
        NOTEKEEPER_DB_PATH: join(tmpDir, "nk.sqlite"),
      },
    });
  }

  test("--help exits 0 and prints the usage banner", () => {
    const result = run("--help");
    expect(result.stderr).not.toContain("Cannot find module");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage: notekeeper <command>");
  });

  test("status exits 0 on a fresh database and creates it", () => {
    const result = run("status");
    expect(result.stderr).not.toContain("ENOENT");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("threads:         0");
    expect(existsSync(join(tmpDir, "nk.sqlite"))).toBe(true);
  });

  test("ships the SQL assets next to the bundle", () => {
    expect(existsSync(join(distDir, "schema.sql"))).toBe(true);
    for (const name of ["cursors", "memory", "outbox", "threads", "turns"]) {
      expect(existsSync(join(distDir, "queries", `${name}.sql`))).toBe(true);
    }
  });
});
