/**
 * `@stylexjs/postcss-plugin` scans the StyleX sources listed in `include` and
 * writes their atomic CSS where a stylesheet says `@stylex;` (src/index.css).
 * The include list covers this app, the web-ui components it renders, and the
 * shared tokens, because each of them defines or uses StyleX styles.
 */
const { stylexOptions } = require("./stylex.options.cjs");

module.exports = {
  plugins: {
    "@stylexjs/postcss-plugin": {
      ...stylexOptions,
      include: [
        "src/**/*.tsx",
        "../../packages/web-ui/src/components/**/*.tsx",
        "../../packages/web-ui/src/lib/**/*.stylex.ts",
        "../../packages/tokens/stylex/*.stylex.ts",
      ],
      useCSSLayers: true,
    },
  },
};
