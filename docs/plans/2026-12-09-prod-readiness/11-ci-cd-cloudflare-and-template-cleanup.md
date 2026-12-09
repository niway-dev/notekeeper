# 11 — Production CI/CD pipeline, Cloudflare deploy alignment, and template cleanup

| Field                  | Value                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `11`                                                                                                                                                                      |
| **Priority**           | `P2`                                                                                                                                                                      |
| **Wave**               | `Wave 4`                                                                                                                                                                  |
| **Risk**               | 🟡 Medium                                                                                                                                                                 |
| **Depends on**         | `02`, `08`, `09`                                                                                                                                                          |
| **Blocks**             | `None`                                                                                                                                                                    |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                                                           |
| **Workers**            | `Sonnet medium` (workflow/config edits & workspace graph) + `Haiku high` (dead-file removal & script cleanup) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `chore/prod-ci-cd-and-template-cleanup`                                                                                                                                   |

## Problem & evidence

The CI/CD workflows and workspace still carry dead boilerplate from `monorepo-template` that breaks production deploys and generates lint warnings:

1. **Broken production workflow env vars.** `.github/workflows/deploy-production.yml` and `.github/workflows/pr-validation.yml` still pass `DATABASE_URL`, `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `JWT_PRIVATE_JWK`, and `JWT_KID`, none of which exist in `apps/fullstack-fn-and-convex/.env.schema` (which defines only optional `@public VITE_CONVEX_URL`).
2. **Default template Worker name.** `apps/fullstack-fn-and-convex/wrangler.jsonc:3` still names the Cloudflare Worker `"notekeeper-fullstack-fn-convex"`.
3. **Unused template packages and lint warnings.** `packages/infra-db`, `packages/infra-auth`, `packages/application/src/todos`, `packages/application/src/__tests__` (contains only `mocks/repos.ts` for `ITodoRepository`), `packages/domain/src/{constants,types,schemas,repositories,testing}`, `scripts/generate-convex-jwt-keys.ts` (sole consumer of `jose`), `scripts/customize.test.ts` (no `scripts/customize.ts` exists), `.github/workflows/pr-integration.yml`, `.github/workflows/customizer-test.yml`, and root `db:*` / `generate:convex-jwt-keys` scripts are unused and produce 2 `oxlint` `no-empty-file` warnings on every `bun run verify`.

**Verified on HEAD (`6cab5d8`):**

- `.github/workflows/deploy-production.yml:29-51`: injects `DATABASE_URL`, `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `JWT_PRIVATE_JWK`, `JWT_KID`.
- `.github/workflows/pr-validation.yml:69-86`: injects placeholder `DATABASE_URL` / `BETTER_AUTH_*` / `JWT_*` vars and omits `bun run env:check` and daemon binary check.
- `apps/fullstack-fn-and-convex/.env.schema:1-17`: defines only optional `VITE_CONVEX_URL=`.
- `apps/fullstack-fn-and-convex/wrangler.jsonc:1-14`: `"name": "notekeeper-fullstack-fn-convex"`.
- `package.json:56-60` and `turbo.json:21-43`: define unused `db:*`, `test:integration*`, and `generate:convex-jwt-keys`.
- `packages/infra-db/src/enums/index.ts:1` and `packages/domain/src/constants/index.ts:1`: cause the 2 `oxlint` warnings in `bun run verify`.
- `packages/application/package.json:17-33` and `packages/application/tsdown.config.ts:1-28`: default export `.` points to `./src/todos/index.ts`.
- `packages/domain/tsdown.config.ts:5-15` and `packages/domain/package.json:18-37`: verified zero imports of `@notekeeper/domain/{constants,types,schemas,repositories,testing}` outside deleted `todos` and `infra-db`.

**Concrete failure:** Pushing to `production` references non-existent repo secrets and deploys under the template worker name; every `bun run verify` builds dead packages with 2 lint warnings.

## Objective & scope

**Goal:** Align GitHub Actions workflows with Notekeeper's actual static-Web-App + BYO-Convex architecture, rename the Cloudflare Worker, and strip verified-unused Postgres/Better-Auth/Todo template packages so `bun run verify` runs with 0 warnings.

