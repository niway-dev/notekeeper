import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { canonicalThreadId } from "@notekeeper/domain/working-memory";
import type { NormalizedTurn } from "@notekeeper/domain/working-memory";

import { createRepoKeyResolver } from "./repo-key";
import type { RepoKeyResolver } from "./repo-key";
import { DEFAULT_INITIAL_LOOKBACK_MS } from "./types";
import type { AdapterContext, IngestResult, SourceAdapter, ThreadMeta } from "./types";

export const INTERNAL_EXTRACT_SENTINEL = "[NOTEKEEPER_INTERNAL_EXTRACT_V1]";
const SOURCE = "claude-code" as const;
const SKIP_MARK = "skip:internal";
const MAX_TITLE = 80;

export interface ClaudeCodeAdapterOptions {
  /** Defaults to `$CLAUDE_CONFIG_DIR` then `~/.claude`. */
  configDir?: string;
  repoKeys?: RepoKeyResolver;
  /** Poll fallback interval for `watch`. Default 20s. */
  pollMs?: number;
  /**
   * How far back a file with no cursor yet is read, judged by its mtime. Defaults to 7 days; `0`
   * or less reads every file from byte 0. Ignored for files that already have a cursor.
   */
  initialLookbackMs?: number;
  /** Clock used to place the lookback window. Injected in tests. */
  now?: () => number;
}

export function resolveClaudeConfigDir(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

interface RawRecord {
  type?: string;
  uuid?: string;
  sessionId?: string;
  cwd?: string;
  gitBranch?: string;
  timestamp?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  customTitle?: string;
  message?: {
    id?: string;
    model?: string;
    stop_reason?: string | null;
    content?: unknown;
  };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object") {
      const b = block as { type?: string; text?: unknown };
      if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
    }
  }
  return parts.join("\n").trim();
}

function isCwdSandbox(cwd: string | undefined): boolean {
  return cwd !== undefined && cwd.split(/[\\/]/).includes("worker-sandbox");
}

function readWindow(path: string, offset: number): { text: string; end: number; size: number } {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    if (size <= offset) return { text: "", end: offset, size };
    const buf = Buffer.alloc(size - offset);
    const read = readSync(fd, buf, 0, buf.length, offset);
    const slice = buf.subarray(0, read);
    const lastNewline = slice.lastIndexOf(0x0a);
    if (lastNewline < 0) return { text: "", end: offset, size };
    return {
      text: slice.subarray(0, lastNewline + 1).toString("utf8"),
      end: offset + lastNewline + 1,
      size,
    };
  } finally {
    closeSync(fd);
  }
}

interface PendingTurn {
  start: number;
  user: { id: string; text: string; createdAt: number };
  assistants: { id: string; text: string; model?: string; createdAt: number }[];
  branch: string | null;
  cwd: string | null;
}

