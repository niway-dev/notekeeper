# 09 — Daemon operations: single-instance lock, OS service, `doctor`, SQLite pruning, and prod `init`

| Field                  | Value                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `09`                                                                                                                                                                             |
| **Priority**           | `P1`                                                                                                                                                                             |
| **Wave**               | `Wave 3`                                                                                                                                                                         |
| **Risk**               | 🟡 Medium                                                                                                                                                                        |
| **Depends on**         | `02`, `06`                                                                                                                                                                       |
| **Blocks**             | `11`                                                                                                                                                                             |
| **Surface / Evidence** | `Requires before+after capture via cs-capture-evidence (notekeeper --help, notekeeper doctor)`                                                                                   |
| **Workers**            | `Sonnet medium` (lockfile, doctor, service installer, pruning, prod init) + `Haiku high` (arg parsing & SQL queries) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `feat/daemon-ops-service-doctor-pruning`                                                                                                                                         |

## Problem & evidence

Running `notekeeper` daily as a background daemon across multiple machines requires operational safeguards that do not exist yet:

1. **No single-instance lock.** Starting `notekeeper up` in two terminals runs two ingestion loops, two extraction schedulers, and two sync workers against the same `notekeeper.sqlite`, causing duplicate LLM extractions.
2. **Foreground-only execution.** No built-in command installs or manages a `systemd --user` unit (Linux) or `LaunchAgent` plist (macOS) for automatic startup on login.
3. **No diagnostic command (`doctor`).** Debugging token mismatches, missing `claude` login, or unreachable Convex deployments requires inspecting config files manually.
4. **Unbounded local SQLite growth.** `turns_buffer` (extracted rows), `sync_outbox` (synced rows), and `extractor_runs` are never pruned.
5. **`notekeeper init` targets dev Convex only.** `packages/daemon/src/cli/init.ts:78-82` and line `118` always run `npx convex dev --once` and `npx convex env set`, with no `--prod` mode (`npx convex deploy` and `npx convex env set --prod`).

**Verified on HEAD (`6cab5d8`):**

- `packages/daemon/src/cli/args.ts:3-48` (`CliCommand`, `USAGE`, `parseCli`): supports only `init`, `up`, `status`, `refresh`, `help`.
- `packages/daemon/src/cli.ts:88-102` (`runUp`): acquires no PID lockfile and runs no periodic pruning.
- `packages/daemon/src/cli/init.ts:74-129` (`runInit`): hardcodes `["convex", "dev", "--once"]` and `["convex", "env", "set", "NOTEKEEPER_TOKEN", token]`.
- `packages/daemon/src/db/client.ts:114` (`QUERY_FILES`): loads 5 query files (`cursors`, `threads`, `turns`, `memory`, `outbox`); no retention/pruning query exists.

**Concrete failure:** Accidental double launch duplicates Haiku calls; rebooting stops Notekeeper silently; `notekeeper init` deploys to dev instead of prod; SQLite retains extracted raw turn text indefinitely.

## Objective & scope

**Goal:** Add a PID lockfile guard for `up`, `notekeeper doctor`, `notekeeper service install|uninstall|status` (Linux `systemd --user` + macOS `launchd`), periodic SQLite retention pruning, and `notekeeper init --prod` + `notekeeper up --backfill`.

**In scope:**

- Create `packages/daemon/src/cli/lock.ts`: atomic PID lockfile (`flag: "wx"`) at `${dirname(dbPath)}/daemon.lock` with stale-PID recovery.
- Create `packages/daemon/src/cli/doctor.ts`: verifies `claude --version`, T3 Code & Claude Code paths, config file, SQLite open+migrate, and live `pendingRefreshes(machineId)` auth ping against `convexSiteUrl`.
- Create `packages/daemon/src/cli/service.ts`: pure `renderSystemdUnit` / `renderLaunchdPlist` renderers + `install`/`uninstall`/`status` handlers using injected deps (`run`, `platform`, `homeDir`, `stateDir`, `bunPath`, `binPath`, `pathEnv`, `print`).
- Create `packages/daemon/src/db/queries/maintenance.sql` and expose `db.maintenance.prune(...)` in `db/client.ts`; invoke on `up` startup and every 24h (`.unref?.()`, wrapped in `try/catch`).
- Update `args.ts`, `init.ts`, and `cli.ts`: add `init --prod`, `up --backfill`, `doctor`, and `service <install|uninstall|status>`.

