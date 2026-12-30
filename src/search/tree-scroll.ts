/* The files tree's scroll, kept in localStorage as the first row in view: the tree is rendered anew each time it shows.
   Its folders list one by one, so the place is taken up again after each, until the user scrolls, clicks or types. */
import type { RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

const findRow = (tree: HTMLElement, key: string) =>
  tree.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? undefined;

/** `firstKey`: the row to start at with no scroll kept. Returns `scrollToRow`, which waits for the row of a folder still
    listing. */
export function useTreeScroll(
  tree: RefObject<HTMLElement | null>,
  storageKey: string,
  shown: boolean,
  firstKey: string,
) {
  const settle = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    const element = tree.current;
    if (!shown || !element) {
      return;
    }
    const offsetOf = (row: HTMLElement) => row.getBoundingClientRect().top - element.getBoundingClientRect().top;
    const saved: { key: string; offset: number } | null = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    const restore = () => {
      const row = findRow(element, saved?.key ?? firstKey);
      if (!saved) {
        row?.scrollIntoView({ block: "center" });
      } else if (row) {
        element.scrollTop += offsetOf(row) - saved.offset;
      }
    };
    const save = () => {
      const rows = [...element.querySelectorAll<HTMLElement>("[data-key]")];
      const first = rows.find((row) => offsetOf(row) + row.offsetHeight > 0);
      if (first && settle.current !== restore) {
        localStorage.setItem(storageKey, JSON.stringify({ key: first.dataset.key, offset: offsetOf(first) }));
      }
    };
    settle.current = restore;
    restore();
    const observer = new MutationObserver(() => settle.current?.());
    observer.observe(element, { childList: true, subtree: true });
    const listeners = new AbortController();
    element.addEventListener("scroll", save, { signal: listeners.signal });
    for (const act of ["wheel", "pointerdown", "keydown"]) {
      const stopSettling = () => {
        settle.current = undefined;
      };
      addEventListener(act, stopSettling, { capture: true, passive: true, signal: listeners.signal });
    }
    return () => {
      observer.disconnect();
      listeners.abort();
    };
  }, [storageKey, shown]);
  return (key: string) => {
    settle.current = () => tree.current && findRow(tree.current, key)?.scrollIntoView({ block: "center" });
    settle.current();
  };
}
