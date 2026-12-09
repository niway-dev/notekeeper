# 07 — Live Haiku extractor evaluation and anti-false-certainty prompt gate

| Field                  | Value                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID**                 | `07`                                                                                                                                                                 |
| **Priority**           | `P0`                                                                                                                                                                 |
| **Wave**               | `Wave 2`                                                                                                                                                             |
| **Risk**               | 🟡 Medium                                                                                                                                                            |
| **Depends on**         | `03`                                                                                                                                                                 |
| **Blocks**             | `None`                                                                                                                                                               |
| **Surface / Evidence** | `None (non-UI)`                                                                                                                                                      |
| **Workers**            | `Sonnet high` (live eval analysis & prompt calibration) + `Haiku high` (package scripts & `--case` filter) — Antigravity: `Hydrogen high` + `Flash` / `Hydrogen low` |
| **Suggested branch**   | `feat/live-haiku-eval-gate`                                                                                                                                          |

## Problem & evidence

The golden extractor evaluation harness (`24` synthetic dev conversations in `golden-turns.json`) has only been run in `--dry` mode. Per ADR 0008 and the Stage 2 quality gate, `claude -p --model haiku` MUST achieve **`materialFalseConfirmations === 0`**, **`errors === 0`**, and **`touchedHumanItems === 0`** on live runs before Notekeeper is used daily as default extractor. In addition, `packages/daemon/package.json` has no `eval:extractor` script and `run-eval.ts` cannot filter to a single failing case during prompt calibration.

**Verified on HEAD (`6cab5d8`):**

- `packages/daemon/src/extractor/eval/run-eval.ts:1-280`: defines the 24-case scorer (reads `GoldenCase.id`, prints p50/p95 ms latency, exits `1` when `materialFalseConfirmations > 0 || errors > 0`, exits `2` on uncaught error at lines `275-280`).
- `packages/daemon/src/extractor/eval/README.md:1-39`: documents `bun run src/extractor/eval/run-eval.ts` (live) and `--dry` (stub).
- `packages/daemon/src/extractor/prompt.ts:1-50` (`SYSTEM_RULES`, `buildExtractionPrompt`): rule 3 governs `confirmed` vs `proposed` decisions; rule 1 governs `READ-ONLY` human-edited items.
- `packages/daemon/package.json:27-35` (`scripts`): has no `eval:extractor` or `eval:extractor:dry` script.

**Concrete failure:** Without a live Haiku run, prompt or `claude -p --output-format json --json-schema` issues (false confirmations on exploratory turns, `is_error` responses, or envelope drift) will only surface during real coding sessions.

## Objective & scope

**Goal:** Add `eval:extractor` / `eval:extractor:dry` scripts and `--case <id>` filtering, run all 24 golden cases live against `claude -p --model haiku`, calibrate `prompt.ts` if any case fails the anti-false-certainty gate, and commit the passing scorecard in `eval/README.md`.

**In scope:**

- Add `"eval:extractor": "bun run src/extractor/eval/run-eval.ts"` and `"eval:extractor:dry": "bun run src/extractor/eval/run-eval.ts --dry"` to `packages/daemon/package.json`.
- Add `--case <id>` / `--case=<id>` filtering to `packages/daemon/src/extractor/eval/run-eval.ts`.
- Run `bun run --cwd packages/daemon eval:extractor` live against `claude` CLI (`claude --version` captured for scorecard).
- If live eval reports `materialFalseConfirmations > 0`, `touchedHumanItems > 0`, `missedConfirmations > 2`, or `spuriousWrites > 2`, calibrate `SYSTEM_RULES` in `packages/daemon/src/extractor/prompt.ts` only (keeping `EXTRACT_SENTINEL` intact) and re-run all 24 cases until exit `0`.
- Commit the passing scorecard table in `packages/daemon/src/extractor/eval/README.md`.

**Out of scope:**

- Modifying `packages/daemon/src/extractor/claude-cli.ts` (if live `claude -p` returns an incompatible JSON envelope, stop and escalate instead of silently changing the runner).
- Running live `eval:extractor` inside CI / `bun run verify`.
- Weakening `scoreCase` in `run-eval.ts` or deleting/altering `golden-turns.json` cases to hide prompt failures.

## Solution design

### Files to touch