**Out of scope:**

- Windows service installation (`win32` prints an unsupported message and exits `1`).
- External log rotation / log truncation daemons (rely on `journald` / OS logging).

## Solution design

### Files to touch

| Action | Path                                             | Responsibility                                                                                           |
| ------ | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | --------- | -------- |
| Create | `packages/daemon/src/cli/lock.ts`                | Single-instance PID lockfile acquire/release with stale-PID recovery                                     |
| Create | `packages/daemon/src/cli/doctor.ts`              | `notekeeper doctor` diagnostic checks including live Convex auth ping                                    |
| Create | `packages/daemon/src/cli/service.ts`             | `systemd --user` & `launchd` unit rendering and `install`/`uninstall`/`status`                           |
| Create | `packages/daemon/src/db/queries/maintenance.sql` | Retention DELETE queries for extracted turns, synced outbox rows, and old extractor runs                 |
| Modify | `packages/daemon/src/db/client.ts`               | Add `"maintenance"` to `QUERY_FILES` and expose `db.maintenance.prune(...)`                              |
| Modify | `packages/daemon/src/db/client.test.ts`          | Test `db.maintenance.prune` deletes only expired extracted/synced/finished rows                          |
| Modify | `packages/daemon/src/cli/args.ts`                | Parse `init --prod`, `up --backfill`, `doctor`, and `service <install                                    | uninstall | status>` |
| Modify | `packages/daemon/src/cli/init.ts`                | Support `options.prod` (`convex deploy` + `convex env set --prod`)                                       |
| Modify | `packages/daemon/src/cli.ts`                     | Wire lockfile + startup/24h prune + `--backfill` in `runUp`, plus `doctor` and `service` commands        |
| Modify | `packages/daemon/src/cli.test.ts`                | Test lockfile (live, stale, corrupt, `EPERM`), `doctor`, `service` units, `init --prod`, and arg parsing |

### Contracts, interfaces and options

```ts
// packages/daemon/src/cli/args.ts
export type CliCommand =
  | { command: "init"; showToken: boolean; prod: boolean }
  | { command: "up"; backfill: boolean }
  | { command: "status" }
  | { command: "doctor" }
  | { command: "service"; action: "install" | "uninstall" | "status" }
  | { command: "refresh"; threadId: string | null }
  | { command: "help" };
```

- `lock.ts`:
  - `export class AlreadyRunningError extends Error { constructor(readonly pid: number, readonly lockPath: string) { super(\`notekeeper is already running (pid ${pid}, lock ${lockPath})\`); } }`.
  - `acquireDaemonLock(lockPath, { pid = process.pid, isAlive = defaultIsAlive }): { lockPath: string; release(): void }`: calls `mkdirSync(dirname(lockPath), { recursive: true })`, writes `${pid}\n` with `writeFileSync(lockPath, ..., { flag: "wx", mode: 0o600 })`.
  - `defaultIsAlive(p)`: calls `process.kill(p, 0)`; returns `true` on success or `EPERM` (alive, different owner), `false` on `ESRCH`.
  - On `EEXIST`: reads lockfile (if `readFileSync` hits `ENOENT` due to exiting race, retry `writeFileSync("wx")` once); parses `Number.parseInt(raw.trim(), 10)`; if `!Number.isInteger(existing) || existing <= 0 || !isAlive(existing)` (never pass `<= 0` to `process.kill`!), unlinks lockfile and retries `writeFileSync(..., { flag: "wx" })` once (throwing `AlreadyRunningError` if retry hits `EEXIST`); otherwise throws `AlreadyRunningError(existing, lockPath)` (caught by `runCli` top-level catch -> prints error, exits `1`).
  - `release()` is idempotent and unlinks `lockPath` ignoring `ENOENT`.
