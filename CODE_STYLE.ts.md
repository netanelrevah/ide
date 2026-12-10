# Code Style: TypeScript

## General
- Spelled-out names, also in callbacks: `event`, `index`, `tab`, never `e`, `i`, `t`.
- No comments or JSDoc — ever, `ponytail:` notes included. Don't restate what code does; extract instead.
- One concern per file.
- `tsconfig` is strict, plus `noUnusedLocals`, `noUnusedParameters`, `noUncheckedIndexedAccess`,
  `verbatimModuleSyntax`. Keep the build clean: no unused symbols, `import type` for type-only imports.
- Run tools through `npm run <script>`, never `node` or `npx`; add a script when one is missing.

## Preact
- Function components only. JSX uses `class=` (not `className`), `jsxImportSource: preact`.
- A component reads as a list of named hooks, one per concern (`useOpenFile`, `useCaretHistory`); the JSX wires them.

## Dependencies (supply chain)
- Exact versions only: `.npmrc` `save-exact=true`; `package-lock.json` is committed.
- **14-day cooldown:** never adopt a release (direct or transitive) younger than 14 days. Install with
  `--before=<today-14d>`.
- npm lifecycle scripts are disabled (`ignore-scripts=true`).
- Prefer the platform over a new dependency.
