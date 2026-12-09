# 05 — Convex read model: denormalized counts, item search, archive toggle, and devices list

| Field                  | Value                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **ID**                 | `05`                                                                                                                                                   |
| **Priority**           | `P1`                                                                                                                                                   |
| **Wave**               | `Wave 2`                                                                                                                                               |
| **Risk**               | 🟢 Low                                                                                                                                                 |
| **Depends on**         | `04`                                                                                                                                                   |
| **Blocks**             | `08`                                                                                                                                                   |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                                        |
| **Workers**            | `Sonnet medium` (Convex schema/queries/mutations/tests) + `Haiku high` (full verify check) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `feat/convex-read-model-counts-search-devices`                                                                                                         |

## Problem & evidence

Four read-model limitations degrade scalability and completeness of the Convex backend for the Web App:

1. **N+1 subscription storm for row counts.** `threads.list` returns `threads` rows without item counts, forcing `apps/fullstack-fn-and-convex/src/components/ThreadRail.tsx:166-189` to open up to 50 simultaneous `threads:getWithMemory` subscriptions just to display open-question and confirmed-decision badges.
2. **Search misses decisions and items.** `threads.list` only matches `search` against `thread.title` and `thread.brief`, ignoring `memoryItems` text (decisions, open questions, next steps).
3. **No way to archive/unarchive threads from the UI.** `threads.list` supports `archived?: boolean`, but no `threads.setArchived` mutation exists.
4. **Connected machines are invisible.** `patches.ts` maintains the `devices` table, but no `devices.list` query exists to show active/stale machines in the Web App.

**Verified on HEAD (`6cab5d8`):**

- `packages/convex-api/convex/schema.ts:20-39` (`threads`): lacks `openQuestionsCount`, `confirmedDecisionsCount`, and `itemsSearchText`.
- `packages/convex-api/convex/threads.ts:9-40` (`list`): filters `thread.title` and `thread.brief` only; no `setArchived` mutation.
- `packages/convex-api/convex/store.ts:135-143` (`applyPatchToThread`): patches `threads` with `brief`, `stateVersion`, `updatedAt`, but computes no summary counts or search text.
- `packages/convex-api/convex/schema.ts:72-78` (`devices`): table exists with `byMachineId` index, but no `convex/devices.ts` query module exists.
- `packages/convex-api/convex/_generated/api.d.ts:11-31`: enumerates modules `auth`, `http`, `memory`, `patches`, `store`, `threads` (must add `devices`).

**Concrete failure:** Opening the Dashboard with 50 threads opens 51 Convex live queries, searching for a confirmed decision phrase returns 0 threads, and the "Archived" tab cannot be populated from the UI.

## Objective & scope

**Goal:** Denormalize `openQuestionsCount`, `confirmedDecisionsCount`, and `itemsSearchText` on `threads` inside `applyPatchToThread`, search across `itemsSearchText` in `threads.list`, add `threads.setArchived`, and expose `devices.list`.

**In scope:**

- Add optional `openQuestionsCount`, `confirmedDecisionsCount`, and `itemsSearchText` fields to `threads` in `packages/convex-api/convex/schema.ts`.
- Compute and persist all three fields on every `applyPatchToThread` write in `packages/convex-api/convex/store.ts`.
- Update `threads.list` in `packages/convex-api/convex/threads.ts` to match `needle` (lowercased) against `title`, `brief`, and `(thread.itemsSearchText ?? "").toLowerCase()`, and map each returned thread with `openQuestionsCount: thread.openQuestionsCount ?? 0` and `confirmedDecisionsCount: thread.confirmedDecisionsCount ?? 0` (so `patches.ts` needs no changes).
- Add `threads.setArchived` mutation (`{ token, canonicalThreadId, archived }`) in `packages/convex-api/convex/threads.ts`.
- Create `packages/convex-api/convex/devices.ts` with `devices.list` query (`{ token }`) ordered by `lastSeenAt` descending, and add `devices` to `packages/convex-api/convex/_generated/api.d.ts`.

**Out of scope:**

- Updating `apps/fullstack-fn-and-convex` to consume these fields (Issue `08`).
- Full-text Convex search indexes (`searchIndex`) — substring match on bounded `itemsSearchText` (<= 8000 chars) keeps zero extra index overhead and matches existing `title`/`brief` semantics.

## Solution design

### Files to touch