- `db.maintenance.prune(opts?: { now?: number; turnsRetentionMs?: number; outboxRetentionMs?: number; runsRetentionMs?: number })`: uses query names `pruneExtractedTurns`, `pruneSyncedOutbox`, `pruneExtractorRuns` in `maintenance.sql` inside one `db.raw.transaction(...)` with strict `:param` names (`:turnsCutoff`, `:outboxCutoff`, `:runsCutoff` against Unix epoch-ms `INTEGER` columns `extracted_at`, `synced_at`, `finished_at`). Defaults: `DEFAULT_TURNS_RETENTION_MS = 14 * 86_400_000`, `DEFAULT_OUTBOX_RETENTION_MS = 14 * 86_400_000`, `DEFAULT_RUNS_RETENTION_MS = 30 * 86_400_000`. Returns `{ turnsDeleted, outboxDeleted, runsDeleted }`.
- `doctor.ts` (`runDoctor(deps: DoctorDeps): Promise<number>` mirroring `InitDeps` with `run`, `exists`, `print`, `configPath`, `dbPath`, `t3UserdataDir`, `claudeConfigDir`, `openDb`, `createSyncClient`):
  - `claude --version` exit `0` -> `[ok] claude CLI ...`, else `[x] claude CLI not found` (fail).
  - T3 `join(t3UserdataDir, "statev2.sqlite")` & Claude `join(claudeConfigDir, "projects")` (resolved via existing `resolveT3UserdataDir` & `resolveClaudeConfigDir`): `[ok]` each if present, `[warn]` if one missing, `[x]` (fail) if both missing.
  - Config file (`readConfigFile`): `[ok]` if valid, `[x]` (fail, skip Convex check) if missing/invalid.
  - SQLite: if `!exists(dbPath)` print `[warn] local DB not created yet (will be created on first \`notekeeper up\`)`; else `openDb(dbPath)`+`migrate()`+`close()`->`[ok]`(or`[x]` on error).
  - Convex (`client.pendingRefreshes(config.machineId)`): `[ok]`; on `SyncError` with `kind === "unauthorized"` -> `[x] Convex auth failed (401). Run \`npx convex env set [--prod] NOTEKEEPER_TOKEN <token>\` or re-run \`notekeeper init\`.`(fail); other error ->`[x] Convex unreachable: <msg>`(fail). Returns`0`if zero`[x]`, else `1`.
- `service.ts` (`runService(action, deps: ServiceDeps): Promise<number>`):
  - `ServiceTemplateInput = { bunPath: string; binPath: string; logPath: string; pathEnv: string }`.
  - `renderSystemdUnit(input)`: `[Unit] Description=Notekeeper Daemon`, `After=network-online.target`, `[Service] Environment="PATH=<pathEnv>"`, `ExecStart="<bunPath>" "<binPath>" up`, `Restart=on-failure`, `RestartSec=5`, `StandardOutput=append:<logPath>`, `StandardError=append:<logPath>`, `[Install] WantedBy=default.target`.
  - `renderLaunchdPlist(input)` (XML-escaping `&`, `<`, `>`, `"`, `'`): `Label` = `dev.niway.notekeeper`, `ProgramArguments` = `[bunPath, binPath, "up"]`, `EnvironmentVariables.PATH` = `pathEnv`, `RunAtLoad` = `true`, `KeepAlive` = `{ SuccessfulExit: false }`, `StandardOutPath`/`StandardErrorPath` = `logPath`.
  - Runtime paths: `stateDir = dirname(resolveDbPath(env))`, `logPath = join(stateDir, "daemon.log")`, Linux unit `~/.config/systemd/user/notekeeper.service`, macOS plist `~/Library/LaunchAgents/dev.niway.notekeeper.plist`, `bunPath = process.execPath`, `binPath = resolve(process.argv[1] ?? "")` (points directly to `dist/bin.mjs` when running the built binary or `src/bin.ts` from source).
  - Actions via injected `run`: `install` creates unit parent dir + `stateDir`, writes file, runs `systemctl --user daemon-reload` + `enable --now notekeeper.service` (Linux) or `launchctl load -w <plist>` (macOS); `uninstall` runs `disable --now` / `unload` and removes the unit file with `rmSync(..., { force: true })`; `status` runs `systemctl --user is-active notekeeper.service` / `launchctl list dev.niway.notekeeper`, printing active/inactive and returning `0` when active else `1`.
