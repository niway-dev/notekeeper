# Execution plan — Notekeeper production readiness

- **Base commit:** `6cab5d8` (`main`)
- **Plan branch:** `plan/prod-readiness`
- **Generated:** 2026-12-09
- **Lifecycle:** Ephemeral execution plan living on Draft PR branch `plan/prod-readiness`. Once all issue PRs merge into `main`, absorb surviving facts into the affected `docs/features/*.md` / `docs/architecture/` docs (`cs-document-feature`), close the Draft PR, and delete branch `plan/prod-readiness`.

## Problems

All four implementation stages of Notekeeper are merged into `main` (`6cab5d8`) and unit/component tests pass via `bun run verify`, but running the real builds and tracing the end-to-end production path surfaced concrete P0/P1/P2 blockers across the daemon, Convex backend, Web App, and CI/CD pipeline.

What already works well and must not regress:

- Pure domain working-memory contracts and deterministic `applyMemoryPatch` reducer enforcing the `editedByHuman` lock (`packages/domain/src/working-memory/reducer.ts:36-122`).
- 4-layer anti-recursion contract (`--no-session-persistence`, isolated `worker-sandbox` cwd, `[NOTEKEEPER_INTERNAL_EXTRACT_V1]` prompt sentinel, per-thread single-flight lock + circuit breaker).
- Outbox payload guard rejecting raw transcript keys and > 64 KB payloads (`packages/daemon/src/sync/worker.ts:20-76`).
- Constant-time `NOTEKEEPER_TOKEN` comparison in Convex (`packages/convex-api/convex/auth.ts:10-39`) and strict camelCase module naming enforced by `modulePaths.test.ts`.
- Responsive 360px Sidebar / 1280px Dashboard layout, Copy Catchup, and ADR Markdown export.

### Root causes

- **Built CLI binary is unrunnable:** `packages/daemon/src/db/client.ts:113-128` reads `./schema.sql` and `./queries/*.sql` via `import.meta.url`, while `packages/daemon/tsdown.config.ts:1-25` neither copies `.sql` assets into `dist/` nor bundles internal `workspace:*` packages (`@notekeeper/domain`, `@notekeeper/application`).
- **Non-atomic cursor advancement & unbounded first-run backfill:** `packages/daemon/src/adapters/t3code.ts:315-325` and `packages/daemon/src/adapters/claude-code.ts:286` advance cursors before `packages/daemon/src/adapters/manager.ts:71-83` persists turns (losing a batch on crash/failure), and empty cursors scan all historical sessions while `packages/daemon/src/extractor/scheduler.ts:293-324` lacks a global concurrency cap.
- **Incomplete sync & refresh protocol:** `packages/convex-api/convex/patches.ts:112-114` only clears `refreshRequestedAt` on patch push (causing infinite 15s refresh loops on `no_turns`/no-op), and `packages/convex-api/convex/store.ts:48-55` returns only `humanEditedItems` without human item deletions or `briefEditedByHuman`.
- **Unverified live gates:** Neither a real Convex deployment (`@notekeeper/domain` bundling + live HTTP routes + `_generated/api.d.ts`) nor the 24-case live Claude Haiku anti-false-certainty eval (`packages/daemon/src/extractor/eval/run-eval.ts`) has been run yet.
- **Dashboard N+1 & missing UX resilience:** `apps/fullstack-fn-and-convex/src/components/ThreadRail.tsx:163-189` opens up to 50 live `getWithMemory` subscriptions for counts; `ThreadWorkspace.tsx` has no ErrorBoundary for rotated tokens; `ConnectForm.tsx` cannot parse `notekeeper://connect/...`; Archive, Add Note, and Devices UI are missing.
- **Missing daemon ops & stale template CI/CD:** `notekeeper up` has no single-instance lock, OS service installer, `doctor`, SQLite pruning, or `init --prod`; `.github/workflows/deploy-production.yml:29-51` references dead Better-Auth/Postgres env vars; living docs still mention Reylo.

## Objective

Harden Notekeeper from merged MVP into a production-ready personal v0.1 release across daemon, BYO Convex, Cloudflare Workers Web App, live Haiku eval, and CI/CD — ready to enter the mandatory **7-day real-machine dogfooding gate**.

### Plan-level success criteria

