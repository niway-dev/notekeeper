import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  STORAGE_KEY,
  disconnect,
  getSnapshot,
  resetConnectionStoreCache,
  saveConnection,
  subscribe,
  validateConvexUrl,
} from "./connection-store";

beforeEach(() => {
  window.localStorage.clear();
  resetConnectionStoreCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("validateConvexUrl", () => {
  it("accepts https URLs and normalizes to the origin", () => {
    expect(validateConvexUrl(" https://happy-fox-1.convex.cloud/ ")).toEqual({
      ok: true,
      url: "https://happy-fox-1.convex.cloud",
    });
    expect(validateConvexUrl("https://convex.example.com:3210/api")).toEqual({
      ok: true,
      url: "https://convex.example.com:3210",
    });
  });

  it("accepts http only for localhost", () => {
    expect(validateConvexUrl("http://127.0.0.1:3210").ok).toBe(true);
    expect(validateConvexUrl("http://localhost:3210").ok).toBe(true);
    expect(validateConvexUrl("http://example.com").ok).toBe(false);
  });

  it("rejects empty, malformed and credentialed URLs", () => {
    expect(validateConvexUrl("").ok).toBe(false);
    expect(validateConvexUrl("not a url").ok).toBe(false);
    expect(validateConvexUrl("ftp://x.convex.cloud").ok).toBe(false);
    expect(validateConvexUrl("https://user:pw@x.convex.cloud").ok).toBe(false);
  });
});

describe("connection store", () => {
  it("starts disconnected", () => {
    expect(getSnapshot()).toBeNull();
  });

  it("saves, persists and notifies subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);
    const result = saveConnection({ convexUrl: "https://a.convex.cloud/", token: " secret " });
    expect(result.ok).toBe(true);
    expect(getSnapshot()).toEqual({ convexUrl: "https://a.convex.cloud", token: "secret" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null")).toEqual({
      convexUrl: "https://a.convex.cloud",
      token: "secret",
    });
    unsubscribe();
  });

  it("keeps a stable snapshot between changes", () => {
    saveConnection({ convexUrl: "https://a.convex.cloud", token: "t" });
    expect(getSnapshot()).toBe(getSnapshot());
  });

  it("restores a saved connection after a reload", () => {
    saveConnection({ convexUrl: "https://a.convex.cloud", token: "t" });
    resetConnectionStoreCache();
    expect(getSnapshot()).toEqual({ convexUrl: "https://a.convex.cloud", token: "t" });
  });

  it("rejects an invalid URL or empty token without storing anything", () => {
    expect(saveConnection({ convexUrl: "nope", token: "t" }).ok).toBe(false);
    expect(saveConnection({ convexUrl: "https://a.convex.cloud", token: "  " }).ok).toBe(false);
    expect(getSnapshot()).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("ignores corrupt or invalid stored values", () => {
    window.localStorage.setItem(STORAGE_KEY, "{not json");
    resetConnectionStoreCache();
    expect(getSnapshot()).toBeNull();
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ convexUrl: "http://x.com", token: "t" }),
    );
    resetConnectionStoreCache();
    expect(getSnapshot()).toBeNull();
  });

  it("disconnect clears memory and storage and notifies", () => {
    saveConnection({ convexUrl: "https://a.convex.cloud", token: "t" });
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);
    disconnect();
    expect(getSnapshot()).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("keeps working in memory when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    resetConnectionStoreCache();
    expect(getSnapshot()).toBeNull();
    expect(saveConnection({ convexUrl: "https://a.convex.cloud", token: "t" }).ok).toBe(true);
    expect(getSnapshot()?.token).toBe("t");
    expect(() => disconnect()).not.toThrow();
    expect(getSnapshot()).toBeNull();
  });
});
