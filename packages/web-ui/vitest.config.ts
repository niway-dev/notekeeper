import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { stylexBabel } from "./stylex.babel";

export default defineConfig({
  plugins: [react({ babel: { plugins: [stylexBabel] } })],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.tsx"],
    setupFiles: ["./src/vitest.setup.ts"],
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    // Tests must use the workspace React, not the bundled `dist/` copy this
    // package ships. Without `development` + dedupe, `@base-ui/react` sees two
    // React instances and throws "Invalid hook call".
    conditions: ["development"],
    dedupe: ["react", "react-dom", "@base-ui/react"],
  },
});
