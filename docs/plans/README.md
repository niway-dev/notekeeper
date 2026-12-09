# Notekeeper — Staged Implementation Plans

This directory holds the stacked implementation specs for building Notekeeper layer by layer. Each stage corresponds to a dedicated Draft PR stacked cleanly on top of the architecture baseline so implementation can proceed sequentially with strict verification gates.

## Stack Overview

| Order       | Branch                                       | Scope                                                                                                                                             | Primary Packages                                  |
| ----------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Layer 0** | `docs/00-architecture`                       | System architecture by layers, core ADRs (`0006`–`0008`), roadmap                                                                                 | `docs/`, `README.md`                              |
| **Stage 1** | `docs/01-stage-1-domain-and-local-ingestion` | Domain contracts & patch reducer, Bun + Reylo SQLite store, passive T3 Code + Claude Code adapters, ownership dedup                               | `packages/domain`, `packages/daemon`              |
| **Stage 2** | `docs/02-stage-2-extractor-and-cadence`      | Wachiman-style logged-in CLI extractor, 4-layer anti-recursion, smart cadence scheduler, anti-false-certainty eval harness                        | `packages/daemon`, `packages/application`         |
| **Stage 3** | `docs/03-stage-3-convex-dispatcher-and-sync` | BYO Convex schema/mutations/queries (camelCase), scoped token auth, outbox sync worker, inbound human-edit reconciliation, `notekeeper init`      | `packages/convex-api`, `packages/daemon`          |
| **Stage 4** | `docs/04-stage-4-web-app-and-t3-preview`     | Compact sidebar-first Web App (360px T3 Preview + Multi-Machine Dashboard), BYO connection UX, inline editing, Copy Catchup & Markdown/ADR export | `apps/fullstack-fn-and-convex`, `packages/web-ui` |

## Cross-Stage Rules

- **One definition of green:** every implementation PR must pass `bun run verify` (`oxlint`, `oxfmt --check .`, `env:check`, `build`, `check-types`, `test`).
- **Real fixtures over mocks:** Stage 1 adapters must be tested against synthetic SQLite (`statev2.sqlite` schema) and `.jsonl` fixtures matching real T3 Code and Claude Code layouts.
- **No premature scope creep:** Terminal TUI (`nk watch`), Codex/OpenCode adapters, Ollama provider, and automated thread branching are intentionally deferred to post-v0 milestones once the T3 Code + Claude Code + Web App loop proves daily value.
