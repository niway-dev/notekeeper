import { ConvexError } from "convex/values";

declare const process: { env: Record<string, string | undefined> };

/**
 * Constant-time string comparison: the loop always walks the longer input and
 * folds the length difference into the result, so timing does not reveal how
 * much of the token matched.
 */
export function safeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < length; i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

/** True when `provided` equals the deployment's `NOTEKEEPER_TOKEN`. An unset token rejects everything. */
export function isAuthorized(provided: string | null | undefined): boolean {
  const expected = process.env.NOTEKEEPER_TOKEN;
  if (expected === undefined || expected === "") return false;
  if (typeof provided !== "string") return false;
  return safeEqual(provided, expected);
}

export function assertToken(provided: string | null | undefined): void {
  if (!isAuthorized(provided)) throw new ConvexError("unauthorized");
}

/** Extracts the token from an `Authorization: Bearer <token>` header value. */
export function bearerToken(header: string | null | undefined): string | null {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}
