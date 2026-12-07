import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FOLDERS,
  isWorkspaceId,
  mergeFolders,
  parseArgs,
  parseDotenvEntries,
  pull,
  resolveApp,
  tagFor,
  type RunResult,
  type Runner,
} from "./env-pull";

// Every value below is fake.
const FAKE: Record<string, string> = {
  "/public": "APP_URL='http://localhost:3000'\nLOG_LEVEL='debug'\n",
};

const pathOf = (args: string[]) =>
  args.find((arg) => arg.startsWith("--path="))?.slice("--path=".length) ?? "";

function runnerFor(outputs: Record<string, string | RunResult>): Runner {
  return (args) => {
    const out = outputs[pathOf(args)] ?? "";
    if (typeof out !== "string") return out;
    return { exitCode: 0, stdout: out, stderr: "" };
  };
}

let dir: string;
let logs: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "env-pull-"));
  logs = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const base = () => ({
  appDir: dir,
  appLabel: "apps/example",
  repoRoot: dir,
  tag: "my-project-example",
  workspaceId: "f71a2f34-0000-4000-8000-000000000000",
  required: ["APP_URL"],
  env: "dev",
  log: (line: string) => logs.push(line),
  sleep: () => {},
  hasCli: () => true,
});

describe("parseArgs", () => {
  test("defaults to dev and no app", () => {
    expect(parseArgs([])).toEqual({ env: "dev", app: undefined });
  });
  test("accepts --env=dev, --env dev, --app=x and --app x", () => {
    expect(parseArgs(["--env=dev"])).toEqual({ env: "dev", app: undefined });
    expect(parseArgs(["--env", "dev"])).toEqual({ env: "dev", app: undefined });
    expect(parseArgs(["--app=apps/web-hono"])).toEqual({ env: "dev", app: "apps/web-hono" });
    expect(parseArgs(["--app", "apps/web-hono"])).toEqual({ env: "dev", app: "apps/web-hono" });
  });
  test("refuses prod with a clear message", () => {
    const result = parseArgs(["--env=prod"]);
    expect("error" in result && result.error).toContain("never written to a laptop file");
  });
  test("refuses unknown flags", () => {
    expect("error" in parseArgs(["--wat"])).toBe(true);
  });
});

describe("resolveApp and tagFor", () => {
  const layout = (names: string[]) => {
    for (const name of names) {
      mkdirSync(join(dir, "apps", name), { recursive: true });
      writeFileSync(join(dir, "apps", name, ".env.example"), "A=\n");
    }
  };
  test("picks the only app that has an .env.example", () => {
    layout(["web-hono"]);
    mkdirSync(join(dir, "apps", "docs"), { recursive: true });
    expect(resolveApp(dir, undefined)).toEqual({
      label: "apps/web-hono",
      dir: join(dir, "apps/web-hono"),
    });
  });
  test("finds an app that has .env.schema instead of .env.example", () => {
    mkdirSync(join(dir, "apps", "server-hono"), { recursive: true });
    writeFileSync(join(dir, "apps", "server-hono", ".env.schema"), "A=\n");
    expect(resolveApp(dir, undefined)).toEqual({
      label: "apps/server-hono",
      dir: join(dir, "apps/server-hono"),
    });
  });
  test("asks for --app when several apps qualify", () => {
    layout(["web-hono", "server-hono"]);
    const result = resolveApp(dir, undefined);
    expect("error" in result && result.error).toContain("--app");
    expect("error" in result && result.error).toContain("apps/server-hono");
  });
  test("refuses an app outside apps/ or without an example file", () => {
    layout(["web-hono"]);
    expect("error" in resolveApp(dir, "../elsewhere")).toBe(true);
    expect("error" in resolveApp(dir, "apps/missing")).toBe(true);
  });
  test("the tag is the project name plus the app folder name", () => {
    expect(tagFor("@my-project/root", "apps/web-hono")).toBe("my-project-web-hono");
    expect(tagFor("notekeeper", "apps/web-hono")).toBe("notekeeper-web-hono");
  });
  test("a placeholder workspace id is not a workspace id", () => {
    expect(isWorkspaceId("<infisical-project-id>")).toBe(false);
    expect(isWorkspaceId("")).toBe(false);
    expect(isWorkspaceId("f71a2f34-c4e6-4ae2-b8e3-dccdff2153b7")).toBe(true);
  });
});

describe("parseDotenvEntries", () => {
  test("keeps names and raw lines, joins a multi-line value to its entry", () => {
    const entries = parseDotenvEntries("A='1'\nB='line1\nline2'\nC=3\n");
    expect(entries.map((e) => e.name)).toEqual(["A", "B", "C"]);
    expect(entries[1]?.raw).toBe("B='line1\nline2'");
  });
});

describe("mergeFolders", () => {
  test("reports a key that appears in two folders", () => {
    const merged = mergeFolders([
      { folder: "/public", text: "A='1'\n" },
      { folder: "/auth", text: "A='2'\nB='3'\n" },
    ]);
    expect(merged.duplicates).toEqual([{ name: "A", folders: ["/public", "/auth"] }]);
  });
});

