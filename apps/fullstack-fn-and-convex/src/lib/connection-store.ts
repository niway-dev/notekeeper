/**
 * Persists the bring-your-own Convex connection ({ convexUrl, token }) in localStorage and exposes
 * it as an external store (`subscribe` / `getSnapshot` / `getServerSnapshot`) for
 * `useSyncExternalStore`. Every storage access is wrapped: private windows and blocked site data
 * make localStorage throw, and the app must keep working with an in-memory connection then.
 * The token is never logged.
 */

export const STORAGE_KEY = "notekeeper.connection";

export interface Connection {
  readonly convexUrl: string;
  readonly token: string;
}

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Accepts https URLs, or http only for a local self-hosted backend. Returns the bare origin. */
export function validateConvexUrl(raw: string): UrlCheck {
  const value = raw.trim();
  if (value === "") return { ok: false, reason: "Enter your Convex deployment URL." };
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: "That is not a valid URL." };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "Remove credentials from the URL." };
  }
  const isLocal = LOCAL_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    return { ok: false, reason: "Use an https:// URL (http:// is only allowed for localhost)." };
  }
  return { ok: true, url: parsed.origin };
}

function isConnection(value: unknown): value is Connection {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.convexUrl === "string" &&
    typeof record.token === "string" &&
    record.token !== "" &&
    validateConvexUrl(record.convexUrl).ok
  );
}

function readStorage(): Connection | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return isConnection(parsed) ? { convexUrl: parsed.convexUrl, token: parsed.token } : null;
  } catch {
    return null;
  }
}

function writeStorage(connection: Connection | null): void {
  try {
    if (connection === null) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(connection));
  } catch {
    // Storage is unavailable: the in-memory connection still works for this tab.
  }
}

// `undefined` means "not read from storage yet".
let current: Connection | null | undefined;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** The current connection, or `null` when disconnected. Referentially stable between changes. */
export function getSnapshot(): Connection | null {
  if (current === undefined) current = readStorage();
  return current;
}

/** Server render snapshot: `undefined` means "unknown until the browser reads storage". */
export function getServerSnapshot(): undefined {
  return undefined;
}

function onStorageEvent(event: StorageEvent): void {
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  current = readStorage();
  emit();
}

export function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") {
    window.addEventListener("storage", onStorageEvent);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorageEvent);
    }
  };
}

/** Validates, normalizes and saves the connection. Nothing is stored when the URL is invalid. */
export function saveConnection(input: { convexUrl: string; token: string }): UrlCheck {
  const check = validateConvexUrl(input.convexUrl);
  if (!check.ok) return check;
  const token = input.token.trim();
  if (token === "") return { ok: false, reason: "Enter your Notekeeper token." };
  current = { convexUrl: check.url, token };
  writeStorage(current);
  emit();
  return check;
}

export function disconnect(): void {
  current = null;
  writeStorage(null);
  emit();
}

/** Forgets the in-memory copy so the next read goes to storage again. Used by tests. */
export function resetConnectionStoreCache(): void {
  current = undefined;
  emit();
}
