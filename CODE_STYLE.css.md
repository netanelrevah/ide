# Code Style: CSS

## General
- No comments — ever, section banners and `ponytail:` notes included. Class and custom property names carry the
  meaning; a section that needs a banner is a stylesheet of its own.
- Native CSS only: nesting, `color-mix()`, container queries; no preprocessor.
- Biome formats and lints CSS like the TypeScript: one declaration per line, 120 columns.

## Names
- Classes are named by owner and role (`.git-row`, `.section-header`), semantic, never by look (`.red`, `.mt-2`).
- Custom properties are named by meaning (`--own-work`, `--problem-text`), one meaning each.

## Values
- Colours, fonts, radii and shadows only through custom properties declared under `:root`, never a literal; a new
  one is declared there first. Tint with `color-mix()`, don't add a near-copy.
- Logical properties (`margin-inline-start`, `padding-inline`, `inset-inline`, `text-align: start`), never raw
  `left` / `right`, so a right-to-left layout needs no rewrite.
