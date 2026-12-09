# Notekeeper

**Working memory for coding threads.**  
A local-first, zero-hook daemon + BYO Convex realtime board so you can resume any coding-agent thread in 5 seconds — across T3 Code, Claude Code, and multiple machines.

---

## Why Notekeeper?

Most "AI memory" tools optimize for the **LLM's context window** (vector stores, compaction, `CLAUDE.md` injection). Notekeeper optimizes for the **human developer's working memory**.

When you run parallel coding threads or come back to a long design thread the next morning, a thread title is not enough and scrolling 40 messages of diffs and tool output wastes time. Notekeeper keeps a compact, scannable state card for every thread:

- **Brief (2–3 lines):** what this thread is about and exactly where you left off.
- **Decisions (`confirmed` vs `proposed`):** what was actually agreed vs. only suggested, each linked to a short verbatim quote from the source message.
- **Open Questions:** unresolved questions blocking the next step.
- **Next Steps:** concrete immediate actions.

### How it differs from existing tools

| Concern                      | Typical agent memory / hooks tools         | Notekeeper                                                               |
| ---------------------------- | ------------------------------------------ | ------------------------------------------------------------------------ |
| **Primary reader**           | The LLM (context injection)                | **The developer** (human-first working memory)                           |
| **Main chat token overhead** | Injected context + `PostToolUse` observers | **0 tokens added** to your main agent conversation                       |
| **Setup friction**           | Manual lifecycle hooks across tools        | **Zero hooks required** — passive local ingestion                        |
| **Multi-machine sync**       | Paid cloud subscription                    | **BYO Convex ($0 to maintainer, 100% your data)**                        |
| **Repository cleanliness**   | Edits `CLAUDE.md` / repo files             | **Never touches git files** (explicit Export only)                       |
| **LLM credentials**          | Separate API keys                          | **Reuses your logged-in CLI profile** (`claude -p` Haiku / `codex exec`) |

---

## Architecture at a Glance

```mermaid
flowchart LR
  subgraph Machine["Developer Machine (Laptop / Desktop / VPS)"]
    T3["T3 Code\n(statev2.sqlite + WAL)"]
    CC["Claude Code\n(~/.claude/projects/*.jsonl)"]
    subgraph Daemon["@notekeeper/daemon (Bun + Reylo SQLite)"]
      ING["Passive Adapters\n(Host > Provider dedup)"]
      DB[("Local SQLite\ncursors · buffer · cache · outbox")]
      EXT["Ephemeral CLI Extractor\n(claude -p Haiku · 4-layer anti-recursion)"]
      SYNC["Outbox Sync Worker\n(retries + backoff)"]
      ING --> DB --> EXT --> DB --> SYNC
    end
    T3 -. "readonly + WAL watch" .-> ING
    CC -. "byte-offset tail" .-> ING
  end

  subgraph Cloud["User's Own Convex Deployment (BYO Convex)"]
    CVX["@notekeeper/convex-api\nDispatcher · Realtime Queries\n0 LLMs · 0 Raw Transcripts"]
  end

  subgraph UI["Web App (Static / BYO URL + Token)"]
    SIDE["Sidebar Mode\n(T3 Code Preview · 360px)"]
    DASH["Multi-Machine Dashboard\n(All repos & machines)"]
  end

  SYNC -- "Structured patches (~KB)\nScoped token auth" --> CVX
  CVX -- "Realtime subscriptions" --> SIDE
  CVX -- "Realtime subscriptions" --> DASH
  SIDE -- "Human edits\n(editedByHuman=true)" --> CVX
```

Full layered architecture and ADRs live in [`docs/architecture/README.md`](docs/architecture/README.md).

---

## Monorepo Layout

Scaffolded from `monorepo-template` (DDD + Hexagonal Architecture, TypeScript, Bun, Turborepo):

- `packages/domain` — Pure working-memory domain types, Zod contracts, `PatchOp`, and deterministic patch reducer.
- `packages/daemon` — Local Bun daemon (`bun:sqlite` + Reylo): passive T3 Code & Claude Code adapters, ephemeral CLI extractor, cadence scheduler, and outbox sync worker.
- `packages/convex-api` — BYO Convex realtime dispatcher (strictly camelCase modules, scoped token auth, zero LLMs).
- `apps/fullstack-fn-and-convex` — Compact sidebar-first Web App (T3 Code Preview mode + multi-machine dashboard).
- `packages/web-ui` & `packages/tokens` — Shared StyleX UI primitives and design tokens.

---

## Implementation Roadmap (Stacked Plan)

See [`docs/plans/README.md`](docs/plans/README.md) for the full staged build plan:

1. **Layer 0 (Architecture & ADRs):** Layered system blueprint and architectural decision records.
2. **Stage 1 — Domain, Local SQLite (Reylo) & Passive Ingestion:** Domain contracts, SQLite schema/queries, T3 Code `statev2.sqlite` adapter, Claude Code `.jsonl` adapter, ownership deduplication.
3. **Stage 2 — Ephemeral CLI Extractor & Smart Cadence:** Logged-in CLI runner, 4-layer anti-recursion guard, idle debounce + turn batching, anti-false-certainty evaluation harness.
4. **Stage 3 — BYO Convex Dispatcher & Outbox Sync:** Convex schema/mutations/queries, scoped token auth, daemon outbox sync + inbound human-edit reconciliation, `notekeeper init`.
5. **Stage 4 — Sidebar-First Web App & T3 Preview:** BYO connection UX, 360px T3 Preview sidebar, multi-machine dashboard, inline editing, Copy Catchup, and Markdown/ADR export.

---

## Development Commands

```bash
bun install
bun run verify       # lint + format check + env:check + build + check-types + tests
bun run format       # oxfmt --write .
bun run check-types
bun run test
```
