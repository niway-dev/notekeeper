# 10 — Architecture and ADR reconciliation (remove Reylo) plus production setup runbook

| Field                  | Value                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **ID**                 | `10`                                                                                                                                                         |
| **Priority**           | `P1`                                                                                                                                                         |
| **Wave**               | `Wave 3`                                                                                                                                                     |
| **Risk**               | 🟢 Low                                                                                                                                                       |
| **Depends on**         | `04`, `06`                                                                                                                                                   |
| **Blocks**             | `None`                                                                                                                                                       |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                                              |
| **Workers**            | `Haiku high` (Reylo doc updates) + `Sonnet medium` (production setup & 7-day dogfooding runbook) — Antigravity: `Flash` / `Hydrogen low` + `Hydrogen medium` |
| **Suggested branch**   | `docs/reylo-reconciliation-and-prod-runbook`                                                                                                                 |

## Problem & evidence

Two documentation gaps mislead operators and future contributors:

1. **Stale Reylo references across ADR 0007, architecture docs, and README.** During Stage 1 implementation, Reylo was dropped because it required TypeScript 7.1 beta, Node 24, and a live dev DB (`packages/daemon/src/db/client.ts:7-9`), and replaced with a typed `-- name:` SQL query loader over `bun:sqlite`. However, `README.md`, `docs/architecture/README.md`, and `docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md` still state Notekeeper uses Reylo.
2. **No operator runbook for production deployment or the 7-day dogfooding gate.** There is no single document describing how to deploy `@notekeeper/convex-api` to Convex prod, deploy the Web App to Cloudflare Workers, install the daemon service across multiple machines, open the sidebar in T3 Code Preview, rotate `NOTEKEEPER_TOKEN`, or run the 7-day dogfooding exit gate.

**Verified on HEAD (`6cab5d8`):**

- `packages/daemon/src/db/client.ts:7-9`: documents why Reylo was replaced by the typed `-- name: x` SQL query loader over `bun:sqlite`.
- `docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md:20`: still states `Bun + bun:sqlite + Reylo` and `Status: Proposed`.
- `docs/architecture/README.md:10`, `:28`, `:105-107`: still references `Reylo`.
- `README.md:39`, `:74`, `:86`: still references `Reylo` and lacks a link to production setup docs.

**Concrete failure:** Developers onboarding to the repo look for Reylo config/codegen that does not exist, and deploying prod requires piecing together commands across 4 stage plans and source files.

## Objective & scope

**Goal:** Update ADR 0007, `docs/architecture/README.md`, and `README.md` to accurately reflect the typed `bun:sqlite` SQL loader (keeping historical stage plans immutable), and publish `docs/production-setup.md` as the end-to-end production and 7-day dogfooding runbook.

**In scope:**

