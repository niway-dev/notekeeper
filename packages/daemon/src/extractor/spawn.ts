import { spawn } from "node:child_process";

export interface SpawnRequest {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
}

export type SpawnFn = (req: SpawnRequest) => Promise<SpawnResult>;

const KILL_GRACE_MS = 3000;

/** Thin subprocess runner: stdin in, stdout out, SIGTERM then SIGKILL on timeout or abort. */
export const runSubprocess: SpawnFn = (req) =>
  new Promise((resolve, reject) => {
    const child = spawn(req.command, req.args, {
      cwd: req.cwd,
      env: req.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, req.timeoutMs);
    const onAbort = () => {
      aborted = true;
      terminate();
    };
    if (req.signal?.aborted) onAbort();
    else req.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      req.signal?.removeEventListener("abort", onAbort);
    };

    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("error", (err) => {
      cleanup();
      reject(err);
    });
    child.on("close", (exitCode) => {
      cleanup();
      resolve({ stdout, stderr, exitCode, timedOut, aborted });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(req.stdin);
  });
