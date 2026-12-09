# ADR 0008 — Ephemeral Logged-In CLI Extractor, 4-Layer Anti-Recursion & Smart Cadence

- **Status:** Proposed
- **Date:** 2026-12-07

## Context

Notekeeper needs an out-of-band extractor that turns raw conversation deltas into structured working-memory patches (`brief`, `decisions`, `openQuestions`, `nextSteps`).

Three failure modes dominate this layer:

1. **Credential friction:** asking developers to generate and manage separate Anthropic/OpenAI API keys blocks adoption, even though they already have authenticated coding CLIs (`claude`, `codex`) on their machine.
2. **False certainty from weak local models:** tiny local 3B–7B models frequently turn exploratory discussion (_"look into Convex, don't decide yet"_) into false confirmed decisions (_"✓ Decided: Use Convex"_). Two false confirmations destroy trust in the board.
3. **Self-ingestion recursion:** if the daemon invokes `claude -p` using the user's own profile while simultaneously watching `~/.claude/projects/`, the extractor's own invocation could be written to disk and re-ingested in an infinite loop.

## Decision

1. **Reuse the user's logged-in CLI profile (Wachiman subprocess pattern) as the default extractor:**
   - Default implementation runs `claude -p --model haiku --effort low --tools "" --no-session-persistence --output-format json --json-schema <schema>` inside a minimal `CHILD_ENV_ALLOWLIST`.
   - Abstracted behind `ExtractorPort` so `codex exec` (low effort, ephemeral) or local `ollama` can be selected via config without changing domain, ingestion, or sync code.
2. **Enforce 4-layer defense-in-depth against self-recursion:**
   - **Layer 1 (CLI flag):** `--no-session-persistence` prevents Claude Code from writing any session file.
   - **Layer 2 (Isolated `cwd`):** subprocess executes in `~/.local/state/notekeeper/worker-sandbox`, which every adapter unconditionally ignores.
   - **Layer 3 (Sentinel marker):** extractor prompts carry `[NOTEKEEPER_INTERNAL_EXTRACT_V1]`; all adapters drop any turn containing that sentinel.
   - **Layer 4 (Single-flight + circuit breaker):** SQLite enforces at most one in-flight extraction per thread, minimum cooldown, and retry ceiling.
3. **Prevent false certainty at the schema and reducer level:**
   - Decisions explicitly separate `confirmed` (requires explicit user approval in the turn) from `proposed` (agent suggestion not yet approved).
   - Every added/updated item requires a verbatim `quote` (<= 280 chars) from the source turn.
   - Any item with `editedByHuman: true` is immutable to extractor patches.
4. **Extract on a smart cadence instead of every message:**
   - Trigger extraction on **45-second idle debounce**, **4 buffered turns**, or **explicit user refresh**.
   - Input is always **O(1)** (`currentCompactMemory` + `bufferedCleanTurns`), never the full thread transcript.

## Consequences

### Positive

- Zero extra API keys for developers who already use Claude Code / Codex.
- Dramatically fewer LLM calls and higher extraction accuracy because rapid back-and-forth settles before extraction runs.
- Mathematically bounded against recursive loops and runaway background spend.

### Negative & Mitigations

- **Subprocess startup overhead (~1–2s):** negligible because extraction runs completely out-of-band on a 45s idle cadence, never blocking the user's main chat.
- **Model quality drift:** Haiku may still misclassify subtle reversals.
  - _Mitigation:_ Stage 2 includes a 20–30 turn golden evaluation harness measuring false confirmations, missed reversals, and latency before promoting defaults.
