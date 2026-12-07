/// <reference types="@types/bun" />
/**
 * Structural tests for the customizer.
 *
 * For each pattern we copy the current working tree into a temp dir, run the
 * customizer non-interactively with `--skip-verify` (so no install/build — this
 * stays fast), and assert the mechanical promises hold:
 *
 *   - the customizer exits 0,
 *   - exactly the expected app directories survive,
 *   - no `@notekeeper` scope leaks past the rename,
 *   - the root package.json scope is renamed,
 *   - the generated CI points at the pattern's app directory.
 *
 * The expectations here are an INDEPENDENT oracle (hardcoded), not derived from
 * the customizer's own PATTERNS map, so a wrong edit to that map fails a test.
 *
 * The heavier "does the result actually build?" check runs per-pattern in the
 * `customizer-test.yml` workflow, which runs the customizer for real.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const SCOPE = "@notekeeper";

// Every top-level app the pristine template ships. Anything not "kept" by a
// case must be gone after customization.
const ALL_APPS = [
  "apps/web-elysia",
  "apps/server-elysia",
  "apps/web-hono",
  "apps/server-hono",
  "apps/fullstack-fn-only",
  "apps/fullstack-fn-and-convex",
  "apps/mobile",
  "apps/mobile-convex",
  "apps/documentation",
  "apps/desktop-electron",
  "apps/desktop-tauri",
];

type DesktopRuntime = "electron" | "tauri";

// What each desktop app owns outside its own directory. Hardcoded on purpose:
// this is the independent oracle, not the customizer's DESKTOP_APPS map.
const DESKTOP: Record<DesktopRuntime, { app: string; scripts: string[]; workflows: string[] }> = {
  electron: {
    app: "apps/desktop-electron",
    scripts: ["dev:desktop-electron", "test:desktop-electron"],
    workflows: [
      ".github/workflows/ci-desktop-electron.yml",
      ".github/workflows/release-desktop-electron.yml",
    ],
  },
  tauri: {
    app: "apps/desktop-tauri",
    scripts: ["dev:desktop-tauri", "test:desktop-tauri", "bundle:desktop-tauri"],
    workflows: [
      ".github/workflows/ci-desktop-tauri.yml",
      ".github/workflows/release-desktop-tauri.yml",
    ],
  },
};

interface Case {
  pattern: string;
  mobile: boolean;
  docs: boolean;
  /** The desktop runtime to keep, or `null` for none. */
  desktop: DesktopRuntime | null;
  /** App dirs expected to survive (independent of the customizer's own config). */
  keep: string[];
  /** The app dir the generated CI should build. */
  ciApp: string;
}

