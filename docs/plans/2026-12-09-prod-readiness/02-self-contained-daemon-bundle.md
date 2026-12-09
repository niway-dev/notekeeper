# 02 — Self-contained daemon bundle and SQL asset packaging

| Field                  | Value                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `02`                                                                                                                                          |
| **Priority**           | `P0`                                                                                                                                          |
| **Wave**               | `Wave 1`                                                                                                                                      |
| **Risk**               | 🟡 Medium                                                                                                                                     |
| **Depends on**         | `None`                                                                                                                                        |
| **Blocks**             | `09`, `11`                                                                                                                                    |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                               |
| **Workers**            | `Sonnet medium` (build config & smoke test) + `Haiku high` (package verification) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `fix/daemon-bundle-and-sql-assets`                                                                                                            |

## Problem & evidence

The built CLI binary (`packages/daemon/dist/bin.mjs`) crashes immediately when executed:

1. **Missing SQL files in `dist/`.** `packages/daemon/src/db/client.ts` loads `./schema.sql` and `./queries/*.sql` via `readFileSync(new URL(..., import.meta.url))`. `packages/daemon/tsdown.config.ts` does not copy SQL files into `dist/`, so running `dist/bin.mjs status` throws `ENOENT` once module resolution succeeds.
2. **Unbundled workspace packages.** `packages/daemon/package.json` depends on `@notekeeper/domain` and `@notekeeper/application` via `workspace:*`, and `tsdown.config.ts` leaves them external. Running `bun packages/daemon/dist/bin.mjs status` fails with `Cannot find module '@notekeeper/domain/working-memory'`.
3. **Unresolved import warning for `bun:sqlite`.** `tsdown` warns on `bun:sqlite` because `external: []` does not list it.

**Verified on HEAD (`6cab5d8`):**

- `packages/daemon/src/db/client.ts:113-128` (`SCHEMA_URL`, `loadQueries`): resolves `./schema.sql` and `./queries/${file}.sql` relative to `import.meta.url`.
- `packages/daemon/tsdown.config.ts:1-25`: sets `external: []`, has no `noExternal` for `@notekeeper/*`, and has no `copy` config for `.sql` files.
- `packages/daemon/package.json:6-26`: `"bin": { "notekeeper": "./dist/bin.mjs" }` and `"files": ["dist", "src"]`.
- `packages/daemon/src/bin.ts:1-4`: begins with `#!/usr/bin/env bun`.
- `node_modules/.bun/tsdown@0.18.4+1fb4c65d43e298b9/node_modules/tsdown/dist/index-BfO1W_C3.d.mts:17-43` and `:637-638`: confirms `tsdown` 0.18.4 supports `copy: CopyEntry[]` (`{ from, to, flatten }`) and `noExternal: Arrayable<string | RegExp>`.

**Concrete failure:** Running `bun packages/daemon/dist/bin.mjs status` fails with `Cannot find module '@notekeeper/domain/working-memory'`; even after resolving modules, `openDb()` throws `ENOENT: no such file or directory, open '.../packages/daemon/dist/schema.sql'`.

## Objective & scope

**Goal:** Make `packages/daemon/dist/bin.mjs` self-contained for internal workspace packages and SQL assets so running the built CLI binary works cleanly from any directory with zero `tsdown` warnings, verified by an automated smoke test.

**In scope:**

- Update `packages/daemon/tsdown.config.ts` to set `external: ["bun:sqlite"]`, `noExternal: [/^@notekeeper\//]`, and explicit `copy` entries (`flatten: true`) for `src/db/schema.sql` and `src/db/queries/*.sql`.
- Add `packages/daemon/src/bin.smoke.test.ts` spawning `process.execPath` on `dist/bin.mjs --help` and `dist/bin.mjs status` in an isolated temp directory with isolated `HOME`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, and `NOTEKEEPER_DB_PATH`.
- Add `"test:bin": "bun test src/bin.smoke.test.ts"` to `packages/daemon/package.json` `scripts`.

**Out of scope:**

- Compiling OS-specific standalone executables with `bun build --compile` (deferred until post-v0.1 dogfooding; tracked in `## Decisions`).
- Rewriting `.sql` files as TypeScript strings.

## Solution design

### Files to touch

