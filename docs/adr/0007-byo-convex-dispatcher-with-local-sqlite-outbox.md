# ADR 0007 — BYO Convex Dispatcher with Local SQLite Outbox

- **Status:** Proposed
- **Date:** 2026-12-07

## Context

Developers frequently work across multiple machines (laptop, desktop, VPS) and want to resume any thread from a compact web UI (including inside T3 Code's Preview panel) without losing state if the network drops.

Three storage/sync topologies were evaluated:

1. **Local SQLite only:** fast and private, but cannot sync across multiple machines without VPN/Tailscale plumbing.
2. **Maintainer-hosted multi-tenant SaaS:** low friction, but forces the open-source maintainer to pay for other users' storage/bandwidth and assume security liability for developers' private engineering notes.
3. **Local SQLite (outbox + cache) + Bring-Your-Own (BYO) Convex dispatcher:** each user deploys Notekeeper's Convex schema into their own Convex account and connects their daemon(s) and web UI to it.

A key cost/security trap with Convex is syncing raw agent transcripts (5–50 MB per thread, frequently containing source code, diffs, and secrets).

## Decision

1. **Use Local SQLite (`Bun + bun:sqlite + Reylo`) on every machine** as the durable ingestion and offline resilience layer:
   - Stores `cursors`, `threads`, `turns_buffer`, `memory_cache`, `sync_outbox`, and `extractor_runs`.
   - Implements the **Outbox Pattern** with idempotent `patchId`s and exponential backoff retries so network outages or transient Convex errors never drop updates.
2. **Use BYO Convex strictly as a realtime state dispatcher and projection layer:**
   - **Zero LLMs run in Convex** (no provider keys stored in Convex, no action compute bills).
   - **Zero raw transcripts are uploaded to Convex** — only compact structured working memory (`brief`, `decisions`, `openQuestions`, `nextSteps`, short verbatim quotes <= 280 chars; ~3–10 KB per thread).
3. **Authenticate with a scoped `NOTEKEEPER_TOKEN` (not a Convex Deploy Key):**
   - `notekeeper init` generates a random token stored as a Convex env var (`NOTEKEEPER_TOKEN`).
   - All daemon writes and browser reads/edits validate this scoped token (constant-time compare) inside Convex functions. Deploy/admin keys are never exposed to the browser or runtime daemon.
4. **Ship a static-compatible Web App** that connects dynamically to the user's `CONVEX_URL` + scoped token, eliminating the need for every user to host their own frontend.

## Consequences

### Positive

- **$0 infrastructure cost and zero third-party data custody** for the open-source project; every user owns their own Convex data and stays well inside Convex's free tier.
- Instant realtime updates across T3 Code Preview, desktop browsers, and multiple machines without writing custom WebSocket/SSE sync code.
- Resilient offline operation via local SQLite outbox + local memory cache.

### Negative & Mitigations

- **BYO setup friction:** users must have a Convex account and run an initial deploy.
  - _Mitigation:_ provide a guided single-command setup (`notekeeper init`) that deploys `packages/convex-api`, sets `NOTEKEEPER_TOKEN`, prints the connection config, and writes `~/.config/notekeeper/config.json`.
- **Two-way edits:** human edits made in the Web App must be known locally so the extractor doesn't overwrite them.
  - _Mitigation:_ daemon sync pulls human-edited items (`editedByHuman: true`, `stateVersion`) back into local `memory_cache` before running the next extraction.