| Action | Path                                             | Responsibility                                                                                 |
| ------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Modify | `packages/daemon/package.json`                   | Add `eval:extractor` and `eval:extractor:dry` scripts                                          |
| Modify | `packages/daemon/src/extractor/eval/run-eval.ts` | Parse `--case <id>` / `--case=<id>` (stripping any bare `"--"` separator) and filter `goldens` |
| Modify | `packages/daemon/src/extractor/prompt.ts`        | Calibrate `SYSTEM_RULES` only if live Haiku eval fails gate thresholds                         |
| Modify | `packages/daemon/src/extractor/eval/README.md`   | Document `eval:extractor` scripts and append passing live Haiku scorecard table                |

### Contracts, interfaces and options

- `packages/daemon/package.json` scripts:
  ```json
  "eval:extractor": "bun run src/extractor/eval/run-eval.ts",
  "eval:extractor:dry": "bun run src/extractor/eval/run-eval.ts --dry"
  ```
- `--case` parsing in `run-eval.ts:main()`:
  - Normalize `const args = process.argv.slice(2).filter((a) => a !== "--");` (`--dry` and `--case` may appear in any order; if `--case` is passed multiple times, the last value wins).
  - Detect `--case=<val>` or `--case` followed by next arg.
  - If `--case` has empty/missing value (`""`, end of args, or next arg starts with `"-"`, including `--case --` after stripping `"--"`), throw `new Error("missing value for --case")` (exits `2` via lines `277-280`).
  - Filter `goldens` by `entry.id === caseId`; if empty, throw `new Error(\`unknown golden case id: ${caseId}\`)`(exits`2`). No separate `.test.ts`file is required for this on-demand eval script; CLI checks verify all`--case` branches directly.
- Scorecard table format in `packages/daemon/src/extractor/eval/README.md`:

  ```markdown
  ## Latest live scorecard

  | Date | Claude CLI | Cases | Errors | False confirms | Missed confirms | Missed reversals | False no-ops | Spurious writes | Touched human | p50 (ms) | p95 (ms) |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | YYYY-MM-DD | <claude --version> | 24 | 0 | 0 | N | N | N | N | 0 | N | N |
  ```

- Hard pass gate: `errors === 0`, `materialFalseConfirmations === 0`, `touchedHumanItems === 0`.

### Edge cases

| Case                                                                                          | Expected behavior                                                                                             |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `bun run --cwd packages/daemon eval:extractor:dry`                                            | Runs all 24 cases against `dryExtractor` and exits `0` (`materialFalseConfirmations === 0 && errors === 0`)   |
| `--case nonexistent` passed                                                                   | Prints `unknown golden case id: nonexistent` to stderr and exits `2`                                          |
| `--case` with no value or `--case=`                                                           | Prints `missing value for --case` to stderr and exits `2`                                                     |
| `bun run --cwd packages/daemon eval:extractor:dry -- --case <valid-id>` (with literal `"--"`) | Strips `"--"`, runs only the 1 matching case, prints 1-row table, exits `0`                                   |
| `claude` CLI not authenticated or out of tokens in execution session                          | Stop U2, mark Issue `07` `Blocked (requires logged-in claude CLI tokens)` after U1 lands, and report to owner |

### Existing code to reuse

- `packages/daemon/src/extractor/eval/run-eval.ts:224-280` (`main` and top-level `try/catch` setting `process.exitCode = 2`): reuse directly for `--case` validation errors.
- `packages/daemon/src/extractor/prompt.ts:4-18` (`EXTRACT_SENTINEL`, `SYSTEM_RULES`): preserve line 4 untouched (anti-recursion Layer 3).

## Decisions

| Decision                 | Chosen                                                                                                                                          | Rejected                                              | Owner         | Status  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------- | ------- |
| Live eval gate threshold | `materialFalseConfirmations === 0`, `errors === 0`, `touchedHumanItems === 0`; tune prompt if `missedConfirmations > 2` or `spuriousWrites > 2` | Accepting > 0 false confirmations (violates ADR 0008) | user          | settled |
| Scorer integrity         | Never relax `scoreCase` or `golden-turns.json` expectations                                                                                     | Tweaking golden cases to hide prompt failures         | agent-default | settled |

## Execution units

Follow `~/.agents/rules/model-roster.md` (Claude: Sonnet/Haiku; Antigravity: Hydrogen/Flash).

### U1 — Add `eval:extractor` scripts and `--case` filter (`Haiku high` / `Flash Lite` or `Hydrogen low`)

