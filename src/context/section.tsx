import type { RefObject } from "preact";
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

export function useOnScreen(element: RefObject<HTMLElement | null>) {
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)!.isIntersecting));
    observer.observe(element.current!);
    return () => observer.disconnect();
  }, []);
  return onScreen;
}
