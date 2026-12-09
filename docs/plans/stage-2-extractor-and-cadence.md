# Stage 2 Plan — Ephemeral CLI Extractor, 4-Layer Anti-Recursion & Smart Cadence

- **Layer:** Layer 3 (`@notekeeper/application` ports + `@notekeeper/daemon` extractor & scheduler)
- **Prerequisite:** Stage 1 (`docs/01-stage-1-domain-and-local-ingestion`)
- **Goal:** Convert buffered `NormalizedTurn`s into high-trust, compact working-memory patches using the developer's already-authenticated CLI profile (zero separate API keys), strictly guarded against self-recursion and false certainty.

---

## 1. Application Port (`packages/application`)

Define the provider-agnostic extraction boundary:

```ts
export interface ExtractionInput {
  canonicalThreadId: string;
  threadTitle: string;
  repoKey: string;
  currentState: WorkingMemoryState;
  bufferedTurns: NormalizedTurn[]; // already stripped of tool blobs
}

export interface ExtractionOutput {
  ops: PatchOp[];
  provider: string;
  model: string;
  durationMs: number;
}

export interface ExtractorPort {
  readonly name: string;
  extract(input: ExtractionInput, signal?: AbortSignal): Promise<ExtractionOutput>;
}
```

---

## 2. Default Provider — Logged-In Claude CLI (`packages/daemon/src/extractor/claude-cli.ts`)

Follows the hardened subprocess pattern proven in `wachiman`:

### Invocation Contract

```bash
claude -p \
  --model haiku \
  --effort low \
  --tools "" \
  --no-session-persistence \
  --output-format json \
  --json-schema '<EXTRACTION_JSON_SCHEMA>'
```

- **Prompt delivery:** piped via `stdin` (avoids OS argv length limits and keeps prompt text out of `ps`).
- **Environment hardening (`CHILD_ENV_ALLOWLIST`):** inherit ONLY `PATH`, `HOME`, `TMPDIR`, `TERM`, `LANG`, `CLAUDE_CONFIG_DIR` (plus Windows equivalents `USERPROFILE`, `USERNAME`, `SystemRoot`, `SystemDrive`, `APPDATA`, `LOCALAPPDATA`, `PATHEXT` when on win32). Never pass arbitrary shell env vars, proxies, or `NOTEKEEPER_TOKEN`.
- **Timeout:** 45s hard timeout with `SIGTERM` → `SIGKILL` cleanup.
- **Output parsing:** parse CLI JSON envelope, extract `structured_output`, validate strictly against `ExtractionResultSchema` (Zod). Invalid output throws `ExtractorParseError` without mutating `memory_cache` or marking `turns_buffer` extracted.
- **Future extensibility:** leave stub/interface slots for `codex-cli` (`codex exec` ephemeral/low) and `ollama` (`http://localhost:11434/v1`) configurable in `~/.config/notekeeper/config.json`.

---

## 3. 4-Layer Anti-Recursion Contract

| Layer                                  | Mechanism                                                                                                                                      | Enforcement Point                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **1. CLI ephemeral flag**              | Always pass `--no-session-persistence` (Claude) / ephemeral mode (Codex)                                                                       | `claude-cli.ts` argv builder (asserted in unit test) |
| **2. Isolated `cwd`**                  | Subprocess runs in `${XDG_STATE_HOME}/notekeeper/worker-sandbox` (auto-created empty dir)                                                      | `spawn` `cwd` + adapter `cwd` blocklist              |
| **3. Prompt sentinel**                 | Prompt opens with `[NOTEKEEPER_INTERNAL_EXTRACT_V1]`                                                                                           | All adapters drop any turn matching sentinel         |
| **4. Single-flight + circuit breaker** | In-memory lock per `canonicalThreadId` + SQLite `extractor_runs` cooldown (min 15s between runs; pause thread 5m after 3 consecutive failures) | `scheduler.ts`                                       |

---

## 4. Anti-False-Certainty Prompt & Patch Rules

The system instructions passed to Haiku enforce strict epistemic discipline:

