# 08 — Web App production hardening: N+1 removal, error boundary, connection string, archive, add-note, and devices

| Field                  | Value                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `08`                                                                                                                                                                             |
| **Priority**           | `P1`                                                                                                                                                                             |
| **Wave**               | `Wave 3`                                                                                                                                                                         |
| **Risk**               | 🟡 Medium                                                                                                                                                                        |
| **Depends on**         | `05`                                                                                                                                                                             |
| **Blocks**             | `11`                                                                                                                                                                             |
| **Surface / Evidence** | `Requires before+after capture via cs-capture-evidence (ConnectForm, 360px Sidebar, 1280px Dashboard, SettingsMenu)`                                                             |
| **Workers**            | `Sonnet medium` (React components, error boundary, connection parser, tests) + `Haiku high` (API refs & N+1 removal) — Antigravity: `Hydrogen medium` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `feat/web-app-prod-hardening`                                                                                                                                                    |

## Problem & evidence

Five production UX and efficiency gaps remain in `apps/fullstack-fn-and-convex`:

1. **N+1 subscription storm in Dashboard.** `ThreadRail.tsx` runs `useQueries` over up to 50 threads calling `threads:getWithMemory` just to render open-question and confirmed-decision counts.
2. **Unhandled crash on token rotation / backend error.** No React ErrorBoundary wraps the connected Convex tree; when `NOTEKEEPER_TOKEN` is rotated on Convex, `useQuery(listThreadsRef, { token })` throws `ConvexError("unauthorized")` and crashes the tab with no Reconnect button.
3. **One-click connection string unsupported.** `notekeeper init` prints `notekeeper://connect/<base64url>` (`packages/daemon/src/cli/config-file.ts:66-73`), but `ConnectForm.tsx` only accepts manual URL and token inputs.
4. **No Archive toggle or Add Note UI.** `ThreadRail` has an Active/Archived switch, and Convex supports `threads:setArchived` (Issue `05`) and `memory:humanEdit({ type: "addNote" })`, yet `ThreadMemoryCard` exposes neither action.
5. **Connected machines invisible.** `SettingsMenu.tsx` shows only the Convex URL and theme toggle, not connected machines from `devices:list` (Issue `05`).

**Verified on HEAD (`6cab5d8`):**

- `apps/fullstack-fn-and-convex/src/components/ThreadRail.tsx:163-189` (`useThreadCounts`): opens up to 50 `getWithMemoryRef` subscriptions.
- `apps/fullstack-fn-and-convex/src/components/ThreadWorkspace.tsx:113-157` (`Connected`, `ThreadWorkspace`): renders `useQuery(listThreadsRef, ...)` with no ErrorBoundary.
- `apps/fullstack-fn-and-convex/src/components/ConnectForm.tsx:56-117`: renders only `convex-url` and `notekeeper-token` inputs.
- `apps/fullstack-fn-and-convex/src/lib/api.ts:10-60`: `ThreadDoc` has `archived: boolean`, lacks `openQuestionsCount`/`confirmedDecisionsCount`, `DeviceDoc`, `setArchivedRef`, and `listDevicesRef`.
- `apps/fullstack-fn-and-convex/src/components/ThreadMemoryCard.tsx:163-299`: no Archive/Unarchive button and no Add Note form.
- `apps/fullstack-fn-and-convex/src/components/SettingsMenu.tsx:43-93`: displays only URL, theme button, and Disconnect.

**Concrete failure:** Rotating `NOTEKEEPER_TOKEN` bricks the browser tab until `localStorage` is cleared manually; pasting `notekeeper://connect/...` fails URL validation; opening Dashboard with 50 threads opens 51 Convex subscriptions.

## Objective & scope

**Goal:** Eliminate Dashboard N+1 subscriptions using denormalized thread counts, catch Convex auth/network query errors with a recovery boundary, support `notekeeper://connect/<base64url>` in `ConnectForm`, and wire Archive/Unarchive, Add Note, and Connected Devices in the Web App.

**In scope:**

