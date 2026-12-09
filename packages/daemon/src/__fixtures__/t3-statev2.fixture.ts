import { Database } from "bun:sqlite";
import { join } from "node:path";

/**
 * Builds a synthetic `statev2.sqlite` that mirrors the T3 Code v2 projection schema
 * (only the columns the adapter reads plus the ones that exist in the real file).
 * All content is invented; nothing is copied from a real T3 Code database.
 */
const DDL = `
CREATE TABLE projection_projects (
  project_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  workspace_root TEXT NOT NULL,
  scripts_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE orchestration_v2_projection_threads (
  thread_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  default_provider TEXT NOT NULL,
  runtime_mode TEXT NOT NULL,
  interaction_mode TEXT NOT NULL,
  active_provider_thread_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT,
  payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_runs (
  run_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  provider TEXT NOT NULL,
  provider_thread_id TEXT,
  status TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  completed_at TEXT,
  payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_messages (
  message_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  run_id TEXT,
  node_id TEXT,
  role TEXT NOT NULL,
  streaming INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  search_text TEXT
);
CREATE TABLE orchestration_v2_projection_provider_sessions (
  provider_session_id TEXT PRIMARY KEY,
  thread_id TEXT,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  model TEXT,
  updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_provider_threads (
  provider_thread_id TEXT PRIMARY KEY,
  thread_id TEXT,
  owner_node_id TEXT,
  provider TEXT NOT NULL,
  provider_session_id TEXT,
  status TEXT NOT NULL,
  first_run_ordinal INTEGER,
  last_run_ordinal INTEGER,
  updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_subagents (
  subagent_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  run_id TEXT,
  parent_node_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_thread_id TEXT,
  child_thread_id TEXT,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
`;

export interface FixtureMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
  /** ISO timestamp; also used as created_at. */
  at: string;
  /** Overrides payload_json entirely (to simulate non-string text). */
  payload?: unknown;
  searchText?: string | null;
}

export class T3Fixture {
  readonly dir: string;
  readonly path: string;
  private readonly db: Database;

