# Extractor golden eval

On-demand scorecard for the thread-memory extractor. It is not part of `bun run verify`.

```sh
bun run src/extractor/eval/run-eval.ts --dry   # stub extractor, no model called
bun run src/extractor/eval/run-eval.ts         # live: ../claude-cli createClaudeCliExtractor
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
