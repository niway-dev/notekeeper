import { httpRouter } from "convex/server";
import { AckRefreshRequestSchema, SyncRequestSchema } from "../src/syncContract";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { bearerToken, isAuthorized } from "./auth";

const http = httpRouter();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const unauthorized = () => json({ error: "unauthorized" }, 401);

http.route({
  path: "/api/sync",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!isAuthorized(bearerToken(request.headers.get("Authorization")))) return unauthorized();

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    const parsed = SyncRequestSchema.safeParse(body);
    if (!parsed.success) return json({ error: "invalid_request" }, 400);

    const result = await ctx.runMutation(internal.patches.applyFromDaemonInternal, parsed.data);
    return json(result);
  }),
});

http.route({
  path: "/api/ack-refresh",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!isAuthorized(bearerToken(request.headers.get("Authorization")))) return unauthorized();

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    const parsed = AckRefreshRequestSchema.safeParse(body);
    if (!parsed.success) return json({ error: "invalid_request" }, 400);

    const result = await ctx.runMutation(internal.threads.ackRefreshInternal, parsed.data);
    return json(result);
  }),
});

http.route({
  path: "/api/pending-refreshes",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    if (!isAuthorized(bearerToken(request.headers.get("Authorization")))) return unauthorized();

    const machineId = new URL(request.url).searchParams.get("machineId");
    if (machineId === null || machineId === "") return json({ error: "missing_machine_id" }, 400);

    const canonicalThreadIds = await ctx.runQuery(internal.threads.pendingRefreshesInternal, {
      machineId,
    });
    return json({ canonicalThreadIds });
  }),
});

export default http;
