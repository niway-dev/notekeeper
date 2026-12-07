# @notekeeper/web-ui

Shared UI component library for the notekeeper monorepo.

## Installation

This package is part of the monorepo workspace. Install dependencies:

```bash
bun install
```

## Development

Build the library:

```bash
bun run build
```

Watch mode for development:

```bash
bun run dev
```

The build process uses Vite to:

- Bundle and optimize components
- Generate TypeScript declarations
- Inject CSS automatically
- Create source maps

### Adding Components with shadcn/ui

This package uses shadcn/ui for component management. To add new components:

```bash
# From the package directory
cd packages/web-ui
npx shadcn@latest add button

# Or use --cwd flag from root
npx shadcn@latest add button --cwd packages/web-ui
```

The components are shadcn-cssinjs registry components, stored in `src/components/ui/`
(`aliases.ui` in `components.json`). Add one from the registry, then export it from
`src/index.ts`:

```bash
bunx shadcn@latest add https://shadcn-cssinjs.com/r/<name>.json
```

Their colors come from the shadcn CSS variables in `@notekeeper/tokens/css/theme.css`
(Niway values, dark mode via the `.dark` class). To rebrand, change the values in
`packages/tokens/stylex/tokens.stylex.ts` and `packages/tokens/css/theme.css`.

## Usage

### Import Components

```tsx
import { Button, Card } from "@notekeeper/web-ui";
```

### Import Styles

```tsx
import "@notekeeper/web-ui/styles.css";
```

## Components

Accordion, Alert, AlertDialog, Avatar, Badge, Button, Card, Checkbox, Dialog,
DropdownMenu, Empty, Field, Input, Label, Select, Separator, Sheet, Sidebar,
Skeleton, Sonner (Toaster), Table, Textarea, Tooltip, and MarkdownContent
(`src/components/markdown-content.tsx`). `src/index.ts` is the source of truth.

## Build Output

- `dist/index.es.js` - Bundled ES module
- `dist/index.d.ts` - TypeScript declarations
- `dist/index.css` - Compiled stylesheet
- Source maps are included for debugging
