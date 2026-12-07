# ADR 0004 — StyleX and the shadcn-cssinjs registry style the web apps, not Tailwind

- **Status:** accepted
- **Date:** 2026-12-03
- **Applies to:** `packages/web-ui`, `packages/tokens`, `apps/web-hono`, `apps/web-elysia`,
  `apps/fullstack-fn-only`, `apps/fullstack-fn-and-convex`
- **Implemented in:** [PR #33](https://github.com/niway-dev/notekeeper/pull/33) (merged,
  commit `f776704`)

## Context

The template shipped Tailwind with hand-wrapped shadcn/ui components. Every cloned project then
restyled the same pieces. Projects that adopted StyleX (Kaipu) carried Tailwind and StyleX side
by side: two styling systems, and the same styles written twice. A new project needs one styling
system, a token set to re-skin from, and components that can be added later without hand-porting.

## Decision

1. **Web apps and `web-ui` are styled with StyleX 0.19 only.**
2. **`web-ui` components are copied from the shadcn-cssinjs registry**
   (<https://github.com/shadcn-labs/shadcn-cssinjs>, MIT, "Copyright (c) 2026 Shadcn Labs"). The
   license is kept in `packages/web-ui/src/components/ui/LICENSE` and shipped in the package. The
   registry is shadcn/ui ported to StyleX on Base UI, the primitive library the template already
   used. New components come with
   `bunx shadcn@latest add https://shadcn-cssinjs.com/r/<name>.json`.
3. **Niway design-system values are mapped onto the standard shadcn CSS variables** (`--background`,
   `--primary`, ...) in `packages/tokens/css/theme.css`, with a `.dark` class theme. Registry
   components work unedited. Niway-named StyleX tokens (`packages/tokens/stylex/tokens.stylex.ts`,
   imported as `@notekeeper/tokens/tokens.stylex`) cover spacing, type and radius for app
   screens.
4. **Tailwind was removed in one step, not after a transition.** A fresh template has no product
   screens to protect, so there is nothing to keep working during a move.

## Alternatives rejected

- **Keep Tailwind with shadcn/ui.** Once a project adopts StyleX, it runs two systems and writes
  the same styles twice.
- **Convert our existing components to StyleX by hand.** This is the same work every time shadcn
  adds a component. The registry already does it.
- **A Tailwind-to-StyleX transition period (what Kaipu's spec does).** Useful only when product
  screens must keep working during the move. The template has none.

## Consequences

- Registry files are vendored, and we own them. Review fixes already diverge from upstream:
  Alert icon detection, sidebar collapse and focus rings, and typed `style` props. Re-running
  `shadcn add` over an existing component undoes them. Diff before overwriting.
- StyleX has no descendant selectors. Icon sizes inside Alert, Empty and similar components are
  therefore set at the call site (for example, the lucide `size` prop).
- Build wiring: one shared options object, `packages/web-ui/stylex.options.cjs`, feeds Babel,
  PostCSS and Vitest. Each app spreads it into its own `stylex.options.cjs`.
- The registry project is small: one main maintainer, about 130 stars. If it stops being
  maintained, we keep our copies and lose only the `shadcn add` shortcut.

## Not done here

- Styling the desktop apps. They use CSS Modules over the token sheet, per
  the [desktop app ADR](0001-desktop-app.md). Mobile apps are out of scope too.
- A product dark-mode spec. The dark values were derived from Niway's marketing dark scope and
  are a starting point, not a design decision for any product.

## What would reopen this

- The shadcn-cssinjs registry is abandoned or changes license.
- StyleX drops a feature the build relies on: `defineConsts`, or CSS layers through the PostCSS
  plugin.
- A project needs Tailwind-only tooling that has no StyleX equivalent.
