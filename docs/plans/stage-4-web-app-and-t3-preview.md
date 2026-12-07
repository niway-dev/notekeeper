# Stage 4 Plan — Compact Sidebar-First Web App & T3 Code Preview Experience

- **Layer:** Layer 5 (`apps/fullstack-fn-and-convex` + `@notekeeper/web-ui`)
- **Prerequisite:** Stage 3 (`docs/03-stage-3-convex-dispatcher-and-sync`)
- **Goal:** Ship a fast, distinctive, ultra-scannable Web App that feels native inside **T3 Code's Preview panel (~360px wide)** and expands cleanly into a **multi-machine dashboard** — letting you resume any thread in under 5 seconds without scrolling chat history.

---

## 1. Template Adaptation & Cleanup (`apps/fullstack-fn-and-convex`)

Adapt the scaffolded `apps/fullstack-fn-and-convex` app cleanly while obeying every repository guardrail in `CLAUDE.md`:

- **Remove unused template boilerplate:**
  - Strip the Todo CRUD demo routes/components and unused Postgres/Better-Auth serverFn wiring (`packages/infra-db`, `packages/infra-auth`) once no routes reference them.
  - Keep the monorepo build pipeline intact: update `.env.schema` and run `bun run env:generate` so `src/env.generated.ts` stays committed and `bun run env:check` passes.
- **StyleX & `web-ui` rules (`CLAUDE.md`):**
  - Keep all three globs in `postcss.config.cjs` (`web-ui/src/components/**/*.tsx`, `web-ui/src/lib/**/*.stylex.ts`, `tokens/stylex/*.stylex.ts`).
  - Place any global reset CSS inside `@layer reset` only.
  - Rebuild `@notekeeper/web-ui` whenever shared primitives change.

---

## 2. BYO Convex Connection Flow (Zero-Hosting Friction)

The Web App works both locally (`bun run dev`) and as a single static deployment where any developer plugs in their own Convex backend:

1. **Connection screen (first visit):**
   - Two inputs: **Convex URL** (`https://<slug>.convex.cloud`) and **Notekeeper Token** (scoped `NOTEKEEPER_TOKEN`, masked input).
   - Validates connection immediately via a lightweight `threads.list` ping before saving to `localStorage`.
   - Also supports optional env defaults (`VITE_CONVEX_URL` for self-hosted deployments) and quick "Switch workspace / Disconnect" in settings.
2. **Dynamic `ConvexReactClient`:** instantiated from the saved `convexUrl` so a single hosted frontend serves any user's BYO Convex deployment without touching maintainer servers.

---

## 3. UI Architecture — Two Responsive Modes with Personality

Design direction: crisp, high-contrast, editorial/technical notebook aesthetic (dark-first with clean light-mode support, monospaced metadata pills for repo/branch/machine, generous scannability, zero bloated chrome).

### Mode A — Sidebar / T3 Code Preview (`320px–420px`)

Optimized specifically to stay open in T3 Code's Preview pane right next to the chat:

- **Compact top bar:**
  - Thread switcher dropdown (auto-selects most recently active thread, with quick filter by repo or `?thread=<canonicalThreadId>` URL param).
  - Source + machine badge (e.g. `t3code · laptop`) + subtle live freshness indicator (`updated 12s ago`) + manual **Refresh** icon button.
- **Card 1 — Brief (_"Where we left off"_):**
  - 2–3 tight sentences readable in 3 seconds. Click to edit inline (`editedByHuman = true`).
- **Card 2 — Decisions:**
  - Visually separates **`Confirmed`** (solid check badge, high contrast) from **`Proposed`** (dashed/amber pill — _"awaiting your OK"_ with 1-click **Confirm** or **Dismiss** buttons).
  - Clicking any decision expands its verbatim **source quote** (`<= 280 chars`) + message reference so you can verify why it exists without hunting through 40 messages.
