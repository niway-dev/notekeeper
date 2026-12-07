/**
 * Only here for StyleX. `@stylexjs/postcss-plugin` scans the StyleX sources
 * listed in `include` and writes the atomic CSS where a stylesheet says
 * `@stylex;` (src/stylex.css). Its options are the shared `stylexOptions`
 * plus `useCSSLayers`, as the shadcn-cssinjs registry requires.
 */
const { stylexOptions } = require("./stylex.options.cjs");

module.exports = {
  plugins: {
    "@stylexjs/postcss-plugin": {
      ...stylexOptions,
      include: ["src/components/**/*.tsx", "../tokens/stylex/*.stylex.ts"],
      useCSSLayers: true,
    },
  },
};
