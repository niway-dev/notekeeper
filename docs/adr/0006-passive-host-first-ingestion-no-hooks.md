# ADR 0006 — Passive Host-First Ingestion (No Lifecycle Hooks)

- **Status:** Proposed
- **Date:** 2026-12-07

## Context

To keep a live working memory per coding thread, Notekeeper must ingest completed user/assistant turns from the tools the developer actually uses (initially **T3 Code** and **Claude Code**, later Codex/OpenCode).

Two primary capture mechanisms exist:

1. **Lifecycle hooks** (`UserPromptSubmit`, `PostToolUse`, `Stop`, `SessionEnd` in Claude Code; `notify` in Codex).
2. **Passive local storage ingestion** reading the durable state each host already writes to disk (`~/.t3/userdata/statev2.sqlite` + WAL for T3 Code; `~/.claude/projects/*.jsonl` for Claude Code).

Real-world evidence from existing hook-based tools (`claude-mem`) shows recurring failure modes with intrusive lifecycle hooks:

- Asking developers to wire hooks manually across every tool creates high onboarding friction.
- Hooks firing on `PostToolUse` and `Stop` have caused multi-minute session stalls in long parallel sessions and unexpected background token burn.
- Hook-driven `CLAUDE.md` mutations trigger "file modified since read" errors inside agent edit flows.
- Not all ADEs expose uniform lifecycle hooks, and when T3 Code switches models inside a single thread (e.g., Claude → Codex → Gemini), watching underlying provider hooks splits one conversation into disconnected sessions.

## Decision

1. **Use passive local ingestion as the primary capture mechanism** — zero mandatory hooks, zero prompt injection, and zero mutations to repository files.
2. **Enforce a strict `Host > Provider` ownership hierarchy:**
   - **T3 Code adapter** reads `~/.t3/userdata/statev2.sqlite` in `readonly: true` mode (watching `statev2.sqlite-wal` + a 20s poll safety net). It uses `orchestration_v2_projection_threads`, `orchestration_v2_projection_messages` (`streaming = 0`), `orchestration_v2_projection_runs`, `orchestration_v2_projection_subagents` (to exclude subagent child threads), and `projection_projects` (to derive canonical `repoKey` from `git remote origin`).
   - **Claude Code adapter** tails `~/.claude/projects/<slug>/*.jsonl` by persisted byte offset, filtering out tool outputs, sidechain/subagent records, and any `sessionId` claimed by T3 Code in `orchestration_v2_projection_provider_sessions`.
3. **Never ingest streaming/partial output:** only closed assistant messages (`streaming = 0` in T3 Code; complete JSONL records in Claude Code) enter `turns_buffer`.

## Consequences

### Positive

- Zero tokens added to the main coding-agent conversation.
- Zero latency or blocking risk on the main agent's `Stop` / `PostToolUse` loop.
- Switching models inside a T3 Code thread preserves one continuous `canonicalThreadId` (`t3code:<thread_id>`).
- Zero duplicate threads when running both T3 Code and standalone Claude Code on the same machine.

### Negative & Mitigations

- **Schema drift risk:** T3 Code's `statev2.sqlite` and Claude Code's `.jsonl` are internal formats that may evolve across upgrades.
  - _Mitigation:_ isolate each source behind a small, fixture-tested adapter (~100–200 LOC) that validates expected columns/fields on startup and degrades gracefully with a clear diagnostic log instead of crashing the daemon.
- **WAL / `fs.watch` edge cases:** file-watcher events can coalesce or miss WAL flushes.
  - _Mitigation:_ treat `fs.watch` purely as a fast wakeup signal backed by a 20-second cursor-based poll loop and idempotent `turnId` deduplication.