- Update `docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md`: change status from `Proposed` to `Accepted (Amended 2026-12-09)`, replace `Bun + bun:sqlite + Reylo` with `Bun + bun:sqlite (typed -- name: SQL query loader)`, and add an **Amendment** section explaining why Reylo was not adopted and documenting `POST /api/ack-refresh` + bidirectional human-edit/delete/brief reconciliation.
- Update `docs/architecture/README.md` lines `10`, `28`, and `105-107` to describe the typed `.sql` query loader over `bun:sqlite` instead of Reylo, and note the global extraction concurrency cap (`maxConcurrent = 2`) and initial 7-day lookback window.
- Update `README.md` lines `39`, `74`, and `86` to remove Reylo references and add a `## Production & Dogfooding` section linking to `docs/production-setup.md`.
- Create `docs/production-setup.md` with 6 concrete sections:
  1. **Deploy BYO Convex (prod):** `bun run --cwd packages/convex-api deploy` and `npx convex env set --prod NOTEKEEPER_TOKEN <token>`.
  2. **Deploy Web App (Cloudflare Workers):** `bun run --cwd apps/fullstack-fn-and-convex deploy` (`varlock-wrangler deploy`, optional `VITE_CONVEX_URL`; refer to `apps/fullstack-fn-and-convex/wrangler.jsonc` without hardcoding a Worker name that Issue `11` renames).
  3. **Install daemon across machines:** Machine 1 runs `notekeeper init --prod --show-token`, `notekeeper doctor`, `notekeeper service install`. Machine 2+ reuses the SAME `convexUrl`, `convexSiteUrl`, and `token` (copied into `~/.config/notekeeper/config.json` with mode `0600` and a unique `machineId`, or via `notekeeper init --prod` answering `N` to resetting `NOTEKEEPER_TOKEN` on Convex and pasting the existing token).
  4. **Connect Web App & T3 Code Preview:** Paste `notekeeper://connect/<base64url>` from `notekeeper init --show-token` into the Connect screen, and open the deployed Web App URL (or `http://localhost:3004/?thread=<canonicalThreadId>` / `/thread/<canonicalThreadId>`, both verified in `routes/index.tsx` and `routes/thread.$threadId.tsx`) in T3 Code's Preview panel (`360px` sidebar mode).
  5. **Zero-data-loss token rotation:** Update `NOTEKEEPER_TOKEN` on Convex (`npx convex env set --prod NOTEKEEPER_TOKEN <new>`), note that running daemons pause sync on HTTP `401` without dropping outbox rows (`worker.ts:115-118,219-223`), update `"token"` in `~/.config/notekeeper/config.json` on each machine, restart the service (Linux: `systemctl --user restart notekeeper.service`; macOS: `launchctl unload ~/Library/LaunchAgents/dev.niway.notekeeper.plist && launchctl load -w ~/Library/LaunchAgents/dev.niway.notekeeper.plist`), and click **Disconnect & reconnect** in the Web App's ErrorBoundary.
  6. **7-day dogfooding exit checklist:** Markdown `- [ ]` checklist requiring: `notekeeper doctor` exit `0` across machines, `notekeeper status` showing `pending outbox: 0` & `last error: none`, `eval:extractor` `0` false confirmations, 5-second thread resumption verified on real multi-day threads, and cross-machine Copy Catchup verified before unlocking post-v0 extras (TUI, Codex adapter, Ollama, diff timeline).

**Out of scope:**

- Editing historical stage plan files (`docs/plans/stage-1-*.md`..`stage-4-*.md`).
- Removing `packages/infra-db` / `packages/infra-auth` (Issue `11`).

## Solution design

### Files to touch

| Action | Path                                                              | Responsibility                                                                                                                 |
| ------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Modify | `docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md` | Mark Accepted, remove active Reylo claim, add amendment noting typed `bun:sqlite` loader + `ackRefresh` + human reconciliation |
| Modify | `docs/architecture/README.md`                                     | Replace Reylo references and document concurrency cap + initial lookback                                                       |
| Modify | `README.md`                                                       | Replace Reylo references and link to `docs/production-setup.md`                                                                |
| Create | `docs/production-setup.md`                                        | Step-by-step BYO Convex prod, Cloudflare Workers, multi-machine daemon, Preview, token rotation, and 7-day dogfooding runbook  |

### Contracts, interfaces and options

- Exact config JSON keys to document in `docs/production-setup.md` (verified in `packages/daemon/src/cli/config-file.ts:8-21`): `convexUrl`, `convexSiteUrl`, `token`, `machineId`, `extractor`, `cadence`.
- Exact CLI commands and npm scripts (locked across Issues `04`, `08`, `09`):
  - `notekeeper init --prod --show-token`
  - `notekeeper doctor`
  - `notekeeper service install` / `status` / `uninstall`
  - `notekeeper up` / `notekeeper up --backfill`
  - `bun run --cwd packages/convex-api deploy`
  - `bun run --cwd apps/fullstack-fn-and-convex deploy`
- Case-insensitive check: `grep -rni "reylo" README.md docs/architecture/` MUST return `0` matches; ADR 0007 may mention Reylo only in its Amendment explaining why it was not adopted.

### Edge cases

| Case                                                               | Expected behavior                                                                                                                         |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `oxfmt --check .` run during `bun run verify`                      | All created/modified Markdown files pass formatting cleanly after `bun run format`                                                        |
| Setting up Machine 2+ without overwriting Machine 1's Convex token | Runbook explicitly instructs reusing the same `token` and NOT running `convex env set` with a new random token                            |
| Token rotation while offline/active                                | Runbook accurately states daemon pauses sync on `401` (keeping outbox rows intact) until `config.json` is updated and daemon is restarted |

### Existing code to reuse