| Action | Path                                    | Responsibility                                                                                      |
| ------ | --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Modify | `packages/daemon/tsdown.config.ts`      | Set `external: ["bun:sqlite"]`, `noExternal: [/^@notekeeper\//]`, and `copy` SQL files into `dist/` |
| Modify | `packages/daemon/package.json`          | Add `test:bin` script                                                                               |
| Create | `packages/daemon/src/bin.smoke.test.ts` | Subprocess smoke test running built `dist/bin.mjs --help` and `status`                              |

### Contracts, interfaces and options

```ts
// packages/daemon/tsdown.config.ts
import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    bin: "src/bin.ts",
  },
  exports: {
    devExports: true,
    customExports(exports) {
      delete exports["./bin"];
      return exports;
    },
  },
  format: ["esm"],
  outDir: "dist",
  clean: true,
  sourcemap: true,
  dts: true,
  external: ["bun:sqlite"],
  noExternal: [/^@notekeeper\//],
  copy: [
    { from: "src/db/schema.sql", to: "dist", flatten: true },
    { from: "src/db/queries/*.sql", to: "dist/queries", flatten: true },
  ],
  target: "es2022",
  treeshake: true,
  minify: false,
});
```

- `packages/daemon/src/bin.smoke.test.ts` contract:
  - Resolves `binPath = fileURLToPath(new URL("../dist/bin.mjs", import.meta.url))`.
  - If `!existsSync(binPath)`, throws `new Error("dist/bin.mjs not found; run 'bun run build --filter=@notekeeper/daemon' first")`.
  - Uses `node:` specifiers (`node:child_process`, `node:fs`, `node:os`, `node:path`, `node:url`) matching `oxlint` rules, creating `tmpDir = mkdtempSync(join(tmpdir(), "nk-bin-"))` and cleaning up with `rmSync(tmpDir, { recursive: true, force: true })` in `afterEach`.
  - Invokes `spawnSync(process.execPath, [binPath, ...args], { cwd: tmpDir, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: tmpDir, XDG_CONFIG_HOME: tmpDir, XDG_STATE_HOME: tmpDir, NOTEKEEPER_DB_PATH: join(tmpDir, "nk.sqlite") } })`.
  - Asserts `--help` exits `0` and stdout contains `"Usage: notekeeper <command>"`.
  - Asserts `status` exits `0`, stdout contains `"threads:         0"`, and `join(tmpDir, "nk.sqlite")` exists on disk.
  - Asserts `dist/schema.sql` and all 5 `dist/queries/{cursors,memory,outbox,threads,turns}.sql` files exist.

### Edge cases

| Case                                                                | Expected behavior                                                                                                                   |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `bin.smoke.test.ts` run before `dist/bin.mjs` is built              | Fails loudly with `"dist/bin.mjs not found; run 'bun run build --filter=@notekeeper/daemon' first"`                                 |
| `dist/bin.mjs status` run from `/tmp/...` with clean `HOME`/`XDG_*` | Never reads host `~/.config/notekeeper` or `~/.local/state/notekeeper`; creates `nk.sqlite`, exits `0`, prints `threads:         0` |
| `tsdown` runs with `clean: true`                                    | `dist/schema.sql` and all 5 `dist/queries/*.sql` files are recreated after clean with zero `[UNRESOLVED_IMPORT]` warnings           |

### Existing code to reuse

- `packages/daemon/src/db/client.ts:113-128` (`SCHEMA_URL`, `QUERY_FILES`): already resolves `./schema.sql` and `./queries/${file}.sql` relative to `import.meta.url`.
- `packages/daemon/src/cli/status.ts:33-43` (`formatStatus`): exact stdout lines (`threads:         0`, etc.).
- `packages/daemon/src/cli/args.ts:12-20` (`USAGE`): exact `--help` banner (`Usage: notekeeper <command>`).
- `turbo.json:10-14` (`build.dependsOn: ["^build"]`, `outputs: ["dist/**"]`): guarantees upstream `@notekeeper/domain` and `@notekeeper/application` build before `@notekeeper/daemon` and caches all copied `.sql` files in `dist/`.

## Decisions

