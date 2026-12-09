# Tasks: extraction concurrency cap (issue 03)

## Done

- U1: global extraction cap in `packages/daemon/src/extractor/scheduler.ts`
  (`DEFAULT_MAX_CONCURRENT = 2`, deduplicated pending queue drained manual first,
  then `last_turn_at` DESC, `whenIdle()` and `dispose()` aware of the queue).
  `maxConcurrent` forwarded through `ExtractionRuntimeOptions["cadence"]` in
  `extractor/index.ts`. Tests in `extractor/scheduler.test.ts`.

## Left

- U2: add optional `maxConcurrent` (positive int) and `initialLookbackDays`
  (non-negative int) to `CliConfigSchema.cadence` in
  `packages/daemon/src/cli/config-file.ts`, with tests in `packages/daemon/src/cli.test.ts`.
- Run the full `bun run verify` before the PR.

## Next step

Start U2 with the failing `cli.test.ts` config-file test.