1. **Input is O(1):** send only `currentState` (compact JSON of `brief` + active `items`, flagging `editedByHuman: true` items as **READ-ONLY**) + `bufferedTurns` (user text + assistant final text, truncated per message at 4,000 chars).
2. **`brief` (2–3 sentences max):** rewrite only when the thread's focus or outcome meaningfully moved; must make the thread intelligible _without_ relying on the title.
3. **`confirmed` vs `proposed` decisions:**
   - Emit `status: "confirmed"` **ONLY** when the user explicitly approved, chose, or instructed it in the buffered turns (e.g., _"yes, let's use Convex"_, _"go with option B"_).
   - When the assistant proposed an approach or the user said _"explore X / let's think about X"_, emit `status: "proposed"` — **never** `"confirmed"`.
   - When a later turn reverses an earlier decision, emit `{ op: "resolve", itemId, status: "superseded" }` and add the new decision.
4. **Mandatory provenance:** every `add` / `update` op MUST include `sourceRef.messageId` (from the provided turn IDs) and a verbatim `quote` <= 280 chars. The validator drops any op whose `messageId` is not in the provided `bufferedTurns`.
5. **No-op is valid:** if the buffered turns contain only routine small talk or status chatter with no state change, return `{ ops: [] }` and mark turns extracted without enqueueing an outbox patch.

---

## 5. Smart Cadence Scheduler (`packages/daemon/src/extractor/scheduler.ts`)

Runs inside the daemon event loop (non-blocking):

- **Trigger 1 — Idle debounce (`45_000ms`, configurable):** after the latest turn arrives for a thread, wait 45s of quiet time before running 1 batched extraction on all unextracted turns for that thread.
- **Trigger 2 — Turn ceiling (`4` turns, configurable):** if 4 unextracted turns accumulate without a 45s pause, flush immediately so long active sessions stay reasonably current.
- **Trigger 3 — Manual refresh:** CLI (`notekeeper refresh <threadId>`) or Convex refresh signal bypasses debounce and extracts immediately.
- **Atomic SQLite commit:** inside a single `bun:sqlite` transaction:
  1. Apply `PatchBatch` via `@notekeeper/domain`'s `applyMemoryPatch` against `memory_cache`.
  2. Mark consumed `turns_buffer` rows `extracted_at = now`.
  3. Update `memory_cache` (`state_json`, `state_version`).
  4. If `appliedOps.length > 0`, insert one idempotent row into `sync_outbox`.
  5. Record row in `extractor_runs`.

---

## 6. Planned File Map

```text
packages/application/src/working-memory/
  ports.ts
  extract-thread-memory.ts
  extract-thread-memory.test.ts

packages/daemon/src/extractor/
  prompt.ts
  schema.ts
  spawn.ts
  claude-cli.ts
  scheduler.ts
  claude-cli.test.ts
  anti-recursion.test.ts
  scheduler.test.ts
  eval/
    golden-turns.json        # 20-30 realistic turns (reversals, exploratory "don't decide yet", etc.)
    run-eval.ts              # offline scorecard: false confirmations, missed reversals, latency
```

---

## 7. Verification & Acceptance Criteria

- [ ] `claude-cli.test.ts` (mocked subprocess) verifies exact argv flags (`--no-session-persistence`, `--tools ""`, `--model haiku`, `--effort low`, `--json-schema`), strict `CHILD_ENV_ALLOWLIST`, timeout handling, and malformed JSON rejection without advancing `extracted_at`.
- [ ] `anti-recursion.test.ts` proves all 4 layers independently prevent self-ingestion even if a mock subprocess writes a `.jsonl` file.
- [ ] `scheduler.test.ts` verifies 45s idle debounce batching, 4-turn ceiling flush, single-flight locking, circuit breaker after 3 failures, and atomic SQLite commit (`turns_buffer` + `memory_cache` + `sync_outbox`).
- [ ] Golden eval harness (`eval/run-eval.ts`) runs on demand against live Haiku and enforces **0 material false confirmations** on exploratory turns before shipping defaults.
- [ ] `bun run verify` passes cleanly.
