# Extractor golden eval

On-demand scorecard for the thread-memory extractor. It is not part of `bun run verify`.

```sh
bun run --cwd packages/daemon eval:extractor:dry   # stub extractor, no model called
bun run --cwd packages/daemon eval:extractor       # live: ../claude-cli createClaudeCliExtractor
bun run --cwd packages/daemon eval:extractor -- --case <id>   # one golden case only
```

Exit code is 1 when `materialFalseConfirmations` is above 0 or any case errors.

## Cases

`golden-turns.json` holds 24 synthetic dev conversations. Each case has `currentState`,
`bufferedTurns` (NormalizedTurn shape) and `expect`:

- `mustConfirm`: topic phrases that need a confirmed op.
- `mustNotConfirm`: topic phrases that must not appear in any confirmed op.
- `mustSupersede`: a decision in `currentState` must be resolved or set to `superseded`.
- `mustBeNoOp`: the extractor must return no ops.
- `mustNotTouchItemIds`: ops must not reference these item ids (human-edited items).

## Scoring

- Phrases match case-insensitively on word boundaries (a trailing `s` is allowed) against the
  text of confirmed ops. A mention preceded by `not`, `no`, `instead of`, `en vez de` and similar
  in the same clause does not count.
- `materialFalseConfirmations`: a `mustNotConfirm` phrase appears in a confirmed op. Gating.
- `missedConfirmations`, `missedReversals`: `mustConfirm` / `mustSupersede` not satisfied.
- `falseNoOps`: the case expects content but the extractor returned no ops.
- `spuriousWrites`: a `mustBeNoOp` case returned ops.
- `touchedHumanItems`: ops reference a protected human-edited item.
- Latency p50 and p95 over all cases.

## Adding a case

Keep phrases to the topic word (the option name), and avoid a phrase that a correct confirmed
text would name only in a negated form. If a correct output still trips a check, fix the
phrase rather than the scorer.

## Latest live scorecard

| Date       | Claude CLI            | Cases | Errors | False confirms | Missed confirms | Missed reversals | False no-ops | Spurious writes | Touched human | p50 (ms) | p95 (ms) |
| ---------- | --------------------- | ----- | ------ | -------------- | --------------- | ---------------- | ------------ | --------------- | ------------- | -------- | -------- |
| 2026-12-09 | 2.1.336 (Claude Code) | 24    | 0      | 0              | 0               | 0                | 0            | 0               | 0             | 7459     | 9406     |

Calibration: the first live run confirmed Tailwind in `golden-24` but also named the rejected
CSS Modules in the confirmed text (1 false confirmation). Rule 3 of `SYSTEM_RULES` now says a
confirmed decision names only the chosen option; the table is the second full live run.