- `init --prod`: uses `["convex", "deploy"]` (interactive `inherit: true`) and `["convex", "env", "set", "--prod", "NOTEKEEPER_TOKEN", token]`.
- `up --backfill`: passes `initialLookbackMs: 0` override into `buildPipeline(deps, config, { backfill: command.backfill })` (affects un-cursored adapters without wiping existing cursors). `parseCli` rejects unknown `service` subcommands or extra args with `CliUsageError`.

### Edge cases

| Case                                                               | Expected behavior                                                                         |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Second `notekeeper up` while PID alive (or `EPERM`)                | Fails fast with `AlreadyRunningError`, exit `1`; does not touch SQLite or delete lockfile |
| Stale or corrupt `daemon.lock` (`ESRCH` or `NaN`)                  | Unlinked and re-acquired cleanly with current PID                                         |
| `prune()` with 60-day-old unextracted turns / unsynced outbox rows | Untouched (`extracted_at IS NULL` and `synced_at IS NULL` are never deleted)              |
| `notekeeper doctor` on T3-only machine (no `~/.claude/projects`)   | Prints `[warn]` for Claude Code, `[ok]` for T3 Code; exits `0` if all other checks pass   |
| `notekeeper service install` on `win32`                            | Prints unsupported-platform message and returns exit `1`                                  |

### Existing code to reuse

- `packages/daemon/src/config.ts:13-18` (`resolveDbPath`): derive lockfile and `daemon.log` via `dirname(resolveDbPath(env))`.
- `packages/daemon/src/sync/client.ts:37-115` (`SyncError`, `createSyncClient`): reuse for `doctor` Convex auth check.
- `packages/daemon/src/cli/init.ts:19-39` (`InitDeps`): mirror dependency-injection pattern for `doctor.ts` and `service.ts`.

## Decisions