- Update `src/lib/api.ts` with `openQuestionsCount?: number`, `confirmedDecisionsCount?: number`, `DeviceDoc`, `setArchivedRef`, and `listDevicesRef`.
- Export `parseConnectionString` from `src/lib/connection-store.ts`.
- Create `src/components/ConnectionErrorBoundary.tsx` and wrap `<Connected />` in `ThreadWorkspace.tsx`.
- Update `ConnectForm.tsx` with a dedicated optional `"Connection string"` input and one-shot `#connect=` hash import (cleared via `replaceState`, populates inputs without auto-submitting).
- Remove `useThreadCounts` / `useQueries` from `ThreadRail.tsx` and render `thread.openQuestionsCount ?? 0` and `thread.confirmedDecisionsCount ?? 0`.
- Add `setArchived` in `use-memory-actions.ts`, Archive/Unarchive header button and collapsible `"+ Add note"` inline form in `ThreadMemoryCard.tsx`, and Connected Machines list in `SettingsMenu.tsx`.

**Out of scope:**

- Rebuilding `@notekeeper/web-ui` primitives or changing `.env.schema` / `src/env.generated.ts`.
- Multi-tenant authentication or user accounts.

## Solution design

### Files to touch

| Action | Path                                                                      | Responsibility                                                                                                          |
| ------ | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Modify | `apps/fullstack-fn-and-convex/src/lib/api.ts`                             | Add counts on `ThreadDoc`, `DeviceDoc`, `setArchivedRef`, `listDevicesRef`                                              |
| Modify | `apps/fullstack-fn-and-convex/src/lib/connection-store.ts`                | Export `parseConnectionString` (base64url UTF-8 decode + masked-token rejection)                                        |
| Modify | `apps/fullstack-fn-and-convex/src/lib/connection-store.test.ts`           | Test valid, masked, extra-fields, malformed, and invalid-URL connection strings                                         |
| Modify | `apps/fullstack-fn-and-convex/src/lib/use-memory-actions.ts`              | Add `setArchived(archived: boolean)` mutation wrapper using `sonner` `toast`                                            |
| Modify | `apps/fullstack-fn-and-convex/src/components/ConnectForm.tsx`             | Add optional `"Connection string"` input + one-shot `#connect=` hash parser                                             |
| Create | `apps/fullstack-fn-and-convex/src/components/ConnectionErrorBoundary.tsx` | Class ErrorBoundary catching Convex auth/query errors with Retry + Disconnect                                           |
| Modify | `apps/fullstack-fn-and-convex/src/components/ThreadWorkspace.tsx`         | Wrap `<Connected />` inside `<ConnectionErrorBoundary onDisconnect={disconnect}>`                                       |
| Modify | `apps/fullstack-fn-and-convex/src/components/ThreadRail.tsx`              | Remove `useThreadCounts`/`useQueries`; render `thread.openQuestionsCount ?? 0` / `confirmedDecisionsCount ?? 0`         |
| Modify | `apps/fullstack-fn-and-convex/src/components/ThreadMemoryCard.tsx`        | Add Archive/Unarchive button + collapsible `"+ Add note"` inline form                                                   |
| Modify | `apps/fullstack-fn-and-convex/src/components/SettingsMenu.tsx`            | Render connected devices via `useQuery(listDevicesRef, open ? { token } : "skip")`                                      |
| Modify | `apps/fullstack-fn-and-convex/src/components/ThreadMemoryCard.test.tsx`   | Add tests for Archive, Add Note, `ConnectionErrorBoundary`, `ConnectForm` paste/`#connect=`, and `SettingsMenu` devices |

### Contracts, interfaces and options

Convex contracts established by Issue `05` (exact shapes for `src/lib/api.ts`):

- `ThreadDoc` adds `openQuestionsCount?: number; confirmedDecisionsCount?: number;` (already has `archived: boolean` at `api.ts:20`).
- `DeviceDoc`: `{ machineId: string; hostname: string; platform: string; daemonVersion: string; lastSeenAt: number }`.
- `setArchivedRef = makeFunctionReference<"mutation", { token: string; canonicalThreadId: string; archived: boolean }, { archived: boolean }>("threads:setArchived")`.
- `listDevicesRef = makeFunctionReference<"query", { token: string }, DeviceDoc[]>("devices:list")`.