| Action | Path                                             | Responsibility                                                                                         |
| ------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Modify | `packages/convex-api/convex/schema.ts`           | Add optional `openQuestionsCount`, `confirmedDecisionsCount`, `itemsSearchText` on `threads`           |
| Modify | `packages/convex-api/convex/store.ts`            | Compute and persist counts and `itemsSearchText` in `applyPatchToThread`                               |
| Modify | `packages/convex-api/convex/threads.ts`          | Match `itemsSearchText` in `threads.list`, normalize default counts `0`, add `setArchived` mutation    |
| Create | `packages/convex-api/convex/devices.ts`          | Expose token-authenticated `devices.list` query sorted by `lastSeenAt DESC`                            |
| Modify | `packages/convex-api/convex/_generated/api.d.ts` | Add `import type * as devices from "../devices.js"` and `devices: typeof devices` in `fullApi`         |
| Create | `packages/convex-api/tests/readModel.test.ts`    | Test counts updates across extractor + human edits, decision search, `setArchived`, and `devices.list` |

### Contracts, interfaces and options

```ts
// packages/convex-api/convex/schema.ts (additions to threads table)
openQuestionsCount: v.optional(v.number()),
confirmedDecisionsCount: v.optional(v.number()),
itemsSearchText: v.optional(v.string()),
```

- Count formulas in `store.ts:applyPatchToThread` over `next.items` (domain literals verified in `packages/domain/src/working-memory/memory.ts:3-29`):
  - `openQuestionsCount = next.items.filter((i) => i.kind === "open_question" && i.status === "open").length`
  - `confirmedDecisionsCount = next.items.filter((i) => i.kind === "decision" && i.status === "confirmed").length`
  - `itemsSearchText = next.items.map((i) => i.text).join("\n").slice(0, 8000)`
- `threads.list`:
  - Matches `needle` (already lowercased at `threads.ts:25`) against `thread.title.toLowerCase().includes(needle) || thread.brief.toLowerCase().includes(needle) || (thread.itemsSearchText ?? "").toLowerCase().includes(needle)`.
  - Maps returned rows via `.map((thread) => ({ ...thread, openQuestionsCount: thread.openQuestionsCount ?? 0, confirmedDecisionsCount: thread.confirmedDecisionsCount ?? 0 }))`.
- `threads.setArchived`:
  ```ts
  export const setArchived = mutation({
    args: { token: v.string(), canonicalThreadId: v.string(), archived: v.boolean() },
    handler: async (ctx, args) => {
      assertToken(args.token);
      const thread = await findThread(ctx, args.canonicalThreadId);
      if (thread === null) throw new ConvexError("thread_not_found");
      await ctx.db.patch(thread._id, { archived: args.archived, updatedAt: Date.now() });
      return { archived: args.archived };
    },
  });
  ```
- `devices.list` (`packages/convex-api/convex/devices.ts`, strictly camelCase):

  ```ts
  import { query } from "./_generated/server";
  import { v } from "convex/values";
  import { assertToken } from "./auth";

  export const list = query({
    args: { token: v.string() },
    handler: async (ctx, args) => {
      assertToken(args.token);
      const rows = await ctx.db.query("devices").collect();
      return rows.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    },
  });
  ```

### Edge cases

| Case                                                                                                          | Expected behavior                                                                                       |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Existing `threads` doc created before schema addition (or thread with 0 ops) lacks counts / `itemsSearchText` | `threads.list` maps missing counts to `0` and treats missing `itemsSearchText` as `""` without throwing |
| Human confirms a `proposed` decision via `memory.humanEdit`                                                   | `applyPatchToThread` recomputes `confirmedDecisionsCount` (+1) immediately                              |
| Human resolves an `open_question` or deletes a confirmed decision                                             | Counts decrement immediately; `itemsSearchText` drops deleted text                                      |
| `threads.setArchived` called with invalid token or missing thread                                             | Throws `ConvexError("unauthorized")` or `ConvexError("thread_not_found")`                               |
| `devices.list` called with invalid token                                                                      | Throws `ConvexError("unauthorized")`                                                                    |

### Existing code to reuse

- `packages/convex-api/convex/store.ts:135-143` (`applyPatchToThread`): single write path for both extractor patches and human edits.
- `packages/convex-api/tests/patches.test.ts:1-60`: uses `import.meta.glob("../convex/**/*.ts")` with `convexTest(schema, modules)`, which automatically discovers `convex/devices.ts`.

## Decisions

