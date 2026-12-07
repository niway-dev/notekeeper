import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { check, findSchemaApps, GENERATED_FILE, type Runner } from "./env-check";

let root: string;
let lines: string[];

const log = (line: string) => lines.push(line);

function makeApp(name: string, opts: { schema?: boolean; generated?: string } = {}) {
  const dir = join(root, "apps", name);
  mkdirSync(join(dir, "src"), { recursive: true });
  if (opts.schema !== false) writeFileSync(join(dir, ".env.schema"), "# schema\n");
  if (opts.generated !== undefined) writeFileSync(join(dir, GENERATED_FILE), opts.generated);
  return dir;
}

/** A runner that "generates" the given content into the app it is called for. */
function generating(content: string, exitCode = 0): Runner {
  return (_cmd, cwd) => {
    if (exitCode === 0) writeFileSync(join(cwd, GENERATED_FILE), content);
    return { exitCode, stdout: "", stderr: exitCode === 0 ? "" : "boom" };
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "env-check-"));
  lines = [];
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("findSchemaApps", () => {
  test("lists only apps with a .env.schema, sorted", () => {
    makeApp("web-b");
    makeApp("mobile", { schema: false });
    makeApp("server-a");
    expect(findSchemaApps(root)).toEqual(["server-a", "web-b"]);
  });

  test("returns nothing without an apps folder", () => {
    expect(findSchemaApps(root)).toEqual([]);
  });
});

describe("check", () => {
  test("passes when the generated file matches and is tracked", () => {
    makeApp("server-a", { generated: "v1\n" });
    expect(check({ repoRoot: root, run: generating("v1\n"), isTracked: () => true, log })).toBe(0);
  });

  test("fails on a stale file and restores it", () => {
    const dir = makeApp("server-a", { generated: "old\n" });
    const code = check({ repoRoot: root, run: generating("new\n"), isTracked: () => true, log });
    expect(code).toBe(1);
    expect(readFileSync(join(dir, GENERATED_FILE), "utf8")).toBe("old\n");
    expect(lines.join("\n")).toContain("server-a: src/env.generated.ts is stale");
  });

  test("fails when the generated file is missing and leaves the regenerated file in place", () => {
    const dir = makeApp("server-a");
    const code = check({ repoRoot: root, run: generating("new\n"), isTracked: () => true, log });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("server-a: src/env.generated.ts is missing");
    expect(readFileSync(join(dir, GENERATED_FILE), "utf8")).toBe("new\n");
  });

  test("fails when the generated file is current but untracked", () => {
    makeApp("server-a", { generated: "v1\n" });
    const code = check({ repoRoot: root, run: generating("v1\n"), isTracked: () => false, log });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("not tracked by git");
  });

  test("fails and names the app when env:generate itself fails", () => {
    makeApp("server-a", { generated: "v1\n" });
    const code = check({ repoRoot: root, run: generating("", 1), isTracked: () => true, log });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("server-a: env:generate failed");
  });

  test("passes with nothing to check", () => {
    expect(check({ repoRoot: root, run: generating(""), isTracked: () => true, log })).toBe(0);
  });
});
