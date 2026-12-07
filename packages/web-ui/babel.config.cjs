/**
 * Read ONLY by @stylexjs/postcss-plugin, which parses the files in its
 * `include` globs with this config to find stylex.create calls. Vite's React
 * transform does not load config files (it gets its plugins inline from
 * stylex.babel.ts), so this cannot double-transform the build.
 */
const { stylexOptions } = require("./stylex.options.cjs");

module.exports = {
  presets: ["@babel/preset-typescript", ["@babel/preset-react", { runtime: "automatic" }]],
  plugins: [["@stylexjs/babel-plugin", stylexOptions]],
};
