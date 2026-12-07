/**
 * This app's StyleX options. It starts from the shared set in
 * packages/web-ui/stylex.options.cjs and changes only what depends on the
 * app folder: the module-resolution root and the `@/*` alias. The Babel plugin
 * (vite.config.ts), babel.config.cjs and postcss.config.cjs all read this one
 * object, so the class names they emit always match.
 */
const path = require("node:path");
const { stylexOptions: shared } = require("../../packages/web-ui/stylex.options.cjs");

const stylexOptions = {
  ...shared,
  unstable_moduleResolution: { type: "commonJS", rootDir: __dirname },
  // The postcss scan also reads web-ui components, which import their own `@/*`
  // modules, so the alias falls back to web-ui's src after this app's src.
  aliases: {
    "@/*": [path.join(__dirname, "src/*"), path.join(__dirname, "../../packages/web-ui/src/*")],
  },
};

module.exports = { stylexOptions };
