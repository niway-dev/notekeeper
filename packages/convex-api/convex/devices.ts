import { v } from "convex/values";
import { query } from "./_generated/server";
import { assertToken } from "./auth";

/** Machines that have synced, most recently seen first. */
export const list = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    assertToken(args.token);
    const rows = await ctx.db.query("devices").collect();
    return rows.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  },
});