export function createClaudeCodeAdapter(options: ClaudeCodeAdapterOptions = {}): SourceAdapter {
  const configDir = options.configDir ?? resolveClaudeConfigDir();
  const projectsDir = join(configDir, "projects");
  const repoKeys = options.repoKeys ?? createRepoKeyResolver();
  const pollMs = options.pollMs ?? 20_000;
  const initialLookbackMs = Math.max(0, options.initialLookbackMs ?? DEFAULT_INITIAL_LOOKBACK_MS);
  const now = options.now ?? Date.now;

  function listSessionFiles(): string[] {
    if (!existsSync(projectsDir)) return [];
    const files: string[] = [];
    for (const slug of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!slug.isDirectory()) continue;
      // Only direct children: nested `<session>/subagents/*.jsonl` are never ingested.
      for (const entry of readdirSync(join(projectsDir, slug.name), { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          files.push(join(projectsDir, slug.name, entry.name));
        }
      }
    }
    return files.sort();
  }

  async function ingestFile(
    ctx: AdapterContext,
    path: string,
    result: IngestResult,
  ): Promise<void> {
    const fileSession = basename(path, ".jsonl");
    const cursor = ctx.db.cursors.get(SOURCE, path);
    if (cursor === null && initialLookbackMs > 0) {
      // First sight of this file: leave history older than the window unread, but anchor the
      // cursor at its end so only later appends are ever ingested.
      const stat = statFile(path);
      if (stat.mtimeMs < now() - initialLookbackMs) {
        result.cursors.push({
          source: SOURCE,
          cursor_key: path,
          file_path: path,
          byte_offset: stat.size,
          last_timestamp: null,
          last_id: null,
          mtime_ms: Math.floor(stat.mtimeMs),
        });
        return;
      }
    }
    let offset = cursor?.byte_offset ?? 0;
    let window = readWindow(path, offset);
    let lastId = cursor?.last_id ?? null;
    if (window.size < offset) {
      // File was truncated or rotated: start over.
      offset = 0;
      lastId = null;
      window = readWindow(path, 0);
    }
    return finish(ctx, path, result, window.text, offset, window.end, fileSession, lastId);
  }

  async function finish(
    ctx: AdapterContext,
    path: string,
    result: IngestResult,
    text: string,
    offset: number,
    end: number,
    fileSession: string,
    lastId: string | null,
  ): Promise<void> {
    const alreadySkipped = lastId === SKIP_MARK;
    const mtimeMs = Math.floor(statFile(path).mtimeMs);
    const save = (byteOffset: number, id: string | null, ts: string | null): void => {
      result.cursors.push({
        source: SOURCE,
        cursor_key: path,
        file_path: path,
        byte_offset: byteOffset,
        last_timestamp: ts,
        last_id: id,
        mtime_ms: mtimeMs,
      });
    };

    if (text === "") {
      if (end !== offset || lastId !== null) save(end, lastId, null);
      return;
    }
    if (alreadySkipped) return save(end, SKIP_MARK, null);
    if (ctx.ownedProviderSessionIds.has(fileSession)) return save(end, lastId, null);
    if (text.includes(INTERNAL_EXTRACT_SENTINEL)) {
      ctx.log("info", `claude-code: skipping internal extractor session ${fileSession}`);
      return save(end, SKIP_MARK, null);
    }

    let sessionId = fileSession;
    let title: string | null = null;
    let lastTurnAt = 0;
    let cwd: string | null = null;
    let branch: string | null = null;
    const turns: NormalizedTurn[] = [];
    let pending: PendingTurn | null = null;
    let lastTurnId: string | null = lastId;
    let lastTs: string | null = null;
    let internalCwd = false;

    let lineStart = offset;
    for (const line of text.split("\n")) {
      const lineBytes = Buffer.byteLength(line, "utf8") + 1;
      const thisStart = lineStart;
      lineStart += lineBytes;
      if (line.trim() === "") continue;
      let rec: RawRecord;
      try {
        rec = JSON.parse(line) as RawRecord;
      } catch {
        ctx.log("warn", `claude-code: unparseable line in ${path} at byte ${thisStart}`);
        continue;
      }
      if (rec.sessionId) sessionId = rec.sessionId;
      if (rec.type === "custom-title" && rec.customTitle) title = rec.customTitle;
      if (rec.isSidechain === true) continue;
      if (rec.type !== "user" && rec.type !== "assistant") continue;
      if (rec.cwd) {
        cwd = rec.cwd;
        if (isCwdSandbox(rec.cwd)) internalCwd = true;
      }
      if (rec.gitBranch) branch = rec.gitBranch;
      const createdAt = Date.parse(rec.timestamp ?? "") || 0;
      const msg = rec.message;
      if (!msg) continue;

      if (rec.type === "user") {
        if (rec.isMeta) continue;
        const human = textOf(msg.content);
        if (human === "") continue; // tool_result-only or empty
        pending = {
          start: thisStart,
          user: { id: rec.uuid ?? `${sessionId}:${thisStart}`, text: human, createdAt },
          assistants: [],
          branch,
          cwd,
        };
        continue;
      }

      if (!pending) continue;
      const assistantText = textOf(msg.content);
      if (assistantText !== "") {
        pending.assistants.push({
          id: msg.id ?? rec.uuid ?? `${sessionId}:${thisStart}`,
          text: assistantText,
          model: msg.model,
          createdAt,
        });
      }
      const stop = msg.stop_reason;
      if (stop && stop !== "tool_use") {
        const turn = pending;
        pending = null;
        const finalText = turn.assistants.at(-1);
        if (!finalText) continue;
        if (!title) title = turn.user.text.slice(0, MAX_TITLE);
        const thread = canonicalThreadId(SOURCE, sessionId);
        turns.push({
          turnId: `${thread}:${turn.user.id}`,
          canonicalThreadId: thread,
          source: SOURCE,
          repoKey: "", // filled below, once the cwd is known
          branch: branch ?? turn.branch,
          threadTitle: "",
          userMessage: turn.user,
          assistantMessage: {
            id: finalText.id,
            text: finalText.text,
            ...(finalText.model ? { model: finalText.model } : {}),
            createdAt: finalText.createdAt,
          },
        });
        lastTurnId = turn.user.id;
        lastTs = rec.timestamp ?? null;
        lastTurnAt = Math.max(lastTurnAt, finalText.createdAt);
      }
    }

    if (internalCwd) return save(end, SKIP_MARK, null);
    if (ctx.ownedProviderSessionIds.has(sessionId)) return save(end, lastId, null);

    // A turn still in flight keeps the cursor at its first line so the next pass re-reads it.
    const nextOffset: number = pending ? (pending as PendingTurn).start : end;
    if (turns.length > 0) {
      const thread = canonicalThreadId(SOURCE, sessionId);
      const existing = ctx.db.threads.get(thread);
      const repoKey = await repoKeys.resolve(cwd ?? existing?.workspace_path ?? "");
      const threadTitle = existing?.title || title || "Untitled";
      for (const turn of turns) {
        turn.repoKey = repoKey;
        turn.threadTitle = threadTitle;
      }
      result.turns.push(...turns);
      const meta: ThreadMeta = {
        canonicalThreadId: thread,
        source: SOURCE,
        nativeId: sessionId,
        repoKey,
        workspacePath: cwd ?? existing?.workspace_path ?? null,
        branch,
        title: threadTitle,
        lastTurnAt,
      };
      result.threads.push(meta);
    }
    save(nextOffset, lastTurnId, lastTs);
  }

  return {
    source: SOURCE,

    async ingest(ctx) {
      const result: IngestResult = { turns: [], threads: [], cursors: [] };
      for (const path of listSessionFiles()) {
        try {
          await ingestFile(ctx, path, result);
        } catch (error) {
          ctx.log("error", `claude-code: failed to ingest ${path}: ${String(error)}`);
        }
      }
      return result;
    },

    watch(onChange) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const fire = () => {
        clearTimeout(timer);
        timer = setTimeout(onChange, 250);
      };
      let watcher: FSWatcher | undefined;
      try {
        if (existsSync(projectsDir)) {
          watcher = watch(projectsDir, { recursive: true }, (_event, name) => {
            if (!name || String(name).endsWith(".jsonl")) fire();
          });
          watcher.on("error", () => {});
        }
      } catch {
        watcher = undefined; // poll fallback below still covers us
      }
      const poll = setInterval(onChange, pollMs);
      poll.unref?.();
      return () => {
        clearTimeout(timer);
        clearInterval(poll);
        watcher?.close();
      };
    },
  };
}

function statFile(path: string): { size: number; mtimeMs: number } {
  const fd = openSync(path, "r");
  try {
    const { size, mtimeMs } = fstatSync(fd);
    return { size, mtimeMs };
  } finally {
    closeSync(fd);
  }
}
