import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { existsSync, watch as fsWatch } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import {
  canonicalThreadId,
  normalizeRepoKey,
  type NormalizedTurn,
} from "@notekeeper/domain/working-memory";

import { DEFAULT_INITIAL_LOOKBACK_MS } from "./types";
import type { AdapterContext, IngestResult, SourceAdapter, ThreadMeta } from "./types";

const SOURCE = "t3code" as const;
const CURSOR_KEY = "statev2";
const DB_FILE = "statev2.sqlite";
const POLL_MS = 20_000;

/** Tables the ingestion queries touch. Missing ones disable the adapter. */
const REQUIRED_TABLES = [
  "projection_projects",
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_provider_sessions",
  "orchestration_v2_projection_subagents",
] as const;

export type RepoKeyResolver = (workspaceRoot: string) => string;

export interface T3CodeAdapterOptions {
  /** Directory holding statev2.sqlite. Defaults to `${T3_USERDATA_DIR ?? ~/.t3/userdata}`. */
  userdataDir?: string;
  /** Maps a project workspace root to a repoKey. Inject in tests to avoid spawning git. */
  resolveRepoKey?: RepoKeyResolver;
  pollMs?: number;
  /**
   * How far back the first run (no cursor yet) reads. Defaults to 7 days; `0` or less reads the
   * whole history. Ignored once a cursor exists.
   */
  initialLookbackMs?: number;
  /** Clock used to place the lookback window. Injected in tests. */
  now?: () => number;
}

export function resolveT3UserdataDir(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.T3_USERDATA_DIR || join(homedir(), ".t3", "userdata");
}

/** Default resolver: `git remote get-url origin` in the root, else `local:<basename>`. */
export function gitRepoKeyResolver(): RepoKeyResolver {
  const cache = new Map<string, string>();
  return (root) => {
    const hit = cache.get(root);
    if (hit) return hit;
    let key = normalizeRepoKey(basename(root) || root);
    try {
      const res = spawnSync("git", ["-C", root, "remote", "get-url", "origin"], {
        encoding: "utf8",
        timeout: 3_000,
      });
      const url = res.status === 0 ? res.stdout.trim() : "";
      if (url) key = normalizeRepoKey(url);
    } catch {
      // keep the basename fallback
    }
    cache.set(root, key);
    return key;
  };
}

interface RunRow {
  run_id: string;
  thread_id: string;
  model: string | null;
  last_updated: string;
}

interface MessageRow {
  message_id: string;
  role: string;
  created_at: string;
  payload_json: string;
  search_text: string | null;
}

interface ThreadInfoRow {
  title: string;
  workspace_root: string;
  branch: string | null;
  worktree_path: string | null;
  archived_at: string | null;
}

/** Text of a message: payload text (string or text blocks only), else search_text. */
function extractText(payloadJson: string, searchText: string | null): string {
  let text = "";
  try {
    const payload = JSON.parse(payloadJson) as { text?: unknown; content?: unknown };
    if (typeof payload.text === "string") text = payload.text;
    else if (Array.isArray(payload.content)) {
      // Keep text blocks only: tool_use / tool_result payloads are dropped.
      text = payload.content
        .map((b: unknown) => {
          const block = b as { type?: unknown; text?: unknown };
          return block?.type === "text" && typeof block.text === "string" ? block.text : "";
        })
        .filter(Boolean)
        .join("\n");
    }
  } catch {
    // fall through to search_text
  }
  if (text.trim() === "" && searchText) text = searchText;
  return text.trim();
}

function toMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

