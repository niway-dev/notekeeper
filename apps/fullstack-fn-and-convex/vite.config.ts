import { createRequire } from "node:module";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { varlockCloudflareVitePlugin } from "@varlock/cloudflare-integration";

// The StyleX options are shared with babel.config.cjs and postcss.config.cjs.
const require = createRequire(import.meta.url);
const { stylexOptions } = require("./stylex.options.cjs") as {
  stylexOptions: Record<string, unknown>;
};

export default defineConfig({
  plugins: [
    tsconfigPaths(),
    tanstackStart(),
    varlockCloudflareVitePlugin({ viteEnvironment: { name: "ssr" }, inspectorPort: 9234 }),
    viteReact({
      babel: {
        plugins: [["@stylexjs/babel-plugin", stylexOptions]],
      },
    }),
  ],
  server: {
    port: 3004,
  },
});