**In scope:**

- First check Draft PR comments (`gh pr list --repo github.com/niway-dev/notekeeper --head plan/prod-readiness --state open`): if the owner posted no veto/question on the `review-in-PR` decisions, proceed with the defaults below; if the owner vetoed deleting `infra-db`/`infra-auth`, run U1 only plus adding `export {};` to `packages/infra-db/src/enums/index.ts` and `packages/domain/src/constants/index.ts` to clear the 2 lint warnings.
- Update `.github/workflows/deploy-production.yml`: add root `bun run env:check` step right before app build; pass only optional `VITE_CONVEX_URL: ${{ vars.VITE_CONVEX_URL }}` to `bun run build` and `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` + `VITE_CONVEX_URL` to `bun run deploy`.
- Update `.github/workflows/pr-validation.yml`: remove obsolete `DATABASE_URL` / `BETTER_AUTH_*` / `JWT_*` env lines, add root `bun run env:check` step, and run `bun packages/daemon/dist/bin.mjs --help` after `Build packages`.
- Delete `.github/workflows/pr-integration.yml` and `.github/workflows/customizer-test.yml`.
- Update `apps/fullstack-fn-and-convex/wrangler.jsonc`: set `"name": "notekeeper-web"` (keeping all other fields and zero `vars` blocks per Varlock ADR 0005; no `package.json` script depends on the Worker name).
- Delete verified-unused template packages & files: `packages/infra-db`, `packages/infra-auth`, `packages/application/src/todos`, `packages/application/src/__tests__`, `packages/domain/src/constants`, `packages/domain/src/types`, `packages/domain/src/schemas`, `packages/domain/src/repositories`, `packages/domain/src/testing`, `scripts/generate-convex-jwt-keys.ts`, `scripts/customize.test.ts`.
- Update `packages/application/tsdown.config.ts` & `packages/application/package.json` so `entry: { "working-memory": "src/working-memory/index.ts" }`, `exports["./working-memory"]` and `exports["."]` both map to `./src/working-memory/index.ts` (and `publishConfig.exports` / `main` / `module` / `types` map to `./dist/working-memory.mjs` / `.d.mts`).
- Update `packages/domain/tsdown.config.ts` & `packages/domain/package.json` (`domain/package.json` has no `main`/`module`/`types` root fields and no `src/index.ts`): set `entry: { "working-memory": "src/working-memory/index.ts" }`, and keep ONLY `"./working-memory"` and `"./package.json"` in both `exports` and `publishConfig.exports`.
- Update root `package.json` (verified `package.json:1-77` has no `test:integration*` scripts and no Drizzle/Postgres catalog deps — remove ONLY `db:*`, `generate:convex-jwt-keys`, `better-auth` from `workspaces.catalog`, and `jose` from `devDependencies`) and `turbo.json` (remove `db:*` and `test:integration*` tasks), then run `bun install` to refresh `bun.lock`.

**Out of scope:**

- Renaming `apps/fullstack-fn-and-convex/` directory (preserves Infisical/Varlock app tag `notekeeper-fullstack-fn-and-convex`).
- Editing `CLAUDE.md` (monorepo-template guardrail reference; updated later via `cs-document-feature`).
- Publishing `@notekeeper/daemon` to npm registry.

## Solution design

### Files to touch

