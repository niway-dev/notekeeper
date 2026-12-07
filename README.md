# notekeeper

A Fullstack serverFn + Convex (apps/fullstack-fn-and-convex) monorepo, scaffolded from monorepo-template — DDD + Hexagonal
Architecture, TypeScript, Bun, and Turborepo.

## Getting Started

```bash
bun install
# fill in each app's .env (or .env.local) next to its .env.schema, or run `bun run env:pull`
bun run db:push
bun run dev
```

## Apps

- `apps/fullstack-fn-and-convex`

Shared packages live in `packages/`: application, config, convex-api, domain, infra-auth, infra-db, web-ui.

## Scripts

- `bun run dev` — start the app(s) in development
- `bun run build` — build for production
- `bun run check-types` — typecheck · `bun run test` — tests
- `bun run lint` / `bun run format` — lint / format
- `bun run db:push` / `db:studio` / `db:generate` / `db:migrate` — database

## Architecture

DDD + Hexagonal, layer-first packages. The dependency rule is strict:
`domain <- application <- infra-*`, and only apps wire them together. See
`CLAUDE.md` and `.claude/architecture.md`.
