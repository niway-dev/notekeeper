import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The same StyleX options as the build, so test class names match what ships.
const require = createRequire(import.meta.url);
const { stylexOptions } = require("./stylex.options.cjs") as {
  stylexOptions: Record<string, unknown>;
};

export default defineConfig({
  // Cast: @vitejs/plugin-react and vitest resolve different Vite copies, so their Plugin types differ.
  plugins: [react({ babel: { plugins: [["@stylexjs/babel-plugin", stylexOptions]] } }) as never],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/vitest.setup.ts"],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // The package's "development" export condition points at src/, which needs web-ui's own
      // `@/*` alias. Tests use the built bundle, exactly as the app does.
      "@notekeeper/web-ui": fileURLToPath(
        new URL("../../packages/web-ui/dist/index.es.js", import.meta.url),
      ),
    },
    // One React for the app and web-ui (workspace packages can resolve a second copy)..
    dedupe: ["react", "react-dom", "@base-ui/react"],
  },
});