| Action | Path                                          | Responsibility                                                                                                       |
| ------ | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Modify | `.github/workflows/deploy-production.yml`     | Remove dead Better-Auth/Postgres env vars; add root `bun run env:check`; keep `VITE_CONVEX_URL` + Cloudflare secrets |
| Modify | `.github/workflows/pr-validation.yml`         | Remove dead env vars; add root `bun run env:check` and `bun packages/daemon/dist/bin.mjs --help`                     |
| Delete | `.github/workflows/pr-integration.yml`        | Remove dead Postgres/Drizzle integration workflow                                                                    |
| Delete | `.github/workflows/customizer-test.yml`       | Remove template customizer test workflow                                                                             |
| Modify | `apps/fullstack-fn-and-convex/wrangler.jsonc` | Rename Worker to `"notekeeper-web"`                                                                                  |
| Modify | `package.json`                                | Remove `db:*`, `generate:convex-jwt-keys`, `better-auth` catalog entry, and `jose` devDependency                     |
| Modify | `turbo.json`                                  | Remove unused `db:*` and `test:integration*` tasks                                                                   |
| Delete | `scripts/generate-convex-jwt-keys.ts`         | Remove unused Convex Better-Auth JWT helper                                                                          |
| Delete | `scripts/customize.test.ts`                   | Remove orphaned template customizer test                                                                             |
| Delete | `packages/infra-db`                           | Remove unused Postgres/Drizzle package                                                                               |
| Delete | `packages/infra-auth`                         | Remove unused Better-Auth package                                                                                    |
| Delete | `packages/application/src/todos`              | Remove template Todo use cases                                                                                       |
| Delete | `packages/application/src/__tests__`          | Remove unused `ITodoRepository` mock directory                                                                       |
| Modify | `packages/application/tsdown.config.ts`       | Point entry & `.` export to `src/working-memory/index.ts`                                                            |
| Modify | `packages/application/package.json`           | Update exports/main/module/types to `working-memory`                                                                 |
| Delete | `packages/domain/src/constants`               | Remove empty template constants dir (oxlint warning)                                                                 |
| Delete | `packages/domain/src/types`                   | Remove unused Todo pagination/result types                                                                           |
| Delete | `packages/domain/src/schemas`                 | Remove unused Todo schemas                                                                                           |
| Delete | `packages/domain/src/repositories`            | Remove unused `ITodoRepository` interface                                                                            |
| Delete | `packages/domain/src/testing`                 | Remove unused Todo test builder                                                                                      |
| Modify | `packages/domain/tsdown.config.ts`            | Keep only `"working-memory": "src/working-memory/index.ts"` entry                                                    |
| Modify | `packages/domain/package.json`                | Keep only `./working-memory` and `./package.json` exports                                                            |

### Contracts, interfaces and options

