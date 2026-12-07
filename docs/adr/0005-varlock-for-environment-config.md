# ADR 0005 — Varlock declares, validates and delivers environment config, not Zod schemas

- **Status:** proposed
- **Date:** 2026-12-03
- **Applies to:** `apps/server-hono`, `apps/server-elysia`, `apps/web-hono`, `apps/web-elysia`,
  `apps/fullstack-fn-only`, `apps/fullstack-fn-and-convex`; removes `packages/infra-env`
- **Implemented in:** the PR that adds this ADR (not merged yet)
- **Spec:** [2026-12-03-varlock-env-design](../specs/2026-12-03-varlock-env-design.md)

## Context

Each Cloudflare app parsed its environment with a Zod schema from `@notekeeper/infra-env`.
That gave validation at startup and nothing else: no record of which values are secret, no
protection against a secret reaching a client bundle or a log line, and a separate `.env.example`
per app that drifted from the schema. Wrangler loaded the dotenv files in dev; deploys relied on
values being set in the Cloudflare dashboard by hand.

The general-knowledge hub page
[varlock-evaluation](https://github.com/csdev19/general-knowledge/blob/main/infra/varlock-evaluation.md)
set Varlock aside on 2026-09-18 because the Zod schema already existed, because Workers need two
integrations (Vite and plain Wrangler), and because the docs lagged the code. The owner reopened
the choice in December 2026 and asked for Varlock as the template default.

## Decision

1. **Every Cloudflare app owns a committed `.env.schema`.** It declares each variable's type,
   whether it is required, and whether it is sensitive (`@defaultSensitive=true`; client values
   are `@public`). It replaces the app's `.env.example`.
2. **Typed access is generated, per app, and committed:**
   `@generateTsTypes(path=./src/env.generated.ts, exposeEnv=local)`. Code reads `ENV.X` through
   the app's existing `env` module. `verify` fails on a stale generated file.
3. **Vite apps use `varlockCloudflareVitePlugin`** in place of `cloudflare()`. **Plain Workers**
   import `@varlock/cloudflare-integration/init` first and run Wrangler through `varlock-wrangler`
   (`dev`, `deploy`, `types`).
4. **Varlock, not Wrangler, reads the dotenv files.** The rules stay: `.env` then `.env.local`
   next to `wrangler.jsonc`, never `.dev.vars` (Varlock now refuses it), never a `vars` block.
5. **Bun's own `.env` loading is off** (`env = false` in `bunfig.toml`).
6. **Versions are pinned exactly** in the root catalog and checked against the installed source,
   not the website, when a decorator is added.

## Alternatives rejected

- **Keep `infra-env` (Zod).** It validates, but cannot mark a value secret, redact it, keep it out
  of the client bundle, or deliver it to a deploy. Every project rebuilt those pieces by hand.
- **Varlock beside Zod.** Two declarations of the same variables drift; the hub page called this
  "a downgrade dressed as an upgrade".
- **A shared schema package.** Varlock loads from the working directory and `@import` takes only
  relative paths, so a package would be imported as `../../packages/env/`, coupling every app to a
  folder `bun run customize` may delete.
- **`exposeEnv=global` types.** All apps would augment one `varlock/env` module; one app's keys
  would type-check in another.
- **`varlock freeze` for the plain Workers.** It writes an encrypted file to ship; `varlock-wrangler`
  sends values as flags and a FIFO and writes nothing.

## Consequences

- Deploys must go through `varlock-wrangler deploy` (the `deploy` scripts already do). A bare
  `wrangler deploy` ships a Worker without `__VARLOCK_ENV`, and the first `ENV` read throws.
- In `vite dev` every value, sensitive or not, is a plain Worker var. On deploy, non-sensitive
  values are visible Cloudflare vars and sensitive ones are secrets.
- A new variable is added in two places: the schema and the code that reads it. The generated file
  is rewritten by `varlock load` or `varlock codegen` in that app.
- `customize` loses its infra-env pruning step: deleting an app deletes its schema.
- Varlock is a young dependency that releases often. A breaking change lands in six apps at once.

## Not done here

- The Infisical plugin replacing `bun run env:pull`.
- `varlock scan` in the Lefthook pre-commit.
- Mobile (Expo) and Convex packages, which keep their own env handling.
- Updating the hub page to say the template now uses Varlock.

## What would reopen this

- Varlock's Cloudflare integration stops supporting either app shape (Vite plugin or plain
  Wrangler), or a release breaks `verify` and no fix ships within a release cycle.
- Cloudflare ships first-party typed, sensitivity-aware env config for Workers that covers the
  same ground without a separate CLI.
- The maintenance cost (two integrations, generated files) is measured to exceed what the
  redaction and leak checks have caught.