const CASES: Case[] = [
  {
    pattern: "client-server-hono",
    mobile: true,
    docs: true,
    desktop: null,
    keep: ["apps/web-hono", "apps/server-hono", "apps/mobile", "apps/documentation"],
    ciApp: "apps/web-hono",
  },
  {
    pattern: "client-server-elysia",
    mobile: false,
    docs: false,
    desktop: null,
    keep: ["apps/web-elysia", "apps/server-elysia"],
    ciApp: "apps/web-elysia",
  },
  {
    pattern: "server-only-hono",
    mobile: false,
    docs: false,
    desktop: null,
    keep: ["apps/server-hono"],
    ciApp: "apps/server-hono",
  },
  {
    pattern: "fullstack-fn-only",
    mobile: true,
    docs: false,
    desktop: null,
    keep: ["apps/fullstack-fn-only", "apps/mobile"],
    ciApp: "apps/fullstack-fn-only",
  },
  {
    pattern: "fullstack-fn-and-convex",
    mobile: true,
    docs: false,
    desktop: null,
    // This pattern pairs with mobile-convex, not the plain mobile app.
    keep: ["apps/fullstack-fn-and-convex", "apps/mobile-convex"],
    ciApp: "apps/fullstack-fn-and-convex",
  },
  {
    // The desktop app as an optional add-on to a web pattern: it must coexist
    // with the web/server apps and rescue the i18n + tokens packages.
    pattern: "client-server-hono",
    mobile: false,
    docs: false,
    desktop: "electron",
    keep: ["apps/web-hono", "apps/server-hono", "apps/desktop-electron"],
    ciApp: "apps/web-hono",
  },
  {
    pattern: "client-server-hono",
    mobile: false,
    docs: false,
    desktop: "tauri",
    keep: ["apps/web-hono", "apps/server-hono", "apps/desktop-tauri"],
    ciApp: "apps/web-hono",
  },
  {
    // Backend-only drops the frontend catalog (vite, the React plugin); a kept
    // desktop app still needs those entries.
    pattern: "server-only-hono",
    mobile: false,
    docs: false,
    desktop: "tauri",
    keep: ["apps/server-hono", "apps/desktop-tauri"],
    ciApp: "apps/server-hono",
  },
  {
    // The desktop-only pattern: no server, no web client, no infra-*.
    pattern: "desktop-local-first",
    mobile: false,
    docs: false,
    desktop: "electron",
    keep: ["apps/desktop-electron"],
    ciApp: "apps/desktop-electron",
  },
  {
    pattern: "desktop-local-first",
    mobile: false,
    docs: false,
    desktop: "tauri",
    keep: ["apps/desktop-tauri"],
    ciApp: "apps/desktop-tauri",
  },
];

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

/** Copy the current working tree (tracked files) into a fresh temp dir. */
function materialize(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "customize-test-"));
  tmpDirs.push(dir);

  const ls = Bun.spawnSync(["git", "-C", ROOT, "ls-files"], { stdout: "pipe" });
  const files = ls.stdout.toString().trim().split("\n").filter(Boolean);

  for (const rel of files) {
    const src = path.join(ROOT, rel);
    if (!existsSync(src)) continue; // deleted-but-tracked file mid-edit
    const dest = path.join(dir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    cpSync(src, dest);
  }
  return dir;
}

