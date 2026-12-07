# Replace `infra-env` with Varlock

Status: GSD spec, written without a design conversation; every assumption is a row below.
Tracker: [NIW2-948](https://linear.app/niway/issue/NIW2-948/notekeeper-replace-infra-env-with-varlock)

## One minute

**Summary.** The template validates environment variables with `@notekeeper/infra-env`, a
49-line package of Zod schemas that each app parses at startup. This change deletes that package
and gives every Cloudflare app a committed `.env.schema` read by [Varlock](https://github.com/dmno-dev/varlock)
(v1.25): types, sensitivity and validation are declared per variable, typed `ENV` access is
generated from the schema, and Varlock's Cloudflare integration delivers the values to the Worker
in dev and on deploy. Sensitive values are redacted from logs and blocked from client bundles.

| #   | Decision                                                                     | Options considered                                                                          | Chosen, and why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Assumed?                                    | ADR                                                   |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------- |
| 1   | Replace the Zod schemas with Varlock                                         | Keep `infra-env`; Varlock alongside Zod; Varlock only                                       | Varlock only. The owner asked for it. It reverses the hub page [varlock-evaluation](https://github.com/csdev19/general-knowledge/blob/main/infra/varlock-evaluation.md) ("evaluated, not the default", 2026-09-18). That page has no explicit reopen condition; its reasons were (a) a Zod schema already exists, (b) two Cloudflare integrations are fragile, (c) the docs lag. (a) is accepted as the cost; (b) is met by Varlock's own `varlock-wrangler` and Vite plugin, which now enforce our no-`.dev.vars` rule themselves; (c) is handled by pinning exact versions and reading the code, not the docs. | Yes, your call                              | [0005](../adr/0005-varlock-for-environment-config.md) |
| 2   | Where schemas live                                                           | Shared `packages/env` imported by path; root `.env.schema` plus per-app; one schema per app | One `.env.schema` per app. Varlock loads from the working directory only and cannot `@import` a package name; the apps share almost no variables; `bun run customize` deletes whole app folders, so a per-app schema leaves nothing to prune.                                                                                                                                                                                                                                                                                                                                                                    | Yes, your call                              | 0005                                                  |
| 3   | Typed access                                                                 | `exposeEnv=global` (augments `varlock/env`); `exposeEnv=local` generated module             | `@generateTsTypes(path=./src/env.generated.ts, exposeEnv=local)`, committed. Each app gets an `ENV` typed to its own schema, nothing merges across apps, and `check-types` works on a fresh clone without running Varlock.                                                                                                                                                                                                                                                                                                                                                                                       | Yes, your call                              | none                                                  |
| 4   | Existing `env` import paths in app code                                      | Rewrite every consumer to import `ENV`; keep the files as re-exports                        | Keep `src/env.ts`, `src/env/server.ts`, `src/env/client.ts` as one-line re-exports of the generated `ENV`, so no consumer changes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Yes, your call                              | none                                                  |
| 5   | Vite apps (web-hono, web-elysia, fullstack-fn-only, fullstack-fn-and-convex) | Keep `cloudflare()` plus Vite's `import.meta.env`; `varlockCloudflareVitePlugin`            | `varlockCloudflareVitePlugin({ viteEnvironment, inspectorPort })` replaces `cloudflare()` (the plugin refuses both). Client values are `@public` and read as `ENV.X`, inlined at build.                                                                                                                                                                                                                                                                                                                                                                                                                          | No, Varlock's Cloudflare integration source | none                                                  |
| 6   | Plain Workers (server-hono, server-elysia)                                   | `varlock freeze`; `varlock run -- wrangler`; `varlock-wrangler` + `init` import             | `import "@varlock/cloudflare-integration/init"` first in the entry, and the `dev`, `deploy` and `cf:gen-types` scripts call `varlock-wrangler`. Non-sensitive values become `--var`, sensitive ones go through a secrets FIFO, nothing is written to disk.                                                                                                                                                                                                                                                                                                                                                       | No, Varlock's Cloudflare integration source | none                                                  |
| 7   | Variable names                                                               | Rename `VITE_*` to unprefixed; keep names                                                   | Keep every name (`VITE_SERVER_URL`, `VITE_CONVEX_URL`, ...): Infisical tags and existing `.env` files keep working.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Yes, your call                              | none                                                  |
| 8   | `.env.example` files                                                         | Keep; delete                                                                                | Delete in the Cloudflare apps: the committed `.env.schema` documents every variable with its type. Mobile and Convex packages keep theirs (out of scope).                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Yes, your call                              | none                                                  |
| 9   | `env:pull` (Infisical)                                                       | Replace with `@varlock/infisical-plugin`; keep                                              | Keep. It writes `.env`, which Varlock reads. Moving to the plugin is a follow-up.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Yes, your call                              | none                                                  |
| 10  | Bun's own `.env` loading                                                     | Leave on; `env = false` in `bunfig.toml`                                                    | `env = false`. Varlock requires it (it refuses Bun < 1.3.3 for this reason), so two loaders never disagree.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | No, Varlock `check-bun-version.ts`          | none                                                  |
| 11  | Release strategy (one PR)                                                    | safe / flag / parallel / expand / contract / direct                                         | `release: direct`. A template has no production traffic; a generated project starts from the new shape.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | No, template repo                           | none                                                  |

**Criteria.**

- [ ] VL-1 `packages/infra-env` no longer exists and no file references `@notekeeper/infra-env`.
- [ ] VL-2 Each of server-hono, server-elysia, web-hono, web-elysia, fullstack-fn-only and
      fullstack-fn-and-convex has a `.env.schema` declaring exactly the variables its old Zod schema
      declared, with the same rules (URL where it was `z.url()`, a comma-separated list for
      `CORS_ORIGIN`, required, sensitive for secrets, `@public` for client values).
- [ ] VL-3 Each of those apps commits `src/env.generated.ts`, and `bun run verify` fails when it is
      stale against the schema.
- [ ] VL-4 `bun run verify` passes on a fresh clone with no `.env` files.
- [ ] VL-5 With a valid `.env`, `varlock load` succeeds in each app; with a required value missing,
      it exits non-zero and names the variable.
- [ ] VL-6 Each Vite app builds (`vite build`) with a valid `.env`, and the client bundle contains no
      sensitive value.
- [ ] VL-7 `bun run customize` still produces a working project for every pattern (its tests pass,
      and the infra-env cleanup step is gone).
- [ ] VL-8 CLAUDE.md, README, `.claude/architecture.md`, the customize skill and the docs site
      describe Varlock, not `infra-env`.

**Open questions.** None block the PR; rows marked `Yes, your call` are the owner's to veto.

**Out of scope.** Mobile apps (Expo has its own `EXPO_PUBLIC_*` handling), the Convex packages,
the desktop apps, replacing `env:pull` with the Infisical plugin, `varlock scan` in the pre-commit
hook, and updating the hub's varlock-evaluation page. Each is a follow-up issue.

## Detail

### Why each app has its own schema

Varlock's loader (`packages/varlock/src/lib/load-graph.ts`) starts from `--path`, then
`package.json` `varlock.loadPath`, then the current directory, and never walks up. Turborepo runs
each task in the app's folder, so the schema has to be reachable from there. `@import` accepts
relative paths only (`npm:` and package names are rejected in `data-source.ts`). The old package
shared one transform (`commaSeparatedList`) and two overlapping server schemas; Varlock's `array`
type replaces the transform, and the overlap is three lines per app.

### File precedence

`.env.schema` < `.env` < `.env.local` < `.env.<currentEnv>` < `.env.<currentEnv>.local` <
`process.env` (`data-source.ts`). The repository's rule stays: dotenv files next to
`wrangler.jsonc`, never `.dev.vars`, never a `vars` block. What changes is who reads them: Varlock,
not Wrangler. The Vite plugin sets `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false` and both the
plugin and `varlock-wrangler` throw when a `.dev.vars` file exists.

### How values reach the Worker

| Shape        | Dev                                                                                         | Deploy                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Vite app     | the plugin merges resolved values into the dev worker's vars, plus the `__VARLOCK_ENV` blob | `varlock-wrangler deploy`: non-sensitive as `--var`, sensitive and the blob via `--secrets-file` FIFO |
| Plain Worker | `varlock-wrangler dev`: `--env-file` FIFO, restarts on `.env*` change                       | same as above                                                                                         |

At runtime `ENV` is a proxy initialised from `__VARLOCK_ENV`; reading it before init or reading an
unknown key throws.

### Failures this must protect against

- A Vite app listing both `cloudflare()` and the Varlock plugin (the plugin throws; keep one).
- A sensitive value reaching a client bundle: secrets stay sensitive, so they are never inlined.
- `check-types` failing on a fresh clone because types are generated only by `varlock load`
  (hence committed generated files, VL-3).
- `verify` failing in CI because required secrets are absent (verify must not call `varlock load`
  against real values; VL-4).
- The integration tests in server-hono, which stub `cloudflare:workers` with `process.env`, losing
  their env: they must load through Varlock too.
- Bun loading `.env` itself and disagreeing with Varlock (`env = false`).