- **Card 3 — Open Questions:**
  - Highlighted blockers with 1-click **Mark Resolved** (inline resolution note optional).
- **Card 4 — Next Steps (and collapsible Parked Topics):**
  - Checkboxes for immediate actions; parked A/B/C options stay tucked below so side-topics never get lost.
- **Sticky footer actions (2 buttons only):**
  - **Copy Catchup** — copies a clean, structured Markdown resumption block ready to paste into another agent, branch, or machine.
  - **Export MD / ADR** — copies or downloads a formatted decision/spec document (never modifies git files automatically).

### Mode B — Multi-Machine Dashboard (`>= 768px`)

Full-width two-pane workspace when opened in a regular browser tab:

- **Left rail:** search bar (searches across titles, briefs, and decisions) + filters by **`repoKey`**, **`machineId`**, **`source`** (`t3code` / `claude-code`), and **Active / Archived**.
- **Thread list rows:** NOT just titles — each row shows `title`, 1-line `brief` preview, counts of open questions / confirmed decisions, `machineId`, and relative time.
- **Right detail pane:** renders the exact same reusable `<ThreadMemoryCard />` component used in Sidebar Mode (single UI source of truth).

---

## 4. Catchup & Export Format (`packages/domain/src/working-memory/format.ts`)

Pure formatters shared between Web App and future CLI:

- `formatCatchupMarkdown(thread, state)`: concise handoff block (`# Context: <title>`, `## Where we left off`, `## Confirmed decisions`, `## Open questions`, `## Next steps`) — ~20–40 lines max, ready to paste into any coding agent on any machine.
- `formatAdrMarkdown(thread, state)`: ADR-flavored Markdown including confirmed decisions, rejected/superseded alternatives, and verbatim source quotes.

---

## 5. Planned File Map

```text
packages/domain/src/working-memory/
  format.ts
  format.test.ts

apps/fullstack-fn-and-convex/src/
  lib/
    connection-store.ts          # BYO convexUrl + scoped token persistence
    convex-provider.tsx          # dynamic ConvexReactClient wrapper
  components/
    ConnectForm.tsx
    ThreadSwitcher.tsx
    ThreadMemoryCard.tsx         # shared between 360px Sidebar & Dashboard
    DecisionRow.tsx              # confirmed vs proposed + expandable source quote
    InlineEditableBrief.tsx
    ExportActions.tsx            # Copy Catchup + Export ADR
  routes/
    index.tsx                    # responsive Sidebar (<768px) / Dashboard (>=768px)
    thread.$threadId.tsx         # deep link for T3 Code Preview (?thread=...)
```

---

## 6. Verification & 7-Day Real Dogfooding Gate

- [ ] Unit tests cover `formatCatchupMarkdown`, `formatAdrMarkdown`, `connection-store`, and `<ThreadMemoryCard />` interactions (`Confirm` proposed decision, inline brief edit, source quote reveal, `editedByHuman` lock badge).
- [ ] Visual/responsive verification at **360px** (T3 Code Preview width) and **1280px** (Multi-Machine Dashboard) in both dark and light themes with zero horizontal overflow.
- [ ] `bun run verify` passes 100% cleanly.
- [ ] **Real dogfooding test (1 week inside T3 Code + Claude Code):**
  - Run `notekeeper up` locally against your own BYO Convex deployment and keep the Web App open in T3 Code Preview.
  - Measure on real multi-turn / multi-day threads:
    1. Can you resume a thread in <10 seconds from the `Brief + Decisions + Open Questions` without scrolling history?
    2. Are false confirmations at **0** on exploratory turns?
    3. Does multi-machine resume (Copy Catchup on laptop after working on desktop) work seamlessly?
  - Only after passing this gate, schedule post-v0 follow-ups: terminal TUI (`nk watch`), Codex/OpenCode adapters, Ollama provider, and visual `memoryPatches` diff timeline.
