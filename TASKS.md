# Tasks: prod-04 Convex sync contract hardening

## Done

- U1: `POST /api/ack-refresh` and `threads.ackRefreshInternal`; `humanRemovedItemIds` and
  `humanBrief` in `SyncResult` (applied and duplicate branches); optional `threadMeta.archived`;
  `stateVersion` on `memoryPatches` and `briefEditedAtVersion` on `threads` (both optional).

## Left

- U2: add `deploy` / `codegen` scripts to `packages/convex-api/package.json`, run `bun run verify`.
- Issue 06: daemon client consumes `humanRemovedItemIds`, `humanBrief` and calls `/api/ack-refresh`.

## Next step

Start U2.
