/* What the Context drawer's sections share: their stroke icons, a tree row's indent, and folding a folder. */

export const icon = (path: string) => (
  <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
    <path d={path} />
  </svg>
);

/** A tree row's left padding: the section's 14px (less the row's 4px inset), then 12px per level. */
export const indent = (depth: number) => ({ paddingLeft: `${10 + depth * 12}px` });
export const toggled = (items: string[], item: string) =>
  items.includes(item) ? items.filter((other) => other !== item) : [...items, item];