| Decision                                           | Chosen                                                                                                              | Rejected                                                                                  | Owner         | Status       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------- | ------------ |
| SQL asset bundling strategy                        | `tsdown` `copy` (`flatten: true`) of `schema.sql` and `queries/*.sql` into `dist/`                                  | Rewriting `.sql` files as TS string modules                                               | agent-default | settled      |
| Internal workspace deps in `dist/bin.mjs`          | Bundle `@notekeeper/*` via `noExternal: [/^@notekeeper\//]`, keep `zod` in `dependencies` and `bun:sqlite` external | Publishing separate `@notekeeper/domain` and `@notekeeper/application` npm packages first | agent-default | settled      |
| Standalone compiled binary (`bun build --compile`) | Defer until post-v0.1 dogfooding; ship `dist/bin.mjs` requiring Bun                                                 | Multi-OS compiled binaries in Wave 1                                                      | agent-default | review-in-PR |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Write red smoke test & fix `tsdown.config.ts` (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/tsdown.config.ts:1-25`, `packages/daemon/src/db/client.ts:113-128`, `packages/daemon/package.json:1-48`, `packages/daemon/src/cli/status.ts:33-43`, `packages/daemon/src/cli/args.ts:12-20`, `packages/daemon/src/config.ts:1-22`, `turbo.json:1-16`, `package.json:40-50`
- **TDD first:** Create `packages/daemon/src/bin.smoke.test.ts` per `## Contracts`. Run `bun install && bun run build --filter=@notekeeper/daemon --force && bun test packages/daemon/src/bin.smoke.test.ts` and confirm it fails with `Cannot find module '@notekeeper/domain/working-memory'` or `ENOENT` on `dist/schema.sql`.
- **Edit:** Update `packages/daemon/tsdown.config.ts` with `external: ["bun:sqlite"]`, `noExternal: [/^@notekeeper\//]`, and `copy` entries (`flatten: true`). Add `"test:bin": "bun test src/bin.smoke.test.ts"` to `packages/daemon/package.json`.
- **Check:** `bun run build --filter=@notekeeper/daemon --force && bun test packages/daemon/src/bin.smoke.test.ts` → exit `0` and zero `[UNRESOLVED_IMPORT]` warnings in build output.
- **Stop & escalate if:** `tsdown` `dts: true` errors when bundling `@notekeeper/*` via `noExternal`, or `copy` places `.sql` files under a nested path (e.g. `dist/dist/`) instead of `dist/schema.sql` and `dist/queries/*.sql`.

### U2 — Verify `dist/` layout and full `verify` (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `packages/daemon/package.json:1-48`
- **TDD first:** Run `ls packages/daemon/dist/schema.sql packages/daemon/dist/queries/*.sql` and confirm all 6 `.sql` files exist directly at those paths.
- **Edit:** Format new/edited files with `bun run format` if `oxfmt --check .` flags formatting.
- **Check:** `bun run verify` → exit `0`.
- **Stop & escalate if:** `oxlint`, `oxfmt --check .`, `check-types`, or `bin.smoke.test.ts` fails.

## Acceptance criteria

- [ ] **AC1** `bun run build --filter=@notekeeper/daemon --force` exits `0` with zero `[UNRESOLVED_IMPORT]` warnings and emits `dist/bin.mjs`, `dist/schema.sql`, and all 5 `dist/queries/*.sql` files.
- [ ] **AC2** Executing `dist/bin.mjs --help` and `dist/bin.mjs status` from an isolated temp directory exits `0` and prints valid output.
- [ ] **AC3** `packages/daemon/src/bin.smoke.test.ts` passes inside `bun run verify`.

## Verification

Run from repo root:

```sh
bun install
bun run build --filter=@notekeeper/daemon --force
ls -la packages/daemon/dist packages/daemon/dist/queries
bun test packages/daemon/src/bin.smoke.test.ts
bun run verify
```

- **Before fix:** `bin.smoke.test.ts` fails (`Cannot find module '@notekeeper/domain/working-memory'` or `ENOENT` on `dist/schema.sql`).
- **After fix:** `ls` shows `bin.mjs`, `schema.sql`, and 5 query `.sql` files; `bin.smoke.test.ts` and `bun run verify` exit `0`.

## Risks & gotchas

- **Turbo cache:** `turbo.json:10-14` caches `dist/**`, so `dist/schema.sql` and `dist/queries/*.sql` are captured automatically in Turbo's build output cache.
- **Workspace symlinks after fresh clone/merge:** Always run `bun install` before building so `zod` and workspace packages resolve cleanly under Bun's `isolated` linker (`bunfig.toml`).
