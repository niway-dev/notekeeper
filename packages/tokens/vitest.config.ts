import { transformAsync } from "@babel/core";
import { defineConfig, type Plugin } from "vitest/config";

/**
 * `defineVars` is a compile-time call: the StyleX Babel plugin must transform
 * `*.stylex.ts` before the module runs. This config only sets `dev: false`.
 * It does not import the shared `packages/web-ui/stylex.options.cjs`, so the
 * class names are not guaranteed to match web-ui. The tests only check that
 * the properties exist, so that does not matter here.
 */
const styleXTransform: Plugin = {
  name: "stylex-babel",
  enforce: "pre",
  async transform(code, id) {
    if (!id.endsWith(".stylex.ts")) return;
    const result = await transformAsync(code, {
      filename: id,
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ["typescript"] },
      plugins: [
        [
          "@stylexjs/babel-plugin",
          {
            dev: false,
            runtimeInjection: false,
            treeshakeCompensation: true,
            unstable_moduleResolution: { type: "commonJS" },
          },
        ],
      ],
    });
    return result?.code ? { code: result.code, map: result.map } : undefined;
  },
};

export default defineConfig({
  plugins: [styleXTransform],
  test: {
    include: ["src/**/*.test.ts"],
  },
});