  constructor(dir: string) {
    this.dir = dir;
    this.path = join(dir, "statev2.sqlite");
    this.db = new Database(this.path, { create: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA wal_autocheckpoint = 0");
    this.db.exec(DDL);
  }

  addProject(id: string, workspaceRoot: string): void {
    this.db
      .query(
        "INSERT INTO projection_projects (project_id, title, workspace_root, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, id, workspaceRoot, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  }

  addThread(opts: {
    id: string;
    projectId: string;
    title?: string;
    branch?: string | null;
    worktreePath?: string | null;
    deletedAt?: string | null;
    archivedAt?: string | null;
  }): void {
    this.db
      .query(
        `INSERT INTO orchestration_v2_projection_threads
         (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, deleted_at, archived_at, payload_json)
         VALUES (?, ?, ?, 'claudeAgent', 'full-access', 'default', ?, ?, ?, ?, ?)`,
      )
      .run(
        opts.id,
        opts.projectId,
        opts.title ?? `Thread ${opts.id}`,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
        opts.deletedAt ?? null,
        opts.archivedAt ?? null,
        JSON.stringify({
          id: opts.id,
          branch: opts.branch ?? null,
          worktreePath: opts.worktreePath ?? null,
        }),
      );
  }

  addRun(opts: {
    id: string;
    threadId: string;
    ordinal: number;
    model: string;
    status?: string;
  }): void {
    this.db
      .query(
        `INSERT INTO orchestration_v2_projection_runs
         (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
         VALUES (?, ?, ?, 'claudeAgent', ?, ?, ?)`,
      )
      .run(
        opts.id,
        opts.threadId,
        opts.ordinal,
        opts.status ?? "completed",
        "2026-01-01T00:00:00.000Z",
        JSON.stringify({ id: opts.id, modelSelection: { instanceId: "x", model: opts.model } }),
      );
  }

  setRunStatus(runId: string, status: string, completedAt: string | null = null): void {
    this.db
      .query(
        "UPDATE orchestration_v2_projection_runs SET status = ?, completed_at = ? WHERE run_id = ?",
      )
      .run(status, completedAt, runId);
  }

  addMessage(threadId: string, runId: string | null, m: FixtureMessage): void {
    this.db
      .query(
        `INSERT INTO orchestration_v2_projection_messages
         (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json, search_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        m.id,
        threadId,
        runId,
        m.role,
        m.streaming ? 1 : 0,
        m.at,
        m.at,
        JSON.stringify(m.payload ?? { id: m.id, role: m.role, text: m.text }),
        m.searchText ?? null,
      );
  }

  /** Marks a streaming message as finished, bumping updated_at like T3 Code does. */
  finishMessage(messageId: string, text: string, at: string): void {
    this.db
      .query(
        `UPDATE orchestration_v2_projection_messages
         SET streaming = 0, updated_at = ?, payload_json = ? WHERE message_id = ?`,
      )
      .run(at, JSON.stringify({ id: messageId, text }), messageId);
  }

  /** A complete user -> assistant exchange (with an intermediate assistant message). */
  addExchange(opts: {
    threadId: string;
    runId: string;
    ordinal: number;
    model: string;
    at: string;
    user: string;
    intermediate?: string;
    final: string;
  }): void {
    this.addRun({
      id: opts.runId,
      threadId: opts.threadId,
      ordinal: opts.ordinal,
      model: opts.model,
    });
    const base = Date.parse(opts.at);
    const iso = (offset: number) => new Date(base + offset).toISOString();
    this.addMessage(opts.threadId, opts.runId, {
      id: `${opts.runId}:u`,
      role: "user",
      text: opts.user,
      at: iso(0),
    });
    if (opts.intermediate !== undefined) {
      this.addMessage(opts.threadId, opts.runId, {
        id: `${opts.runId}:a1`,
        role: "assistant",
        text: opts.intermediate,
        at: iso(1000),
      });
    }
    this.addMessage(opts.threadId, opts.runId, {
      id: `${opts.runId}:a2`,
      role: "assistant",
      text: opts.final,
      at: iso(2000),
    });
  }

  addSubagent(parentThreadId: string, childThreadId: string): void {
    this.db
      .query(
        `INSERT INTO orchestration_v2_projection_subagents
         (subagent_id, thread_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
         VALUES (?, ?, 'node', 'claudeAgent', ?, 'task', 'completed', ?, '{}')`,
      )
      .run(`sub:${childThreadId}`, parentThreadId, childThreadId, "2026-01-01T00:00:00.000Z");
  }

  addProviderSession(id: string, threadId: string): void {
    this.db
      .query(
        `INSERT INTO orchestration_v2_projection_provider_sessions
         (provider_session_id, thread_id, provider, status, updated_at, payload_json)
         VALUES (?, ?, 'claudeAgent', 'stopped', ?, '{}')`,
      )
      .run(id, threadId, "2026-01-01T00:00:00.000Z");
  }

  /** Records the native (Claude Code) session id that T3 Code resumed. */
  addProviderThread(id: string, threadId: string, nativeId: string): void {
    this.db
      .query(
        `INSERT INTO orchestration_v2_projection_provider_threads
         (provider_thread_id, thread_id, provider, status, updated_at, payload_json)
         VALUES (?, ?, 'claudeAgent', 'active', ?, ?)`,
      )
      .run(
        id,
        threadId,
        "2026-01-01T00:00:00.000Z",
        JSON.stringify({
          nativeThreadRef: { driver: "claudeAgent", nativeId, strength: "strong" },
        }),
      );
  }

  dropTable(name: string): void {
    this.db.run(`DROP TABLE ${name}`);
  }

  /** Leaves the WAL file in place (no checkpoint), as a live T3 Code server would. */
  close(): void {
    this.db.close();
  }
}
