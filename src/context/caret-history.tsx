/* Caret history: the carets visited, Alt+← / Alt+→ stepping over those in deleted files; while Alt stays down a box
   over the editor lists them. */
import { useEffect, useRef } from "preact/hooks";
import type { ViewUpdate } from "@codemirror/view";
import { positionOf, type Caret } from "../editor/editor";
import { icon } from "./section";

const clockIcon = icon("M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM8 4.5V8l2.5 1.5");

/** The carets visited, oldest first; `index` is the one back / forward stands on. */
export type CaretHistory = { entries: Caret[]; index: number };

/* A move within a few lines of the current entry updates it, so typing and arrowing around don't fill the history;
   a move away drops the entries ahead (like a browser's forward) and starts a new one. */
export function recordCaret({ entries, index }: CaretHistory, caret: Caret): CaretHistory {
  const current = entries[index];
  if (current?.path === caret.path && Math.abs(current.line - caret.line) < 10)
    return { entries: entries.map((e, i) => (i === index ? caret : e)), index };
  const kept = [...entries.slice(0, index + 1), caret].slice(-50);
  return { entries: kept, index: kept.length - 1 };
}

/* An edit of `path` moves its entries along; the same object back when it has none, so typing renders nothing more. */
export function mapCarets(history: CaretHistory, path: string, { state, changes }: ViewUpdate): CaretHistory {
  if (!history.entries.some((caret) => caret.path === path)) return history;
  const entries = history.entries.map((caret) => {
    if (caret.path !== path) return caret;
    const offset = changes.mapPos(Math.min(caret.offset, changes.length)); // the file may be shorter since the visit
    return { ...caret, offset, ...positionOf(state, offset), text: state.doc.lineAt(offset).text.trim() };
  });
  return { ...history, entries };
}

export const reachableCaret = ({ entries, index }: CaretHistory, missing: string[], direction: number) => {
  let reached = index + direction;
  while (entries[reached] && missing.includes(entries[reached]!.path)) reached += direction;
  return entries[reached] ? reached : undefined;
};

const ago = (time: number) => {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  return minutes < 1
    ? "now"
    : minutes < 60
      ? `${minutes}m`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)}h`
        : `${Math.floor(minutes / 1440)}d`;
};

type BoxProps = { history: CaretHistory; missing: string[]; onGo: (index: number) => void };

/* Opened by double Alt: newest first, the current entry highlighted. */
export function CaretHistoryBox({ history, missing, onGo }: BoxProps) {
  const { entries, index } = history;
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => current.current?.scrollIntoView({ block: "nearest" }), [index]);
  return (
    <section
      class="context-section caret-box"
      aria-label="Caret history"
      onMouseDown={(event) => event.preventDefault()}
    >
      <h2 class="section-header">
        {clockIcon}Caret history<span class="detail">{entries.length}</span>
      </h2>
      <div class="section-body">
        {entries
          .map((c, i) => (
            <button
              key={i}
              ref={i === index ? current : undefined}
              class="section-row"
              aria-current={i === index}
              disabled={missing.includes(c.path)}
              onClick={() => onGo(i)}
            >
              <span>
                {c.path.split(/[\\/]/).at(-1)}:{c.line}:{c.column}
              </span>
              <span class="row-secondary">{c.text}</span>
              <span class="row-meta">{ago(c.time)}</span>
            </button>
          ))
          .reverse()}
      </div>
    </section>
  );
}