export function createT3CodeAdapter(options: T3CodeAdapterOptions = {}): SourceAdapter {
  const dir = options.userdataDir ?? resolveT3UserdataDir();
  const dbPath = join(dir, DB_FILE);
  const resolveRepoKey = options.resolveRepoKey ?? gitRepoKeyResolver();
  const pollMs = options.pollMs ?? POLL_MS;
  const initialLookbackMs = Math.max(0, options.initialLookbackMs ?? DEFAULT_INITIAL_LOOKBACK_MS);
  const now = options.now ?? Date.now;
  let lastWarning: string | null = null;

  function warnOnce(ctx: AdapterContext, message: string): void {
    if (message === lastWarning) return;
    lastWarning = message;
    ctx.log("warn", `t3code adapter disabled: ${message}`);
  }

  /** Opens statev2.sqlite read-only; returns null (after a warning) when unusable. */
  function open(ctx: AdapterContext): Database | null {
    if (!existsSync(dbPath)) {
      warnOnce(ctx, `${dbPath} not found`);
      return null;
    }
    let db: Database | null = null;
    try {
      db = new Database(dbPath, { readonly: true });
      db.run("PRAGMA busy_timeout = 5000");
      const present = new Set(
        (
          db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
            name: string;
          }[]
        ).map((r) => r.name),
      );
      const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
      if (missing.length > 0) {
        warnOnce(ctx, `schema drift, missing tables: ${missing.join(", ")}`);
        db.close();
        return null;
      }
      lastWarning = null;
      return db;
    } catch (err) {
      db?.close();
      warnOnce(ctx, `cannot open ${dbPath}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  return {
    source: SOURCE,

    async ownedSessionIds(ctx) {
      const db = open(ctx);
      const ids = new Set<string>();
      if (!db) return ids;
      try {
        for (const r of db
          .query(
            "SELECT provider_session_id FROM orchestration_v2_projection_provider_sessions WHERE provider_session_id IS NOT NULL",
          )
          .all() as { provider_session_id: string }[]) {
          ids.add(r.provider_session_id);
        }
        // The native (Claude Code) session id lives in provider_threads.payload_json; it is the
        // id that appears as `sessionId` in ~/.claude/projects/**/*.jsonl.
        const hasThreads = db
          .query(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_projection_provider_threads'",
          )
          .get();
        if (hasThreads) {
          for (const r of db
            .query(
              `SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id
               FROM orchestration_v2_projection_provider_threads
               WHERE json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL`,
            )
            .all() as { native_id: string }[]) {
            ids.add(r.native_id);
          }
        }
      } finally {
        db.close();
      }
      return ids;
    },

    async ingest(ctx): Promise<IngestResult> {
      const result: IngestResult = { turns: [], threads: [], cursors: [] };
      const db = open(ctx);
      if (!db) return result;
      try {
        const cursor = ctx.db.cursors.get(SOURCE, CURSOR_KEY);
        // First run: bound the backfill to the lookback window instead of reading all history.
        const anchored = cursor === null && initialLookbackMs > 0;
        const since =
          cursor?.last_timestamp ??
          (anchored ? new Date(now() - initialLookbackMs).toISOString() : "");

        // Completed runs of live, top-level threads whose messages are all final. The cursor is the
        // later of the run's last message update and its completed_at: finalizing a streaming
        // message bumps the former, completing a run sets the latter, so a run held back while
        // streaming or running is picked up on a later pass. `>=` plus the turns_buffer check below
        // covers two runs finishing in the same millisecond.
        const runs = db
          .query(
            `SELECT r.run_id, r.thread_id,
                    json_extract(r.payload_json, '$.modelSelection.model') AS model,
                    MAX(MAX(m.updated_at), COALESCE(r.completed_at, '')) AS last_updated
             FROM orchestration_v2_projection_runs r
             JOIN orchestration_v2_projection_messages m ON m.run_id = r.run_id
             JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
             WHERE r.status = 'completed'
               AND t.deleted_at IS NULL
               AND t.thread_id NOT IN (
                 SELECT child_thread_id FROM orchestration_v2_projection_subagents
                 WHERE child_thread_id IS NOT NULL)
             GROUP BY r.run_id
             HAVING SUM(m.streaming) = 0
                AND MAX(MAX(m.updated_at), COALESCE(r.completed_at, '')) >= $since
             ORDER BY last_updated, MIN(r.ordinal)`,
          )
          .all({ $since: since }) as RunRow[];

        const messagesStmt = db.query(
          `SELECT message_id, role, created_at, payload_json, search_text
           FROM orchestration_v2_projection_messages
           WHERE run_id = $run AND streaming = 0
           ORDER BY created_at, rowid`,
        );
        const threadStmt = db.query(
          `SELECT t.title AS title, p.workspace_root AS workspace_root,
                  json_extract(t.payload_json, '$.branch') AS branch,
                  json_extract(t.payload_json, '$.worktreePath') AS worktree_path,
                  t.archived_at AS archived_at
           FROM orchestration_v2_projection_threads t
           JOIN projection_projects p ON p.project_id = t.project_id
           WHERE t.thread_id = $id`,
        );
        const seenStmt = ctx.db.raw.query("SELECT 1 FROM turns_buffer WHERE turn_id = $id");

        const threads = new Map<string, ThreadMeta>();
        let maxUpdated = since;
        let maxRunId = cursor?.last_id ?? null;

        for (const run of runs) {
          if (run.last_updated > maxUpdated) {
            maxUpdated = run.last_updated;
            maxRunId = run.run_id;
          }
          const turnId = `${SOURCE}:${run.run_id}`;
          if (seenStmt.get({ id: turnId })) continue;

          const info = threadStmt.get({ $id: run.thread_id }) as ThreadInfoRow | null;
          if (!info) continue;

          const messages = messagesStmt.all({ $run: run.run_id }) as MessageRow[];
          const user = messages.find(
            (m) => m.role === "user" && extractText(m.payload_json, m.search_text) !== "",
          );
          // The final assistant text of the run: the last non-empty assistant message.
          const assistant = messages
            .toReversed()
            .find(
              (m) => m.role === "assistant" && extractText(m.payload_json, m.search_text) !== "",
            );
          if (!user || !assistant) continue;

          const canonical = canonicalThreadId(SOURCE, run.thread_id);
          const turn: NormalizedTurn = {
            turnId,
            canonicalThreadId: canonical,
            source: SOURCE,
            repoKey: resolveRepoKey(info.workspace_root),
            branch: info.branch,
            threadTitle: info.title,
            userMessage: {
              id: user.message_id,
              text: extractText(user.payload_json, user.search_text),
              createdAt: toMs(user.created_at),
            },
            assistantMessage: {
              id: assistant.message_id,
              text: extractText(assistant.payload_json, assistant.search_text),
              ...(run.model ? { model: run.model } : {}),
              createdAt: toMs(assistant.created_at),
            },
          };
          result.turns.push(turn);

          const lastTurnAt = turn.assistantMessage.createdAt;
          const prior = threads.get(canonical);
          threads.set(canonical, {
            canonicalThreadId: canonical,
            source: SOURCE,
            nativeId: run.thread_id,
            repoKey: turn.repoKey,
            workspacePath: info.worktree_path ?? info.workspace_root,
            branch: info.branch,
            title: info.title,
            lastTurnAt: Math.max(prior?.lastTurnAt ?? 0, lastTurnAt),
            archived: Boolean(info.archived_at),
          });
        }

        result.threads = [...threads.values()];
        // An anchor cursor is emitted even with no runs, so the window stops sliding forward.
        if (maxUpdated !== since || anchored) {
          result.cursors.push({
            source: SOURCE,
            cursor_key: CURSOR_KEY,
            file_path: dbPath,
            byte_offset: 0,
            last_timestamp: maxUpdated,
            last_id: maxRunId,
            mtime_ms: 0,
          });
        }
      } finally {
        db.close();
      }
      return result;
    },

    watch(onChange) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const fire = () => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          onChange();
        }, 250);
      };

      let watcher: ReturnType<typeof fsWatch> | null = null;
      try {
        watcher = fsWatch(dir, (_event, filename) => {
          if (filename === DB_FILE || filename === `${DB_FILE}-wal`) fire();
        });
        watcher.on("error", () => {});
      } catch {
        // directory missing: the poll fallback still fires once it appears
      }
      const poll = setInterval(onChange, pollMs);

      return () => {
        watcher?.close();
        clearInterval(poll);
        if (timer) clearTimeout(timer);
      };
    },
  };
}
