import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // convex-test must be bundled by vite so `import.meta.glob` modules resolve.
    server: { deps: { inline: ["convex-test"] } },
  },
});
