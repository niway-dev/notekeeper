import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    bin: "src/bin.ts",
  },
  exports: {
    devExports: true,
    // The bin entry is not part of the public exports map.
    customExports(exports) {
      delete exports["./bin"];
      return exports;
    },
  },
  format: ["esm"],
  outDir: "dist",
  clean: true,
  sourcemap: true,
  dts: { eager: true },
  // bun:sqlite is a Bun built-in; the workspace packages ship raw TypeScript, so bundle them.
  external: ["bun:sqlite"],
  noExternal: [/^@notekeeper\//],
  // db/client.ts reads these next to the bundle via import.meta.url.
  copy: [
    { from: "src/db/schema.sql", to: "dist", flatten: true },
    { from: "src/db/queries/*.sql", to: "dist/queries", flatten: true },
  ],
  target: "es2022",
  treeshake: true,
  minify: false,
});