describe("pull", () => {
  test("asks for every folder with the app tag, from the one constant list", () => {
    const calls: string[][] = [];
    pull({
      ...base(),
      run: (args) => {
        calls.push(args);
        return runnerFor(FAKE)(args);
      },
    });
    expect(calls.map(pathOf)).toEqual([...FOLDERS]);
    expect(calls[0]).toEqual([
      "export",
      "--env=dev",
      "--path=/public",
      "--tags",
      "my-project-example",
      "--format=dotenv",
      "--silent",
    ]);
  });

  test("writes .env with mode 600, prints names and counts only", () => {
    const code = pull({ ...base(), run: runnerFor(FAKE) });
    expect(code).toBe(0);
    const file = join(dir, ".env");
    expect(readFileSync(file, "utf8")).toContain("APP_URL='http://localhost:3000'");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const out = logs.join("\n");
    expect(out).toContain("APP_URL");
    expect(out).toContain("2 variables");
    expect(out).not.toContain("localhost:3000");
    expect(out).not.toContain("debug");
    expect(readdirSync(dir)).toEqual([".env"]);
  });

  test("never touches .env.local", () => {
    writeFileSync(join(dir, ".env.local"), "KEEP='me'\n");
    pull({ ...base(), run: runnerFor(FAKE) });
    expect(readFileSync(join(dir, ".env.local"), "utf8")).toBe("KEEP='me'\n");
  });

  test("warns by name when .env.local also sets a pulled key, since it wins", () => {
    writeFileSync(join(dir, ".env.local"), "APP_URL='http://stale-secret.test'\nOTHER='x'\n");
    const code = pull({ ...base(), run: runnerFor(FAKE) });
    expect(code).toBe(0);
    const out = logs.join("\n");
    expect(out).toContain("APP_URL");
    expect(out).toContain(".env.local");
    expect(out).toContain("wins");
    expect(out).not.toContain("stale-secret");
  });

  test("a folder with no matching secrets is reported, not an error", () => {
    const code = pull({ ...base(), run: runnerFor(FAKE) });
    expect(code).toBe(0);
    expect(logs.join("\n")).toContain("/auth");
    expect(logs.join("\n")).toContain("no secrets matched");
  });

  test("a folder that does not exist in Infisical yet is skipped, without retries", () => {
    let calls = 0;
    const missing: RunResult = {
      exitCode: 1,
      stdout: "",
      stderr: "Response Code: 404 Not Found\nMessage: Folder with path '/cloudflare' not found",
    };
    const code = pull({
      ...base(),
      run: (args) => {
        calls += 1;
        return runnerFor({ ...FAKE, "/cloudflare": missing })(args);
      },
    });
    expect(code).toBe(0);
    expect(calls).toBe(FOLDERS.length);
    expect(logs.join("\n")).toContain("folder not found in Infisical");
  });

  test("fails and leaves the old file when nothing matched at all", () => {
    writeFileSync(join(dir, ".env"), "OLD='1'\n");
    const code = pull({ ...base(), run: runnerFor({}) });
    expect(code).toBe(1);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("OLD='1'\n");
    expect(logs.join("\n")).toContain("my-project-example");
  });

  test("a missing required key fails and leaves the old file", () => {
    writeFileSync(join(dir, ".env"), "OLD='1'\n");
    const code = pull({ ...base(), run: runnerFor({ "/public": "LOG_LEVEL='debug'\n" }) });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("APP_URL");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("OLD='1'\n");
  });

  test("rejects a key present in two folders without printing values", () => {
    const code = pull({
      ...base(),
      run: runnerFor({ ...FAKE, "/auth": "APP_URL='http://other-secret.test'\n" }),
    });
    expect(code).toBe(1);
    const out = logs.join("\n");
    expect(out).toContain("APP_URL");
    expect(out).toContain("/public");
    expect(out).toContain("/auth");
    expect(out).not.toContain("other-secret");
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  test("a CLI failure leaves the old file and no temp file behind", () => {
    writeFileSync(join(dir, ".env"), "OLD='1'\n");
    const code = pull({
      ...base(),
      run: runnerFor({ ...FAKE, "/auth": { exitCode: 1, stdout: "", stderr: "boom" } }),
    });
    expect(code).toBe(1);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("OLD='1'\n");
    expect(readdirSync(dir).sort()).toEqual([".env"]);
  });

  test("retries a transient failure", () => {
    let calls = 0;
    const run: Runner = (args) => {
      calls += 1;
      if (calls === 1) return { exitCode: 1, stdout: "", stderr: "EOF" };
      return runnerFor(FAKE)(args);
    };
    expect(pull({ ...base(), run })).toBe(0);
  });

  test("tells the developer how to install the CLI, and does not install it", () => {
    const code = pull({ ...base(), hasCli: () => false, run: runnerFor(FAKE) });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("brew install infisical");
    expect(logs.join("\n")).toContain("infisical login");
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  test("tells the developer to log in when the session is missing", () => {
    const code = pull({
      ...base(),
      run: () => ({ exitCode: 1, stdout: "", stderr: "You are not logged in. Run login" }),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("infisical login");
  });

  test("fails with a clear message while .infisical.json still holds the placeholder", () => {
    const code = pull({ ...base(), workspaceId: "<infisical-project-id>", run: runnerFor(FAKE) });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain(".infisical.json");
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  test("refuses any environment other than dev", () => {
    const code = pull({ ...base(), env: "prod", run: runnerFor(FAKE) });
    expect(code).toBe(1);
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });
});
