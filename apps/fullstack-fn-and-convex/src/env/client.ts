import { ENV } from "../env.generated";

// Written as `ENV.X` on purpose: the Varlock Vite plugin inlines `ENV.X` at build time for
// @public items. Re-exporting `ENV` itself would leave a runtime lookup in the browser bundle.
export const env = { VITE_CONVEX_URL: ENV.VITE_CONVEX_URL };
