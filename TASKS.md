# Tasks: issue 02, self-contained daemon bundle

## Done (U1)

- `packages/daemon/src/bin.smoke.test.ts`: spawns built `dist/bin.mjs` (`--help`, `status`) in an isolated temp dir and checks the SQL assets. Red before the fix (ENOENT on `dist/queries/cursors.sql`, `bun:sqlite` UNRESOLVED_IMPORT warning), green after.
- `packages/daemon/tsdown.config.ts`: `external: ["bun:sqlite"]`, `noExternal: [/^@notekeeper\//]`, `copy` of `schema.sql` and `queries/*.sql` into `dist/`.
- `packages/daemon/package.json`: `test:bin` script.

## Blocked

- With `noExternal` the dts step prints 2 "Failed to emit declaration file" and 9 MISSING_EXPORT warnings (`ExtractorPort`, `MemoryPatch`, `WorkingMemoryState`, ...). The build exits 0, but `dist/index.d.mts` references undeclared types (`MemoryPatch$1`, `ExtractorPort$1`, `WorkingMemoryState`). The plan's "Stop & escalate" condition for dts + noExternal applies and it names no fallback. Needs an owner decision (for example `dts.eager`, or `noExternal` limited to the bin entry).

## Next

- Resolve the dts decision above, then run U2: layout check and `bun run verify`.