- `packages/daemon/src/db/client.ts:7-9`: authoritative wording for why Reylo was replaced.
- `packages/daemon/src/cli/config-file.ts:8-21`: authoritative `config.json` schema keys.
- `packages/daemon/src/sync/worker.ts:115-118` and `:219-223`: authoritative 401 pause behavior.
- `docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md:1-44`: preserve existing ADR heading layout.

## Decisions

| Decision                                              | Chosen                                                               | Rejected                         | Owner         | Status  |
| ----------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------- | ------------- | ------- |
| Historical stage plan files (`docs/plans/stage-*.md`) | Leave untouched as historical build records; update living docs only | Rewriting historical stage plans | agent-default | settled |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Reconcile Reylo references in ADR 0007, architecture README, and root README (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `packages/daemon/src/db/client.ts:1-15`, `docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md:1-44`, `docs/architecture/README.md:1-190`, `README.md:1-101`
- **TDD first:** Run `grep -rni "reylo" README.md docs/architecture/README.md docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md` and confirm the 6 current matches.
- **Edit:** Update `docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md`, `docs/architecture/README.md`, and `README.md` per `## Solution design`.
- **Check:** `grep -rni "reylo" README.md docs/architecture/` returns 0 matches; ADR 0007 mentions Reylo only in the Amendment noting it was not adopted.
- **Stop & escalate if:** any other living doc under `docs/architecture/` or `docs/adr/` references Reylo (`grep -rni "reylo" docs/adr/ docs/architecture/`).

### U2 — Write `docs/production-setup.md` and verify formatting (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/daemon/src/cli/args.ts:1-48`, `packages/daemon/src/cli/init.ts:1-152`, `packages/daemon/src/cli/config-file.ts:1-80`, `packages/daemon/src/sync/worker.ts:115-120`, `packages/daemon/src/sync/worker.ts:218-231`, `packages/convex-api/package.json:1-24`, `apps/fullstack-fn-and-convex/package.json:1-53`, `apps/fullstack-fn-and-convex/.env.schema:1-17`, `apps/fullstack-fn-and-convex/wrangler.jsonc:1-14`, `apps/fullstack-fn-and-convex/src/routes/index.tsx:1-20`, `apps/fullstack-fn-and-convex/src/routes/thread.$threadId.tsx:1-19`, `package.json:36-45`
- **TDD first:** Confirm `docs/production-setup.md` does not exist yet and verify `deploy` scripts exist in `packages/convex-api/package.json` and `apps/fullstack-fn-and-convex/package.json`.
- **Edit:** Create `docs/production-setup.md` covering all 6 sections in `## Objective & scope` and link it from `README.md`. Run `bun run format` on modified Markdown files.
- **Check:** `bun run verify` → exit `0`.
- **Stop & escalate if:** a documented command conflicts with actual CLI flags implemented in Issue `09` or `deploy` scripts in `packages/convex-api/package.json`.

## Acceptance criteria

- [ ] **AC1** `README.md` and `docs/architecture/README.md` contain zero case-insensitive matches for `reylo` and accurately describe the typed `bun:sqlite` SQL query loader.
- [ ] **AC2** `docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md` is marked Accepted with an explicit amendment documenting why Reylo was not adopted and summarizing `ackRefresh` + human reconciliation.
- [ ] **AC3** `docs/production-setup.md` covers all 6 operational sections with accurate config keys and commands, and `bun run verify` exits `0`.

## Verification

Run from repo root:

```sh
grep -rni "reylo" README.md docs/architecture/ || true
bunx oxfmt --check README.md docs/adr/0007-byo-convex-dispatcher-with-local-sqlite-outbox.md docs/architecture/README.md docs/production-setup.md
bun run verify
```

- **Before fix:** `grep -rni "reylo"` matches 6 lines across `README.md` and `docs/architecture/README.md`; `docs/production-setup.md` does not exist.
- **After fix:** `grep -rni "reylo" README.md docs/architecture/` prints nothing; `oxfmt --check` and `bun run verify` exit `0`.

## Risks & gotchas

- **Keep commands aligned with Issue `09`:** Because Issues `09` and `10` are both in Wave 3, Issue `10` uses the exact locked command names from Issue `09`'s `## Contracts`.