Component & helper contracts:

- `parseConnectionString(raw: string): { ok: true; convexUrl: string; token: string } | { ok: false; reason: string }`:
  - Trim input; must start with `"notekeeper://connect/"` (else `{ ok: false, reason: "Connection string must start with notekeeper://connect/." }`).
  - Decode base64url segment (`-` -> `+`, `_` -> `/`; reject `seg.length === 0 || seg.length % 4 === 1`; pad to multiple of 4; `atob` -> `Uint8Array` -> `new TextDecoder().decode(...)`); JSON parse must yield a non-null plain object (not array/primitive), ignoring extra keys like `convexSiteUrl`. Any base64/JSON/object error returns `{ ok: false, reason: "That connection string is malformed." }`.
  - Validate `convexUrl` via `validateConvexUrl` (return its `reason` on failure).
  - If `typeof token !== "string" || token.trim() === ""` -> `{ ok: false, reason: "Connection string is missing a token." }`; if `token.includes("****")` -> `{ ok: false, reason: "That connection string has a masked token. Re-run `notekeeper init --show-token`." }`.
- `ConnectForm.tsx`: renders controlled `<Label htmlFor="connection-string">Connection string (optional)</Label>` + `<Input id="connection-string" placeholder="notekeeper://connect/..." />` above URL/Token. On change/paste: if trimmed text starts with `"notekeeper://connect/"`, calls `parseConnectionString` (populating `convexUrl` + `token` and clearing `error` on `ok`, or setting `error` on `!ok`); if non-empty without that prefix, sets `error` on blur. On mount, if `window.location.hash.startsWith("#connect=")`, takes `const raw = hash.slice("#connect=".length)`, strips hash via `window.history.replaceState(null, "", window.location.pathname + window.location.search)`, parses `raw.startsWith("notekeeper://connect/") ? raw : "notekeeper://connect/" + raw`, and populates fields (or sets `error`) without auto-submitting.
- `ConnectionErrorBoundary`: props `{ onDisconnect: () => void; children: ReactNode }`, state `{ error: unknown | null; retryKey: number }`. Unauthorized (`(err as { data?: unknown })?.data === "unauthorized"`) renders `<Alert variant="destructive">` with `"Your Notekeeper token was rejected by Convex."`; other errors show `"Could not load your workspace from Convex."`. Buttons: `"Retry"` (`setState((s) => ({ error: null, retryKey: s.retryKey + 1 }))`, passing `key={this.state.retryKey}` wrapper so `<Connected>` remounts cleanly) and `"Disconnect & reconnect"` (`this.props.onDisconnect()`). Never logs tokens in `componentDidCatch`.
- `use-memory-actions.ts`: `setArchived(archived)` calls `setArchivedMutation({ token, canonicalThreadId, archived })`, `toast.success(archived ? "Thread archived." : "Thread restored.")`, catch -> `toast.error("Could not update archive status.")`.
- `ThreadMemoryCard.tsx`: Header button next to Refresh (`size="xs"`, `variant="outline"`) toggles `setArchived(!thread.archived)` labeled `"Archive"` / `"Unarchive"`. Below Next steps, a `"+ Add note"` toggle button opens an inline form with `<select aria-label="Note kind">` (styled via `ThreadRail.tsx:54-67`; exact options: `<option value="decision">Decision</option>`, `<option value="open_question">Open question</option>`, `<option value="next_step">Next step</option>`, `<option value="parked_topic">Parked topic</option>`, default `"decision"`), `<Input aria-label="Note text" maxLength={240} />`, `"Add"` submit button (disabled while `busy || text.trim() === ""`), and `"Cancel"` button; clears & collapses only on resolved edit (preserves text on error).
- `SettingsMenu.tsx`: uses `useToken()` (`src/lib/convex-provider.tsx:32`) + `useNow(15000)` & `relativeTime` (`src/lib/time.ts:1-23`). Subscribes only when `open === true` (`useQuery(listDevicesRef, open ? { token } : "skip")`); renders `"Connected machines"` heading with `"Loading machines..."` (`undefined`), `"No machines synced yet."` (`[]`), or rows showing `machineId`, `hostname`, `platform`, and `relativeTime(lastSeenAt, now)`.