| Decision                        | Chosen                                                                            | Rejected                                             | Owner         | Status       |
| ------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------- | ------------ |
| `init` default target           | Keep dev default, add `--prod` flag for `convex deploy` + `convex env set --prod` | Making `--prod` mandatory (breaks local dev testing) | agent-default | review-in-PR |
| Local SQLite retention defaults | 14d extracted turns & synced outbox; 30d finished `extractor_runs`                | Unlimited retention                                  | agent-default | review-in-PR |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Add SQLite retention pruning (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `packages/daemon/src/db/schema.sql:1-73`, `packages/daemon/src/db/client.ts:113-261`, `packages/daemon/src/db/queries/outbox.sql:1-24`, `packages/daemon/src/db/client.test.ts:1-80`
- **TDD first:** Add tests in `client.test.ts` verifying `db.maintenance.prune` deletes extracted turns / synced outbox > 14d and finished runs > 30d while keeping unextracted turns, unsynced outbox rows, and recent rows. Confirm failure before edits.
- **Edit:** Create `packages/daemon/src/db/queries/maintenance.sql` and wire `db.maintenance.prune` inside `db.raw.transaction(...)` in `packages/daemon/src/db/client.ts`.
- **Check:** `bun test packages/daemon/src/db/client.test.ts` → exit `0`.
- **Stop & escalate if:** `dist/bin.mjs` smoke test fails because `maintenance.sql` is not copied into `dist/queries/`.

### U2 — Implement lockfile, `doctor`, `service`, and `init --prod` / `up --backfill` (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/config.ts:1-22`, `packages/daemon/src/sync/client.ts:37-115`, `packages/daemon/src/adapters/t3code.ts:40-44`, `packages/daemon/src/adapters/claude-code.ts:26-30`, `packages/daemon/src/cli/args.ts:1-48`, `packages/daemon/src/cli/init.ts:1-152`, `packages/daemon/src/cli.ts:1-211`, `packages/daemon/src/cli.test.ts:1-193`
- **TDD first:** Add failing tests in `cli.test.ts` for: (1) `acquireDaemonLock` live PID, `EPERM`, stale `ESRCH`, corrupt (`NaN`, `0`, `-1`) lockfile; (2) `runDoctor` healthy (`0`), single missing source (`[warn]`, `0`), missing DB (`[warn]`, `0`), 401 (`1`); (3) `renderSystemdUnit` & `renderLaunchdPlist` including `PATH` and escaping; (4) `runInit(..., { prod: true })` calls `["convex", "deploy"]` & `["convex", "env", "set", "--prod", "NOTEKEEPER_TOKEN", token]`; (5) `parseCli` new commands/flags and invalid `service` subcommand.
- **Edit:** Create `lock.ts`, `doctor.ts`, `service.ts`; update `args.ts`, `init.ts`, and `cli.ts` (releasing lock and clearing 24h prune interval in `finally`).
- **Check:** `bun run build --filter='@notekeeper/*' && bun test packages/daemon/src/cli.test.ts` → exit `0`.
- **Stop & escalate if:** `runUp` shutdown path does not release the lockfile and clear the prune interval in a `finally` block.

### U3 — Verify built CLI binary & capture CLI output (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/bin.smoke.test.ts`
- **TDD first:** Build daemon and capture before/after CLI output (`notekeeper --help` and `notekeeper doctor` against an isolated temp `XDG_CONFIG_HOME` / `NOTEKEEPER_DB_PATH` so diagnostic formatting is shown without host credentials) via `cs-capture-evidence`.
- **Edit:** Update `bin.smoke.test.ts` to assert `dist/queries/maintenance.sql` exists.
- **Check:** `bun run verify` → exit `0`.
- **Stop & escalate if:** `notekeeper --help`, `notekeeper status`, or `bin.smoke.test.ts` exits non-zero or leaks a `daemon.lock` file (`notekeeper doctor` against an empty temp `XDG_CONFIG_HOME` is expected to exit `1` and print `[x]` for missing config).

## Acceptance criteria

- [ ] **AC1** Running two `notekeeper up` instances against the same DB fails the second with `AlreadyRunningError`; stale/corrupt lockfiles are recovered cleanly.
- [ ] **AC2** `notekeeper doctor` verifies CLI, local sources, config, SQLite, and live Convex auth with clear `[ok]`/`[warn]`/`[x]` output and `0`/`1` exit code.
- [ ] **AC3** `notekeeper service install|uninstall|status` generates valid `systemd --user` and `LaunchAgent` units preserving `PATH`.
- [ ] **AC4** `db.maintenance.prune` removes only expired extracted/synced/finished rows on startup + 24h interval; `init --prod` and `up --backfill` work as specified.

## Verification

Run from repo root:

```sh
bun run build --filter='@notekeeper/*' --force
bun test packages/daemon/src/db/client.test.ts packages/daemon/src/cli.test.ts packages/daemon/src/bin.smoke.test.ts
bun packages/daemon/dist/bin.mjs --help
bun run verify
```

- **Before fix:** `parseCli(["doctor"])` throws `CliUsageError`; `lock.ts`/`doctor.ts`/`service.ts`/`maintenance.sql` do not exist.
- **After fix:** All commands exit `0` and `--help` lists `init`, `up`, `status`, `doctor`, `service`, and `refresh`.

## Risks & gotchas

- **Lockfile cleanup on crash:** `finally` handles normal exit and `SIGINT`/`SIGTERM`; `ESRCH` detection handles `SIGKILL`/power loss without manual intervention.
