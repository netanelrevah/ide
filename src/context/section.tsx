import type { RefObject, TargetedKeyboardEvent } from "preact";
import { useEffect, useState } from "preact/hooks";

export const renderSectionIcon = (path: string) => (
  <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
    <path d={path} />
  </svg>
);

/** A tree row's left padding: the section's 14px (less the row's 4px inset), then 12px per level. */
export const indentRow = (depth: number) => ({ paddingLeft: `${10 + depth * 12}px` });
export const toggleItem = <Item extends string>(items: Item[], item: Item) =>
  items.includes(item) ? items.filter((other) => other !== item) : [...items, item];

export const DirectoryToggle = ({ pressed, onToggle }: { pressed: boolean; onToggle: (pressed: boolean) => void }) => (
  <button
    aria-pressed={pressed}
    aria-label="Group by directory"
    title="Group by directory"
    onClick={() => onToggle(!pressed)}
  >
    {renderSectionIcon("M3 2v9.5h4M3 5h4M9 3h4.5v4H9zM9 9.5h4.5v4H9z")}
  </button>
);

type GroupRowProps = { label: string; count?: number; expanded: boolean; filtering: boolean; onToggle: () => void };

/** A group's row, that opens it. While filtering every group is open: a header, with nothing to click. */
export const GroupRow = ({ label, count, expanded, filtering, onToggle }: GroupRowProps) => {
  const text = `${label}${expanded && count !== undefined ? ` · ${count}` : ""}`;
  return filtering ? (
    <div class="git-list-header">{text}</div>
  ) : (
    <button class="section-row" aria-expanded={expanded} onClick={onToggle}>
      <span class="twisty">{expanded ? "▾" : "▸"}</span>
      {text}
    </button>
  );
};

/** A section's arrow keys: up and down its rows, down into them from its filter; right and left open and close one. */
export function moveInRows(event: TargetedKeyboardEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".section-row:not(:disabled)")];
  const index = rows.indexOf(target);
  if (index < 0 && !(target.matches(".section-filter") && event.key === "ArrowDown")) {
    return;
  }
  const row = { ArrowDown: rows[index + 1], ArrowUp: rows[index - 1], Home: rows[0], End: rows.at(-1) }[event.key];
  if (row) {
    event.preventDefault();
    row.focus();
  } else if (target.ariaExpanded === { ArrowRight: "false", ArrowLeft: "true" }[event.key]) {
    event.preventDefault();
    target.click();
  }
}

export function useOnScreen(element: RefObject<HTMLElement | null>) {
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)!.isIntersecting));
    observer.observe(element.current!);
    return () => observer.disconnect();
  }, []);
  return onScreen;
}