### Edge cases

| Case                                                               | Expected behavior                                                                                                                                                      |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Masked `notekeeper://connect/...` pasted or passed via `#connect=` | Shows error instructing `notekeeper init --show-token`; hash is still stripped; nothing saved                                                                          |
| Token rotated on Convex while tab is open                          | `ConnectionErrorBoundary` renders `"Your Notekeeper token was rejected by Convex."`; clicking `"Disconnect & reconnect"` clears `localStorage` and shows `ConnectForm` |
| `Add note` submitted with whitespace-only text                     | Submit button disabled; no mutation fired                                                                                                                              |
| `ThreadDoc` from older deployment omits counts                     | `ThreadRail` defaults to `0` without crashing                                                                                                                          |
| `SettingsMenu` closed (`open === false`)                           | Passes `"skip"` to `useQuery(listDevicesRef, ...)` — zero idle subscription                                                                                            |

### Existing code to reuse

- `apps/fullstack-fn-and-convex/src/lib/connection-store.ts:21-38` (`validateConvexUrl`), `apps/fullstack-fn-and-convex/src/lib/convex-provider.tsx:32` (`useToken`), `apps/fullstack-fn-and-convex/src/lib/time.ts:1-23` (`relativeTime`, `useNow`).
- `apps/fullstack-fn-and-convex/src/components/ThreadRail.tsx:54-67` (`styles.select`): exact StyleX recipe for native `<select>`.
- `apps/fullstack-fn-and-convex/src/components/ThreadMemoryCard.test.tsx:10-50`: existing `vi.mock("convex/react", ...)` harness.

## Decisions