- **Read:** `packages/daemon/package.json:1-48`, `packages/daemon/src/extractor/eval/run-eval.ts:1-280`
- **TDD first:** Build upstream packages first (`bun run build --filter=@notekeeper/domain --filter=@notekeeper/application`), then run `bun run packages/daemon/src/extractor/eval/run-eval.ts --dry --case nonexistent` before editing `run-eval.ts` and confirm it ignores `--case` and runs all 24 cases (exiting `0` instead of `2`).
- **Edit:** Add `eval:extractor` and `eval:extractor:dry` to `packages/daemon/package.json`, and implement `--case <id>` / `--case=<id>` parsing (stripping `"--"`, rejecting missing/unknown ids with exit `2`) in `run-eval.ts`.
- **Check:** `bun run --cwd packages/daemon eval:extractor:dry` → exit `0`; `bun run --cwd packages/daemon eval:extractor:dry -- --case nonexistent` → exit `2`; `bun run --cwd packages/daemon eval:extractor:dry -- --case` → exit `2`.
- **Stop & escalate if:** `eval:extractor:dry` fails to load `golden-turns.json` or fails domain schema validation.

### U2 — Run live Haiku eval and calibrate prompt if needed (`Sonnet high` / `Hydrogen high`)

- **Read:** `packages/daemon/src/extractor/prompt.ts:1-50`, `packages/daemon/src/extractor/eval/README.md:1-39`, `packages/daemon/src/extractor/eval/run-eval.ts:121-273`, `packages/daemon/src/extractor/eval/golden-turns.json:1-80`, `packages/daemon/src/extractor/claude-cli.ts:60-142`
- **TDD first:** Run `bun run build --filter=@notekeeper/domain --filter=@notekeeper/application && claude --version && bun run --cwd packages/daemon eval:extractor` live against `claude -p --model haiku` and capture the full 24-case summary (`run-eval.ts:260-270` prints every scorecard column directly as integers).
- **Edit:** If `materialFalseConfirmations > 0`, `touchedHumanItems > 0`, `missedConfirmations > 2`, or `spuriousWrites > 2`, inspect the failing case(s) in `golden-turns.json`, tighten `SYSTEM_RULES` in `packages/daemon/src/extractor/prompt.ts` (keeping `EXTRACT_SENTINEL` constant on line 4 and emitted first in `buildExtractionPrompt`), and re-run all 24 live cases until the gate passes. Update the usage snippet in `packages/daemon/src/extractor/eval/README.md` to list `bun run --cwd packages/daemon eval:extractor` / `eval:extractor:dry`, and append the `## Latest live scorecard` table.
- **Check:** `bun run --cwd packages/daemon eval:extractor` → exit `0` with `materialFalseConfirmations: 0`, `errors: 0`, `touchedHumanItems: 0`, and `bun run verify` → exit `0`.
- **Stop & escalate if:** `claude` CLI is not authenticated / out of tokens, OR live `claude -p --output-format json --json-schema` returns an incompatible JSON envelope requiring changes to `packages/daemon/src/extractor/claude-cli.ts`.

## Acceptance criteria

- [ ] **AC1** `bun run --cwd packages/daemon eval:extractor:dry` exits `0`, `--case <valid-id>` runs 1 case, and unknown/missing `--case` exits `2`.
- [ ] **AC2** Live `bun run --cwd packages/daemon eval:extractor` against `claude -p --model haiku` exits `0` with `materialFalseConfirmations: 0`, `errors: 0`, and `touchedHumanItems: 0` across all 24 cases.
- [ ] **AC3** Passing scorecard table is committed in `packages/daemon/src/extractor/eval/README.md` and `bun run verify` exits `0`.

## Verification

Run from repo root:

```sh
bun run build --filter=@notekeeper/domain --filter=@notekeeper/application
bun run --cwd packages/daemon eval:extractor:dry
bun run --cwd packages/daemon eval:extractor
bun run verify
```

- **Before fix:** `eval:extractor` script does not exist, `--case nonexistent` runs all 24 cases instead of exiting `2`, and live Haiku scorecard is unmeasured.
- **After fix:** Live 24-case Haiku eval exits `0` with `0` false confirmations and `0` errors; `bun run verify` exits `0`.

## Risks & gotchas

- **Token/quota timing:** Live eval invokes 24 `claude -p --model haiku` calls (~2–5s each). Run when Claude CLI auth/tokens are available; keep `EXTRACT_SENTINEL` unchanged on line 4 of `prompt.ts` and first in `buildExtractionPrompt` so `anti-recursion.test.ts` stays green.
