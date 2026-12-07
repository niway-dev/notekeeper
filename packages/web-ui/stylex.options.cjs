/**
 * The one set of StyleX options, shared by every transform in this package:
 * the Babel plugin (`stylex.babel.ts`, used inline by the Vite and Vitest React
 * transforms), the Babel config (`babel.config.cjs`) and the PostCSS plugin
 * (`postcss.config.cjs`). The values mirror the shadcn-cssinjs registry install
 * docs. A disagreement between the Babel and PostCSS sides emits class names
 * that the components do not reference, so change them here only.
 *
 * `dev: false` pins hashed class names in every environment. `rootDir` is this
 * package, so the module resolution does not depend on the process cwd.
 */
const stylexOptions = {
  dev: false,
  runtimeInjection: false,
  styleResolution: "property-specificity",
  treeshakeCompensation: true,
  unstable_moduleResolution: { type: "commonJS", rootDir: __dirname },
  // The StyleX resolver does not read tsconfig `paths`; mirror the `@/*` alias.
  aliases: { "@/*": [require("node:path").join(__dirname, "src/*")] },
};

module.exports = { stylexOptions };