- [ ] Compiled `packages/daemon/dist/bin.mjs` runs standalone with embedded SQL assets, atomic cursor commits, 7-day initial lookback, global extraction concurrency cap (`2`), single-instance lock, `doctor`, OS service installer, SQLite pruning, and `init --prod`.
- [ ] Live `packages/convex-api` deployment verified end-to-end (real `notekeeper init`, `notekeeper up`, refresh ack, human edit/delete/brief reconciliation, denormalized counts, decision search, archive, devices).
- [ ] Live 24-case Haiku eval (`bun run --cwd packages/daemon eval:extractor`) passes with `materialFalseConfirmations === 0`, `errors === 0`, and `touchedHumanItems === 0`.
- [ ] Web App removes Dashboard N+1 subscriptions, handles token rotation via `ConnectionErrorBoundary`, accepts `notekeeper://connect/...` strings, exposes Archive / Add Note / Devices, and deploys cleanly via `.github/workflows/deploy-production.yml`.
- [ ] Living docs drop stale Reylo references, `docs/production-setup.md` documents the full prod + 7-day dogfooding runbook, and `bun run verify` exits `0` with `0` lint warnings.

### Out of scope / deferred

- **7-day dogfooding execution itself:** Begins immediately after Wave 3/4 ships; this plan prepares all code, eval gates, and the dogfooding checklist in `docs/production-setup.md`.
- **Post-v0 feature expansions:** Terminal TUI (`nk watch`), Codex / OpenCode / Gemini ingestion adapters, local Ollama extractor provider, visual `memoryPatches` diff timeline, and automated thread branching (deferred until after the 7-day dogfooding gate passes).
- **Public multi-OS standalone binary releases (`bun build --compile`) & npm publishing:** Deferred until after v0.1 personal dogfooding proves daily value.
- **Renaming `apps/fullstack-fn-and-convex/` directory:** Kept as-is to avoid churning Varlock/Infisical app tag bindings; only the Cloudflare Worker name in `wrangler.jsonc` changes.

## Shared invariants

Cross-cutting rules every issue in this plan must preserve:

- **One definition of green:** `bun run verify` (`oxlint`, `oxfmt --check .`, `env:check`, `build --filter='@notekeeper/*'`, `check-types`, `test`) must exit `0` on every PR.
- **Zero raw transcripts in Convex:** Only bounded structured memory (`brief`, `items`, `quotes <= 280 chars`) crosses `/api/sync`; `assertPayloadSafe` remains enforced.
- **Human edit authority:** Neither local extraction nor Convex `applyFromDaemon` may overwrite or delete items with `editedByHuman === true` or a brief with `briefEditedByHuman === true`.
- **Convex camelCase module rule:** Every file under `packages/convex-api/convex/` (outside `_generated/`) must match `[A-Za-z0-9_.]` (enforced by `modulePaths.test.ts`).
- **Varlock env contract:** Never create `.dev.vars`, never add a `vars` block to `wrangler.jsonc`, never edit `src/env.generated.ts` by hand, and deploy only via `varlock-wrangler deploy`.
- **StyleX globs & layers:** Preserve all three `postcss.config.cjs` globs and keep global CSS resets inside `@layer reset`.

## Execution waves

```mermaid
flowchart LR
  I01["01: Atomic cursors & lookback"] --> I06["06: Daemon sync & live E2E"]
  I02["02: Daemon bundle & SQL"] --> I09["09: Ops, service, doctor & prune"]
  I02 --> I11["11: CI/CD & template cleanup"]
  I03["03: Extraction concurrency cap"] --> I06
  I03 --> I07["07: Live Haiku eval gate"]
  I04["04: Convex sync hardening"] --> I05["05: Convex counts, search & devices"]
  I04 --> I06
  I04 --> I10["10: Docs Reylo fix & prod runbook"]
  I05 --> I08["08: Web App resilience & parity"]
  I06 --> I09
  I06 --> I10
  I08 --> I11
  I09 --> I11
```

| Wave   | Issues                 | Parallelizable?                                                                | Gate before next wave                                                          |
| ------ | ---------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Wave 1 | `01`, `02`, `03`, `04` | Yes (disjoint files, 4 separate worktrees from `origin/main`)                  | All 4 pass `bun run verify`; `02` built-binary smoke test green                |
| Wave 2 | `05`, `06`, `07`       | Yes (disjoint files; stack `05` on `04`, `06` on `01`/`03`/`04`, `07` on `03`) | `06` live Convex E2E check green; `07` live Haiku eval `0` false confirmations |
| Wave 3 | `08`, `09`, `10`       | Yes (disjoint files: Web App, Daemon CLI/ops, Docs)                            | `08` before/after UI evidence at 360px & 1280px; `09` CLI & built binary green |
| Wave 4 | `11`                   | Single final PR after `02`, `08`, `09`                                         | `bun run lint` 0 warnings, `bun run build:no-cache && bun run verify` green    |