/** All file contents in `dir`, excluding installer/VCS noise. */
function allFiles(dir: string): string[] {
  const out: string[] = [];
  // bun.lock is tracked but the rename step leaves it alone (it is regenerated by
  // `bun install`, which --skip-verify skips), so it still holds the old scope.
  const skip = new Set([
    "node_modules",
    ".git",
    ".turbo",
    "dist",
    ".output",
    "bun.lock",
    "bun.lockb",
  ]);
  const walk = (d: string) => {
    for (const entry of require("node:fs").readdirSync(d, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dir);
  return out;
}

describe("customizer produces a clean project per pattern", () => {
  for (const c of CASES) {
    const extras = [c.mobile && "+mobile", c.docs && "+docs", c.desktop && `+${c.desktop}`];
    test([c.pattern, ...extras.filter(Boolean)].join(" "), () => {
      const dir = materialize();

      const args = [
        "scripts/customize.ts",
        "--pattern",
        c.pattern,
        c.mobile ? "--mobile" : "--no-mobile",
        c.docs ? "--docs" : "--no-docs",
        c.desktop ? `--desktop=${c.desktop}` : "--no-desktop",
        "--name",
        "testscope",
        "--yes",
        "--skip-verify",
      ];
      const proc = Bun.spawnSync(["bun", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });

      // 1. Exit 0.
      expect(proc.exitCode, proc.stderr.toString() || proc.stdout.toString()).toBe(0);

      // 2. Exactly the expected apps survive.
      for (const app of c.keep) {
        expect(existsSync(path.join(dir, app)), `expected ${app} to be kept`).toBe(true);
      }
      for (const app of ALL_APPS) {
        if (c.keep.includes(app)) continue;
        expect(existsSync(path.join(dir, app)), `expected ${app} to be removed`).toBe(false);
      }

      // 3. No leftover @notekeeper scope anywhere.
      const offenders = allFiles(dir).filter((f) => {
        try {
          return readFileSync(f, "utf-8").includes(SCOPE);
        } catch {
          return false;
        }
      });
      expect(offenders.map((f) => path.relative(dir, f))).toEqual([]);

      // 4. Root package.json renamed to the new scope.
      const rootPkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf-8"));
      expect(rootPkg.name).toBe("testscope");

      // 5. Generated CI builds this pattern's app.
      const ci = readFileSync(path.join(dir, ".github/workflows/pr-validation.yml"), "utf-8");
      expect(ci).toContain(`working-directory: ${c.ciApp}`);

      // 6. The regenerated architecture doc references no deleted app. Match the
      // path as a whole token so "apps/mobile" does not flag "apps/mobile-convex".
      const arch = readFileSync(path.join(dir, ".claude/architecture.md"), "utf-8");
      for (const app of ALL_APPS) {
        if (c.keep.includes(app)) continue;
        const asToken = new RegExp(`${app.replace("/", "\\/")}(?![\\w-])`);
        expect(asToken.test(arch), `architecture.md still references ${app}`).toBe(false);
      }

      // 7. Dropping mobile must also strip @better-auth/expo from a kept server
      // app — its catalog entry is gone, so a leftover reference breaks install.
      if (!c.mobile) {
        const serverApp = c.keep.find((a) => a.startsWith("apps/server"));
        if (serverApp) {
          for (const rel of ["package.json", "src/lib/auth.ts"]) {
            const contents = readFileSync(path.join(dir, serverApp, rel), "utf-8");
            expect(
              contents,
              `${serverApp}/${rel} still references @better-auth/expo`,
            ).not.toContain("@better-auth/expo");
          }
        }
      }

      // 8. `test:web` filters the web-ui package, so it must survive iff web-ui
      // does — the backend-only pattern drops both.
      const keepsWebUi = existsSync(path.join(dir, "packages/web-ui"));
      expect(Boolean(rootPkg.scripts?.["test:web"]), "test:web vs web-ui presence").toBe(
        keepsWebUi,
      );

      // 9. The integration scripts target the Hono API app, so they survive iff
      // apps/server-hono does.
      const keepsServerHono = existsSync(path.join(dir, "apps/server-hono"));
      expect(
        Boolean(rootPkg.scripts?.["test:integration"]),
        "test:integration vs server-hono presence",
      ).toBe(keepsServerHono);

      // 9b. The db scripts resolve DATABASE_URL through Varlock from the kept
      // data app, exactly as the app does (dotenv files, then process env). The
      // desktop-only pattern has no infra-db, so it has no db scripts at all.
      const dbApp = c.keep.find((a) => /^apps\/(server|fullstack)-/.test(a));
      for (const key of ["db:push", "db:studio", "db:generate", "db:migrate"]) {
        const script = rootPkg.scripts?.[key];
        if (c.pattern === "desktop-local-first") {
          expect(script, `${key} on desktop`).toBeUndefined();
          continue;
        }
        expect(script, key).toStartWith(`varlock run --path ${dbApp}/ `);
        expect(script, `${key} still uses dotenvx`).not.toContain("dotenvx");
      }
      expect(
        Boolean(rootPkg.devDependencies?.varlock),
        "root varlock devDependency vs desktop-only",
      ).toBe(c.pattern !== "desktop-local-first");

      // 10. The desktop apps are the only consumers of i18n and tokens, so those
      // packages survive exactly when one does — otherwise they are weeds. The
      // backend-only pattern is the documented exception: it keeps i18n for
      // localized email and push copy.
      const keepsDesktop = c.desktop !== null;
      expect(existsSync(path.join(dir, "packages/tokens")), "tokens vs desktop").toBe(keepsDesktop);
      if (c.pattern !== "server-only-hono") {
        expect(existsSync(path.join(dir, "packages/i18n")), "i18n vs desktop").toBe(keepsDesktop);
      }

      for (const runtime of Object.keys(DESKTOP) as DesktopRuntime[]) {
        const kept = c.desktop === runtime;
        const { scripts, workflows } = DESKTOP[runtime];

        // 11. Each desktop app's scripts filter that app; a leftover filter
        // matching nothing makes turbo fail.
        for (const script of scripts) {
          expect(Boolean(rootPkg.scripts?.[script]), `${script} vs ${runtime} presence`).toBe(kept);
        }

        // 12. The desktop workflows are committed files, not generated ones, so
        // they have to be deleted by hand when their app goes.
        for (const workflow of workflows) {
          expect(existsSync(path.join(dir, workflow)), `${workflow} vs ${runtime} presence`).toBe(
            kept,
          );
        }
      }

      // 12g. Template-maintenance skills go with the customizer they describe.
      for (const skill of ["customize-template", "extending-the-template"]) {
        expect(existsSync(path.join(dir, ".claude/skills", skill)), `${skill} skill`).toBe(false);
      }

      // 12a. No lifecycle scripts: `bun install` must not download or compile
      // anything (hub: desktop/native-dependencies.md).
      expect(rootPkg.scripts?.postinstall, "root postinstall").toBeUndefined();

      // 12c. The Tauri pre-push job survives exactly when the app does — otherwise
      // every push would run a script that no longer exists.
      const hooks = readFileSync(path.join(dir, "lefthook.yml"), "utf-8");
      expect(hooks.includes("verify:rust"), "lefthook verify-rust vs tauri").toBe(
        c.desktop === "tauri",
      );
      expect(hooks, "pre-push runs verify").toContain("bun run verify");

      // 12d. No cache key is minted per commit (hub: actions-cache-lifecycle.md), and
      // the generated PR check restores the install and turbo caches.
      const workflowsDir = path.join(dir, ".github/workflows");
      for (const file of require("node:fs").readdirSync(workflowsDir)) {
        const body = readFileSync(path.join(workflowsDir, file), "utf-8");
        expect(/key:.*github\.sha/.test(body), `${file} keys a cache on github.sha`).toBe(false);
      }
      expect(ci, "pr-validation caches bun").toContain("~/.bun/install/cache");
      expect(ci, "pr-validation caches turbo").toContain("path: .turbo");

      // 12f. Nothing runs on pull requests (hub: release-gated-verification.md) — the
      // pre-push `verify` is the gate for a single-owner repository.
      for (const file of require("node:fs").readdirSync(workflowsDir)) {
        const body = readFileSync(path.join(workflowsDir, file), "utf-8");
        expect(/^\s+pull_request:/m.test(body), `${file} runs on pull_request`).toBe(false);
      }

      // 12e. Every kept release workflow is gated by a verify job (hub R1).
      for (const file of require("node:fs").readdirSync(workflowsDir)) {
        if (!file.startsWith("release-")) continue;
        const body = readFileSync(path.join(workflowsDir, file), "utf-8");
        expect(body, `${file} has no needs: verify`).toContain("needs: verify");
      }

      // 12b. A kept desktop app keeps every catalog entry it references, even
      // when the pattern would otherwise drop it (backend-only drops vite).
      if (c.desktop) {
        const appPkg = JSON.parse(
          readFileSync(path.join(dir, DESKTOP[c.desktop].app, "package.json"), "utf-8"),
        );
        const deps = { ...appPkg.dependencies, ...appPkg.devDependencies } as Record<
          string,
          string
        >;
        for (const [name, version] of Object.entries(deps)) {
          if (!version.startsWith("catalog:")) continue;
          expect(rootPkg.workspaces.catalog[name], `catalog entry ${name}`).toBeDefined();
        }
      }

      // 13. A pattern with nothing to deploy to a Worker must not ship a
      // Cloudflare deploy workflow.
      const deployPath = path.join(dir, ".github/workflows/deploy-production.yml");
      expect(existsSync(deployPath), "deploy-production.yml vs deployable pattern").toBe(
        c.pattern !== "desktop-local-first",
      );

      // 13b. Deploys go through `varlock-wrangler deploy` (the app's `deploy` script),
      // the only path that uploads the __VARLOCK_ENV secret. wrangler-action's
      // `secrets:` list would skip it, so the Worker would have no resolved env.
      if (c.pattern !== "desktop-local-first") {
        const deploy = readFileSync(deployPath, "utf-8");
        expect(deploy, "deploy workflow vs wrangler-action").not.toContain("wrangler-action");
        const deployRuns = deploy.split("run: bun run deploy").length - 1;
        const deployedApps = c.keep.filter((a) => existsSync(path.join(dir, a, "wrangler.jsonc")));
        expect(deployRuns, "bun run deploy steps").toBe(deployedApps.length);
        for (const app of deployedApps) {
          const pkg = JSON.parse(readFileSync(path.join(dir, app, "package.json"), "utf-8"));
          expect(pkg.scripts.deploy, `${app} deploy script`).toBe("varlock-wrangler deploy");
          expect(pkg.devDependencies?.wrangler, `${app} wrangler devDependency`).toBeDefined();
          expect(deploy, `${app} deploy step`).toContain(`working-directory: ${app}`);
        }
      }

      // 14. The Zod env package is gone from the template, so no pattern may
      // recreate it or reference it, and no generated text may point at the old
      // example files the schemas replaced.
      expect(existsSync(path.join(dir, "packages/infra-env")), "packages/infra-env").toBe(false);
      // The ADR and spec that record the removal name it, so they are exempt, as is
      // this file (it holds the needle) and the TASKS.md work log.
      const infraEnvRefs = allFiles(dir).filter((f) => {
        const rel = path.relative(dir, f);
        if (rel.startsWith("docs/adr/") || rel.startsWith("docs/specs/")) return false;
        if (rel === "scripts/customize.test.ts" || rel === "TASKS.md") return false;
        try {
          return readFileSync(f, "utf-8").includes("infra-env");
        } catch {
          return false;
        }
      });
      expect(infraEnvRefs.map((f) => path.relative(dir, f))).toEqual([]);
      const readme = readFileSync(path.join(dir, "README.md"), "utf-8");
      expect(readme, "README still tells the user to copy .env.example").not.toContain(
        ".env.example ->",
      );

      // 15. A kept Cloudflare app keeps its Varlock schema and generated types,
      // and every `catalog:` dependency of a kept app still resolves (a Varlock
      // entry removed while an app needs it breaks `bun install`).
      for (const app of c.keep) {
        const pkgPath = path.join(dir, app, "package.json");
        if (!existsSync(pkgPath)) continue;
        const appPkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
        const usesVarlock = Boolean(appPkg.dependencies?.varlock);
        if (usesVarlock) {
          expect(existsSync(path.join(dir, app, ".env.schema")), `${app} .env.schema`).toBe(true);
          expect(
            existsSync(path.join(dir, app, "src/env.generated.ts")),
            `${app} src/env.generated.ts`,
          ).toBe(true);
        }
        const appDeps = { ...appPkg.dependencies, ...appPkg.devDependencies } as Record<
          string,
          string
        >;
        for (const [name, version] of Object.entries(appDeps)) {
          if (!version.startsWith("catalog:")) continue;
          expect(rootPkg.workspaces.catalog[name], `${app} catalog entry ${name}`).toBeDefined();
        }
      }
      // The desktop-only pattern has no Cloudflare app, so Varlock leaves the catalog.
      if (c.pattern === "desktop-local-first") {
        expect(rootPkg.workspaces.catalog.varlock, "varlock catalog entry").toBeUndefined();
        expect(
          rootPkg.workspaces.catalog["@varlock/cloudflare-integration"],
          "cloudflare-integration catalog entry",
        ).toBeUndefined();
      }
    }, 60_000);
  }
});
