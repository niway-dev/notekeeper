import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { todos: "src/todos/index.ts", "working-memory": "src/working-memory/index.ts" },

  exports: {
    devExports: true,
    // Keep the template's root entry pointing at todos next to the subpath entries.
    customExports(exports) {
      exports["."] = exports["./todos"];
      return exports;
    },
  },
  format: ["esm"],

  outDir: "dist",
  clean: true,
  sourcemap: true,

  dts: true,

  external: [],

  target: "es2022",

  treeshake: true,
  minify: false,
});