| Decision                                     | Chosen                                                                                       | Rejected                                                          | Owner         | Status  |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------- | ------- |
| Denormalized count fields optional in schema | `v.optional(v.number())` + `?? 0` normalization in `threads.list`                            | Required fields (breaks existing deployed rows without migration) | agent-default | settled |
| Item search implementation                   | Case-insensitive substring match over bounded `itemsSearchText` (<= 8000 chars) on `threads` | Scanning `memoryItems` per thread in `threads.list` (N+1 reads)   | agent-default | settled |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Implement denormalized counts, search, `setArchived`, `devices.list`, and `api.d.ts` (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `packages/convex-api/convex/schema.ts:1-79`, `packages/convex-api/convex/store.ts:1-144`, `packages/convex-api/convex/threads.ts:1-86`, `packages/convex-api/convex/memory.ts:1-105`, `packages/convex-api/convex/patches.ts:90-105`, `packages/convex-api/convex/auth.ts:1-39`, `packages/convex-api/convex/_generated/api.d.ts:1-59`, `packages/convex-api/tests/patches.test.ts:1-60`, `packages/domain/src/working-memory/memory.ts:1-87`
- **TDD first:** Create `packages/convex-api/tests/readModel.test.ts` (mirroring `import.meta.glob("../convex/**/*.ts")` from `patches.test.ts:7-9` and seeding threads/devices via `api.patches.applyFromDaemon` + `api.memory.humanEdit`) testing: (1) `threads.list` returns accurate `openQuestionsCount` & `confirmedDecisionsCount` after daemon sync and human confirm/resolve/remove; (2) `threads.list({ search: "postgresql" })` matches `"Use PostgreSQL"` appearing only inside a confirmed decision; (3) `threads.setArchived` moves a thread between active and archived views and rejects invalid token/missing thread; (4) `devices.list` returns devices sorted by `lastSeenAt DESC` and rejects invalid tokens. Confirm tests fail before edits.
- **Edit:** Update `schema.ts`, `store.ts`, `threads.ts`, create `packages/convex-api/convex/devices.ts`, and update `packages/convex-api/convex/_generated/api.d.ts` (keeping alphabetical import order: `auth`, `devices`, `http`, `memory`, `patches`, `store`, `threads` using `../devices.js` matching existing lines `11-16`).
- **Check:** `bun run build --filter=@notekeeper/domain && bun run --cwd packages/convex-api check-types && bun run --cwd packages/convex-api test` → exit `0`.
- **Stop & escalate if:** `store.ts:applyPatchToThread` signature or `threads.ts:list` return shape breaks any assertion in `tests/patches.test.ts`.

### U2 — Verify module paths and full workspace suite (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `packages/convex-api/tests/modulePaths.test.ts:1-33`
- **TDD first:** Run `bun run --cwd packages/convex-api test` and confirm `modulePaths.test.ts`, `patches.test.ts`, and `readModel.test.ts` all pass.
- **Edit:** Format edited files with `bun run format` if `oxfmt --check .` flags formatting.
- **Check:** `bun run verify` → exit `0`.
- **Stop & escalate if:** `modulePaths.test.ts` flags any file under `packages/convex-api/convex/`.

## Acceptance criteria

- [ ] **AC1** `threads.list` returns `openQuestionsCount` and `confirmedDecisionsCount` directly without querying `memoryItems`.
- [ ] **AC2** `threads.list({ search })` matches case-insensitive substrings inside `title`, `brief`, and `memoryItems` text.
- [ ] **AC3** `threads.setArchived` toggles `threads.archived` with token auth and `thread_not_found` validation.
- [ ] **AC4** `devices.list` returns connected devices ordered by `lastSeenAt DESC` and rejects unauthorized callers.

## Verification

Run from repo root:

```sh
bun run build --filter=@notekeeper/domain
bun run --cwd packages/convex-api check-types
bun run --cwd packages/convex-api test
bun run verify
```

- **Before fix:** `tests/readModel.test.ts` fails (`api.devices` missing, `threads.setArchived` missing, counts undefined, decision search misses).
- **After fix:** All Convex tests (`modulePaths`, `patches`, `readModel`), type checks, and `bun run verify` exit `0`.

## Risks & gotchas

- **Regenerating `_generated/api.d.ts`:** Running live `npx convex codegen` / `npx convex dev` will regenerate `_generated/api.d.ts` automatically; updating it in U1 keeps offline `tsc` and CI green immediately.
