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
  dts: true,
  external: [],
  target: "es2022",
  treeshake: true,
  minify: false,
});