- `.github/workflows/deploy-production.yml` GitHub Environment (`production`) contract:
  - Required secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
  - Optional variable: `VITE_CONVEX_URL` (when unset, GitHub expands `${{ vars.VITE_CONVEX_URL }}` to `""`, which Varlock accepts cleanly because `apps/fullstack-fn-and-convex/.env.schema:11` sets `@defaultRequired=false`; `scripts/env-check.ts` scans `apps/*/.env.schema` and never reads `wrangler.jsonc`'s `"name"`).
- `packages/application/tsdown.config.ts` output path stays `dist/working-memory.mjs` and `dist/working-memory.d.mts`, matching existing `@notekeeper/application/working-memory` imports in `packages/daemon`.
- `packages/domain/tsdown.config.ts` output path stays `dist/working-memory.mjs` and `dist/working-memory.d.mts`, matching existing `@notekeeper/domain/working-memory` imports across `application`, `daemon`, `convex-api`, and `fullstack-fn-and-convex`.

### Edge cases

| Case                                                                | Expected behavior                                                                                                                                                       |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_CONVEX_URL` unset (`""`) during `deploy-production.yml` build | `vite build` succeeds cleanly; `ConnectForm` renders empty URL placeholder                                                                                              |
| Removing workspace packages changes `bun.lock`                      | `bun install` refreshes `bun.lock`; `bun install --frozen-lockfile` exits `0`                                                                                           |
| Owner vetoes deleting `infra-db` / `infra-auth` in Draft PR review  | Execute U1 only plus adding `export {};` to `packages/infra-db/src/enums/index.ts` and `packages/domain/src/constants/index.ts`; leave `infra-db` / `infra-auth` intact |

### Existing code to reuse

- `.github/workflows/deploy-production.yml:1-51` and `apps/fullstack-fn-and-convex/package.json:1-14`: preserve `varlock-wrangler deploy` (`bun run deploy`), Bun version `1.3.4`, and `--frozen-lockfile`.

## Decisions

| Decision                                                           | Chosen                                       | Rejected                                                                             | Owner         | Status       |
| ------------------------------------------------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------ | ------------- | ------------ |
| Remove `infra-db`, `infra-auth`, `todos`, and dead domain subpaths | Delete all verified-unused template code now | Keeping dead packages (extra build time & lint warnings; git history preserves them) | agent-default | review-in-PR |
| Cloudflare Worker name in `wrangler.jsonc`                         | `"notekeeper-web"`                           | Keeping `"notekeeper-fullstack-fn-convex"`                                           | agent-default | review-in-PR |
| Keep folder path `apps/fullstack-fn-and-convex/`                   | Keep folder unchanged                        | Renaming to `apps/web` (breaks Varlock/Infisical app tag mapping)                    | agent-default | review-in-PR |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Update GitHub workflows and `wrangler.jsonc` (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `.github/workflows/deploy-production.yml:1-51`, `.github/workflows/pr-validation.yml:1-86`, `apps/fullstack-fn-and-convex/wrangler.jsonc:1-14`, `apps/fullstack-fn-and-convex/.env.schema:1-17`, `apps/fullstack-fn-and-convex/package.json:1-20`
- **TDD first:** Run `grep -rnE "DATABASE_URL|BETTER_AUTH|JWT_" .github/workflows/deploy-production.yml .github/workflows/pr-validation.yml` and confirm hits exist before editing. Also check Draft PR review comments on `plan/prod-readiness` for any owner veto on Worker name or cleanup scope.
- **Edit:** Update `deploy-production.yml`, `pr-validation.yml`, and `wrangler.jsonc`; delete `pr-integration.yml` and `customizer-test.yml`.
- **Check:** `grep -rnE "DATABASE_URL|BETTER_AUTH|JWT_" .github/workflows/ || true` returns empty; `bun run env:check && bun run --cwd apps/fullstack-fn-and-convex build` → exit `0`.
- **Stop & escalate if:** `wrangler.jsonc` build fails Varlock validation or requires `bunx varlock-wrangler types`.

### U2 — Remove unused template packages, scripts, and empty files (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `package.json:1-77`, `turbo.json:1-44`, `packages/application/package.json:1-54`, `packages/application/tsdown.config.ts:1-28`, `packages/domain/package.json:1-57`, `packages/domain/tsdown.config.ts:1-40`
- **TDD first:** Run `bun run lint` and confirm the 2 `no-empty-file` warnings appear before edits. Re-verify zero imports of deleted packages/subpaths across `apps/`, `packages/`, `scripts/`.
- **Edit:** Delete the exact directories/files in `### Files to touch`, update `package.json`, `turbo.json`, `packages/application/*`, and `packages/domain/*`, then run `bun install` to update `bun.lock`.
- **Check:** `bun install --frozen-lockfile && bun run lint` (0 warnings, 0 errors) `&& bun run build:no-cache && bun run verify` → exit `0`.
- **Stop & escalate if:** any active file imports a deleted module or `bun install --frozen-lockfile` fails after lockfile regeneration.

## Acceptance criteria

- [ ] **AC1** `.github/workflows/deploy-production.yml` and `pr-validation.yml` contain zero references to `DATABASE_URL`, `BETTER_AUTH_*`, or `JWT_*`, run `bun run env:check`, and `wrangler.jsonc` names the Worker `"notekeeper-web"` with no `vars` block.
- [ ] **AC2** All listed unused template packages, subpaths, workflows, and scripts are removed and `bun install --frozen-lockfile` exits `0`.
- [ ] **AC3** `bun run lint` exits `0` with `0 warnings and 0 errors`, and `bun run build:no-cache && bun run verify` exits `0`.

## Verification

Run from repo root:

```sh
bun install --frozen-lockfile
bun run lint
bun run build:no-cache
bun run verify
bun run --cwd apps/fullstack-fn-and-convex build
```

- **Before fix:** `bun run lint` reports 2 `no-empty-file` warnings; `deploy-production.yml` and `pr-validation.yml` reference obsolete Better-Auth/Postgres secrets.
- **After fix:** `bun run lint` reports `0 warnings and 0 errors`; all commands above exit `0`.

## Risks & gotchas

- **GitHub Environment secrets:** After merging, verify the `production` environment in GitHub repo Settings has `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` configured before pushing to the `production` branch.