| Decision                        | Chosen                                                                                        | Rejected                                                           | Owner         | Status  |
| ------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------- | ------- |
| Connection string URL transport | Hash fragment (`#connect=`) stripped via `replaceState`, populates inputs without auto-submit | Query string (`?connect=`) leaking tokens to server logs / Referer | agent-default | settled |
| Add Note placement              | Compact collapsible inline form inside `ThreadMemoryCard`                                     | Modal dialog (clutters 360px T3 Preview pane)                      | agent-default | settled |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Connection string parser, API refs, and N+1 removal (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `apps/fullstack-fn-and-convex/src/lib/api.ts:1-60`, `apps/fullstack-fn-and-convex/src/lib/connection-store.ts:1-131`, `apps/fullstack-fn-and-convex/src/lib/connection-store.test.ts:1-125`, `apps/fullstack-fn-and-convex/src/components/ThreadRail.tsx:1-328`, `packages/daemon/src/cli/config-file.ts:65-75`, `packages/domain/src/working-memory/memory.ts:1-35`
- **TDD first:** Add tests in `connection-store.test.ts` for valid (with extra `convexSiteUrl`), masked (`****`), malformed base64/JSON/array, missing token, and invalid-URL `notekeeper://connect/...` strings. Confirm failure before editing.
- **Edit:** Implement `parseConnectionString` in `connection-store.ts`; update `api.ts`; remove `useThreadCounts`, `useQueries`, and `getWithMemoryRef` from `ThreadRail.tsx` and render `thread.openQuestionsCount ?? 0` / `thread.confirmedDecisionsCount ?? 0`.
- **Check:** `bun run build --filter='@notekeeper/*' && bun run --cwd apps/fullstack-fn-and-convex test` → exit `0`.
- **Stop & escalate if:** `ThreadRail.tsx` still imports `useQueries` or `getWithMemoryRef` after edit.

### U2 — ErrorBoundary, ConnectForm paste, Archive, Add Note, and Devices UI (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `apps/fullstack-fn-and-convex/src/components/ConnectForm.tsx:1-117`, `apps/fullstack-fn-and-convex/src/components/ThreadWorkspace.tsx:1-157`, `apps/fullstack-fn-and-convex/src/lib/use-memory-actions.ts:1-35`, `apps/fullstack-fn-and-convex/src/lib/convex-provider.tsx:1-76`, `apps/fullstack-fn-and-convex/src/lib/time.ts:1-23`, `apps/fullstack-fn-and-convex/src/components/ThreadMemoryCard.tsx:1-300`, `apps/fullstack-fn-and-convex/src/components/SettingsMenu.tsx:1-93`, `apps/fullstack-fn-and-convex/src/components/ThreadMemoryCard.test.tsx:1-186`
- **TDD first:** Add failing tests in `ThreadMemoryCard.test.tsx` (updating its `vi.mock("convex/react", ...)` to also route `threads:setArchived` and `useQuery` for `devices:list`) for: (1) Archive button calls `threads:setArchived` (`{ archived: true }`); (2) Add Note calls `memory:humanEdit` (`{ type: "addNote", kind: "open_question", text: "..." }`); (3) `ConnectionErrorBoundary` catches an error with `{ data: "unauthorized" }` and calls `onDisconnect`; (4) `ConnectForm` parses pasted `notekeeper://connect/...` and `#connect=` hash (clearing hash); (5) `SettingsMenu` renders mocked `devices:list` when opened.
- **Edit:** Implement `ConnectionErrorBoundary.tsx`, wire in `ThreadWorkspace.tsx`, update `ConnectForm.tsx`, `use-memory-actions.ts`, `ThreadMemoryCard.tsx`, and `SettingsMenu.tsx` using StyleX + existing `@notekeeper/web-ui` (`Button`, `Input`, `Alert`).
- **Check:** `bun run build --filter='@notekeeper/*' && bun run --cwd apps/fullstack-fn-and-convex test && bun run --cwd apps/fullstack-fn-and-convex build` → exit `0`.
- **Stop & escalate if:** StyleX compilation fails or `@notekeeper/web-ui` lacks a required component.

### U3 — Visual verification & full verify (`Sonnet medium` / `Hydrogen medium`)

- **Read:** `apps/fullstack-fn-and-convex/postcss.config.cjs:1-22`
- **TDD first:** Boot `bun run --cwd apps/fullstack-fn-and-convex dev` (port `3004`) and capture before/after screenshots via `cs-capture-evidence` at `360px` and `1280px` (dark & light) for `ConnectForm` (and connected Sidebar/Dashboard/SettingsMenu if a live dev Convex deployment is available; otherwise document connected screenshots in PR `Not verified`).
- **Edit:** Fix any layout overflow (`scrollWidth > clientWidth` at `360px`) or contrast issue found.
- **Check:** `bun run verify && bun run build --filter=fullstack-fn-and-convex` → exit `0`.
- **Stop & escalate if:** `bun run env:check` fails or any StyleX rule is missing in production build output.

## Acceptance criteria

- [ ] **AC1** `ThreadRail.tsx` makes zero `useQueries` / `getWithMemory` calls and displays `openQuestionsCount` and `confirmedDecisionsCount` from `threads:list`.
- [ ] **AC2** Throwing `ConvexError("unauthorized")` inside the connected tree renders `ConnectionErrorBoundary` with working Retry and Disconnect recovery.
- [ ] **AC3** `ConnectForm` decodes valid `notekeeper://connect/<base64url>` strings (and `#connect=` hash, stripping it immediately) and rejects masked tokens with an actionable hint.
- [ ] **AC4** Users can Archive/Unarchive threads, add manual notes (`addNote`), and view connected machines (`devices:list`) in `SettingsMenu`, with zero horizontal overflow at `360px` and `1280px`.

## Verification

Run from repo root:

```sh
bun run build --filter='@notekeeper/*'
bun run --cwd apps/fullstack-fn-and-convex test
bun run --cwd apps/fullstack-fn-and-convex check-types
bun run --cwd apps/fullstack-fn-and-convex build
bun run verify
```

- **Before fix:** New tests in `connection-store.test.ts` and `ThreadMemoryCard.test.tsx` fail; `ThreadRail.tsx` imports `useQueries`.
- **After fix:** All commands exit `0`, zero `useQueries` calls in `ThreadRail.tsx`, and before/after visual captures confirm clean layout.

## Risks & gotchas

- **Never edit `src/env.generated.ts` by hand:** No `.env.schema` change is needed in this issue.