## Issue index

| ID  | Issue doc                                                                                                                                                  | Priority | Wave   | Risk      | Depends on | Workers             | Outcome                                                                                                   | Status                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------ | --------- | ---------- | ------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 01  | [01 — Atomic cursor commits, bounded initial backfill, and T3 archived state](./01-atomic-cursors-and-initial-backfill.md)                                 | P0       | Wave 1 | 🟡 Medium | None       | Sonnet + Haiku      | Atomic `threads+turns+cursors` commits, 7d initial lookback, T3 `archived_at` sync                        | Done (merged: https://github.com/niway-dev/notekeeper/pull/14)                                                                               |
| 02  | [02 — Self-contained daemon bundle and SQL asset packaging](./02-self-contained-daemon-bundle.md)                                                          | P0       | Wave 1 | 🟡 Medium | None       | Sonnet + Haiku      | Runnable `dist/bin.mjs` with copied `.sql` assets, bundled `@notekeeper/*`, and smoke test                | Done (merged: https://github.com/niway-dev/notekeeper/pull/12)                                                                               |
| 03  | [03 — Global extraction concurrency cap and recency queue](./03-extraction-concurrency-cap.md)                                                             | P0       | Wave 1 | 🟡 Medium | None       | Sonnet + Haiku      | `maxConcurrent = 2` cap with `manual` > recency queue and cadence config schema                           | Done (merged: https://github.com/niway-dev/notekeeper/pull/13)                                                                               |
| 04  | [04 — Convex sync contract hardening: refresh ack, human-edit/delete propagation, and deploy scripts](./04-convex-sync-contract-hardening.md)              | P0       | Wave 1 | 🟡 Medium | None       | Sonnet + Haiku      | `POST /api/ack-refresh`, `humanRemovedItemIds` & `humanBrief` in sync, `deploy`/`codegen` scripts         | Done (merged: https://github.com/niway-dev/notekeeper/pull/15)                                                                               |
| 05  | [05 — Convex read model: denormalized counts, item search, archive toggle, and devices list](./05-convex-counts-search-archive-devices.md)                 | P1       | Wave 2 | 🟢 Low    | 04         | Sonnet + Haiku      | Denormalized counts & decision search on `threads`, `threads.setArchived`, `devices.list`                 | Done (PR open: https://github.com/niway-dev/notekeeper/pull/16)                                                                              |
| 06  | [06 — Daemon sync reconciliation, refresh ack, pipeline wiring, and live Convex E2E check](./06-daemon-sync-reconciliation-and-live-e2e.md)                | P0       | Wave 2 | 🟡 Medium | 01, 03, 04 | Sonnet + Haiku      | Full bidirectional reconciliation, `ackRefresh`, `last_synced_version`, and live Convex E2E check         | Done, live E2E gate not verified (PR open: https://github.com/niway-dev/notekeeper/pull/17)                                                  |
| 07  | [07 — Live Haiku extractor evaluation and anti-false-certainty prompt gate](./07-live-haiku-eval-gate.md)                                                  | P0       | Wave 2 | 🟡 Medium | 03         | Sonnet high + Haiku | Live 24-case Haiku eval passing with `0` false confirmations and recorded scorecard                       | Blocked (live Haiku gate not stable under prompt tuning, owner decision in PR 11 comment; branch feat/prod-07-live-haiku-eval pushed, no PR) |
| 08  | [08 — Web App production hardening: N+1 removal, error boundary, connection string, archive, add-note, and devices](./08-web-app-resilience-and-parity.md) | P1       | Wave 3 | 🟡 Medium | 05         | Sonnet + Haiku      | Zero N+1 in Dashboard, `ConnectionErrorBoundary`, `notekeeper://connect/` paste, Archive/Add Note/Devices | Pending                                                                                                                                      |
| 09  | [09 — Daemon operations: single-instance lock, OS service, `doctor`, SQLite pruning, and prod `init`](./09-daemon-ops-service-doctor-and-prod-init.md)     | P1       | Wave 3 | 🟡 Medium | 02, 06     | Sonnet + Haiku      | PID lockfile, `systemd`/`launchd` service, `notekeeper doctor`, SQLite pruning, `init --prod`             | Pending                                                                                                                                      |
| 10  | [10 — Architecture and ADR reconciliation (remove Reylo) plus production setup runbook](./10-docs-reylo-cleanup-and-prod-runbook.md)                       | P1       | Wave 3 | 🟢 Low    | 04, 06     | Haiku + Sonnet      | Living docs & ADR 0007 drop stale Reylo refs; `docs/production-setup.md` runbook published                | Pending                                                                                                                                      |
| 11  | [11 — Production CI/CD pipeline, Cloudflare deploy alignment, and template cleanup](./11-ci-cd-cloudflare-and-template-cleanup.md)                         | P2       | Wave 4 | 🟡 Medium | 02, 08, 09 | Sonnet + Haiku      | Clean Cloudflare Workers deploy workflow, `notekeeper-web` worker name, 0 oxlint warnings                 | Pending                                                                                                                                      |

## Decisions for owner review

Decisions marked `review-in-PR` across the issue docs. Approve or veto in PR comments before starting execution (defaults apply if uncontested):

| Issue | Decision                                                            | Default choice                                                                  | Alternative                                               | Owner call                              |
| ----- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------- |
| 01    | Default first-run lookback window                                   | `7` days when no cursor exists (`0` = unlimited via `--backfill`)               | Unbounded initial scan                                    | [ ] Confirm default / comment to change |
| 02    | Daemon packaging format for v0.1                                    | `tsdown` ESM bundle (`dist/bin.mjs`) with copied `.sql` assets (requires Bun)   | Multi-OS `bun build --compile` standalone executables now | [ ] Confirm default / comment to change |
| 03    | Default global extraction concurrency                               | `maxConcurrent = 2`                                                             | `1` (strictly serial) or `3`–`4`                          | [ ] Confirm default / comment to change |
| 09    | `notekeeper init` default target                                    | Dev Convex default, `--prod` flag for `convex deploy` + `convex env set --prod` | Prod by default, `--dev` for local                        | [ ] Confirm default / comment to change |
| 09    | Local SQLite retention defaults                                     | 14d extracted turns & synced outbox, 30d finished extractor runs                | Keep indefinitely / different window                      | [ ] Confirm default / comment to change |
| 11    | Remove unused template packages (`infra-db`, `infra-auth`, `todos`) | Delete unused Postgres/Better-Auth/Todo packages and scripts now                | Retain them for a future managed cloud tier               | [ ] Confirm default / comment to change |
| 11    | Cloudflare Worker name                                              | `"notekeeper-web"` (keep folder `apps/fullstack-fn-and-convex/`)                | Custom Worker name or rename folder to `apps/web`         | [ ] Confirm default / comment to change |

## Execution prompt

```text
Execute the approved implementation plan in /home/cristian/Documents/Workspace/Personal/notekeeper from plan branch `plan/prod-readiness`.

Start here:
1. Ensure the plan branch is checked out in its own worktree (`git worktree add .claude/worktrees/plan-prod-readiness origin/plan/prod-readiness` if not already present) and read `.claude/worktrees/plan-prod-readiness/docs/plans/2026-12-09-prod-readiness/00-overview.md` in full.
2. Locate the Draft PR (`gh pr list --repo github.com/niway-dev/notekeeper --head plan/prod-readiness --state open`) and read all owner review comments. Apply any vetoes or updated decisions before writing code. If any `review-in-PR` decision is still contested or blocked by an unresolved owner question, stop on that issue and report it instead of guessing.
3. Fetch `origin/main` and check every issue's `Status` in `00-overview.md` so you resume cleanly and never repeat completed work. Check GitHub account selection per `~/GITHUB_ACCOUNTS.md` (`github-csdev` -> `csdev19`, email `cristiansotomayor.dev@gmail.com`).

Execution rules (do not drop anything):
- Follow the wave order in `00-overview.md` (and prefer executing one phase/wave per fresh thread to keep context tight):
  - Wave 1: `01`, `02`, `03`, `04` (parallelizable, disjoint files, branched from `origin/main`)
  - Wave 2: `05` (depends on `04`), `06` (depends on `01`, `03`, `04`), `07` (depends on `03`, requires live Claude CLI tokens)
  - Wave 3: `08` (depends on `05`), `09` (depends on `02`, `06`), `10` (depends on `04`, `06`)
  - Wave 4: `11` (depends on `02`, `08`, `09`)
- For each issue `NN`, read `.claude/worktrees/plan-prod-readiness/docs/plans/2026-12-09-prod-readiness/NN-*.md` in full before editing code.
- Branch and worktree topology (keep plan docs out of code PRs):
  - Never edit in the main checkout.
  - Wave 1 issues branch from `origin/main` in isolated worktrees (`git worktree add .claude/worktrees/<worktree-name> -b <branch-name> origin/main`). Never branch an issue from `plan/prod-readiness`.
  - Dependent Wave 2+ issues wait for dependencies to merge into `origin/main` or stack cleanly using `gh stack` (`cs-cook/references/stack.md`) — never `gh pr create --base <branch>`.
- Model roster split (see `~/.agents/rules/model-roster.md`):
  - Run logic, contract changes, non-trivial tests, and independent diff review on **Sonnet medium/high** (Claude) or **Hydrogen medium/high** (Antigravity).
  - Run mechanical edits, fixtures, boilerplate wiring, doc/instruction updates, and read-only sweeps on **Haiku high** (Claude) or **Flash / Flash Lite / Hydrogen low** (Antigravity).
  - Give each worker a tight brief pointing to `.claude/worktrees/plan-prod-readiness/docs/plans/2026-12-09-prod-readiness/NN-*.md` and exact file ranges — never dump the entire conversation.
- Honor settled decisions in each issue doc. Do not re-litigate or silently replace them.
- Follow TDD strictly for every unit (`U1`, `U2`, ...): write the failing test first, verify it fails for the right reason, implement the smallest change to pass, then run every command in `## Verification` (capturing exit codes directly, never piping away exit status; always run `bun run build --filter='@notekeeper/*'` before downstream tests and `bun run verify` before opening any PR).
- Delivery gates per issue:
  - Issues `08` and `09` flag visible UI/CLI surfaces: capture before+after evidence via `cs-capture-evidence` before editing and attach to the PR.
  - Issue `06` includes a live Convex deployment E2E verification (`npx convex dev --once`, real `.convex.site` routes, `_generated/api.d.ts` check); Issue `07` requires live Haiku eval (`materialFalseConfirmations === 0`). If live credentials/tokens are unavailable in the session, mark the live gate explicitly and escalate instead of faking a pass.
  - Verify every `AC` checkbox in `NN-*.md` with concrete evidence.
  - Open one PR per issue on `github.com/niway-dev/notekeeper` (following `cs-write-handoff` / `pr_body.py check`; set `Issue: None` and reference `plan/prod-readiness`). Never merge automatically.
- Persist progress after every issue so nothing is lost across compactions or sessions:
  - Update the `Status` column in `.claude/worktrees/plan-prod-readiness/docs/plans/2026-12-09-prod-readiness/00-overview.md` to `In progress (<branch>)`, `Done (<PR URL>)`, or `Blocked (<reason>)`, commit, and push to `plan/prod-readiness`.
- Code drift & escalation:
  - If current `HEAD` drifted from a `file:line` citation in `NN-*.md`, inspect the live code first. If only line numbers moved, proceed and note the delta; if the underlying contract changed, mark the issue `Blocked`, document the exact discrepancy, and continue independent issues in the wave.
  - Never silently skip an acceptance criterion, swallow a failing test, or bypass a check.

Closeout:
- When every issue in `## Issue index` is complete (or explicitly blocked with owner action needed), report a final 1-to-1 status table covering every ID (`01`..`11`) with PR links, verification results, and any blockers.
- After all issue PRs merge into `main`, run `cs-document-feature` to absorb durable behavior/decisions into living docs, close the `plan/prod-readiness` Draft PR, delete branch `plan/prod-readiness`, and start the 7-day dogfooding gate in `docs/production-setup.md`.
```

## Closeout & cleanup

1. Keep the plan branch checked out in `.claude/worktrees/plan-prod-readiness` while executing. After each issue PR opens or merges, update its `Status` cell in `## Issue index` to `In progress (<branch/PR>)`, `Done (<PR URL>)`, or `Blocked (<reason>)` and push to `plan/prod-readiness`.
2. After the final issue PR (`11`) merges into `main`, run `cs-document-feature` to absorb surviving architecture/behavior decisions into the living docs, then close the `plan/prod-readiness` Draft PR and delete branch `plan/prod-readiness`.
