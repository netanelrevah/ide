/* The diff of a file the editor can't show it on, read-only: between two commits (a stash's, a pull request's) or of a
   deleted one. In the editing pane (app.tsx), nothing is checked out to see it. */
import { syntaxHighlighting } from "@codemirror/language";
import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Change } from "../git/git";
import { git } from "../git/git-output";
import { read_file } from "../ipc/files";
import { call_git_show_commit, call_git_show_head } from "../ipc/git";
import { onGitChanged } from "../ipc/watcher";
import {
  contextMenu,
  editorTheme,
  Header,
  highlightStyle,
  loadLanguage,
  menuItems,
  selectedLines,
  sendItem,
} from "./editor";
import type { Review } from "./review-comments";

/** `base`, `head`: hashes; the last commit when `base` is null, the worktree when `head` is. */
export type Diff = { cwd: string; base: string | null; head: string | null; change: Change };

/** Its new side is the worktree's file, so the editor on it shows the diff (editor.tsx) rather than this view. */
export const showsInEditor = ({ head, change }: Diff) => head === null && change.status !== "D";

type DiffViewProps = { diff: Diff; review: Review; onOpen: (path: string) => void; onClose: () => void };

export function DiffView({ diff, review, onOpen, onClose }: DiffViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const { cwd, base, head, change } = diff;
  const path = `${cwd}/${change.path}`;
  const [shown, setShown] = useState<EditorView>();
  const linesOf = (view: EditorView) => ({ ...selectedLines(view, path), revision: head ?? undefined });
  const comment = (view: EditorView) => review.comment(linesOf(view));
  useEffect(() => {
    let stale = false;
    let view: EditorView | undefined;
    setError("");
    if (change.added === undefined && change.status !== "U") {
      setError("A binary file: no text to compare.");
      return;
    }
    const readCommit = (hash: string | null) =>
      git(cwd, hash ? call_git_show_commit(hash, change.path) : call_git_show_head(change.path)).then((lines) =>
        lines.join("\n"),
      );
    // git's lines come without the last line break: the worktree's text drops its own.
    const readNow = () => (head ? readCommit(head) : read_file(cwd, path).then((text) => text.replace(/\r?\n$/, "")));
    const load = () =>
      Promise.all([
        "AU".includes(change.status) ? "" : readCommit(base),
        change.status === "D" ? "" : readNow(),
        loadLanguage(path),
      ]).then(
        ([original, doc, support]) => {
          if (stale) {
            return;
          }
          const scrollTop = view?.scrollDOM.scrollTop ?? 0;
          const state = EditorState.create({
            doc,
            extensions: [
              EditorState.readOnly.of(true),
              lineNumbers(),
              EditorView.lineWrapping,
              editorTheme,
              syntaxHighlighting(highlightStyle),
              support ?? [],
              contextMenu,
              menuItems.of((clicked) => [
                { label: "Comment…", action: () => comment(clicked) },
                sendItem(clicked, linesOf(clicked)),
              ]),
              unifiedMergeView({ original, gutter: false, mergeControls: false, collapseUnchanged: {} }),
            ],
          });
          const opening = !view;
          view ??= new EditorView({ parent: host.current! });
          setShown(view);
          view.setState(state);
          if (opening) {
            view.focus();
          }
          view.scrollDOM.scrollTop = scrollTop;
          setError("");
        },
        (failure) => stale || setError(failure instanceof Error ? failure.message : String(failure)),
      );
    load();
    const stop = head ? undefined : onGitChanged(cwd, load);
    return () => {
      stale = true;
      stop?.();
      view?.destroy();
      setShown(undefined);
    };
  }, [diff]);
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: Esc from the text inside; × is the control
    <section
      class="preview diff-view"
      aria-label="Diff"
      onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && onClose()}
    >
      <Header cwd={cwd} path={path}>
        <span class="original-revision">
          {base?.slice(0, 7) ?? "HEAD"} → {head?.slice(0, 7) ?? "now"}
        </span>
        <button title="Comment on the selected lines, for the agent" disabled={!shown} onClick={() => comment(shown!)}>
          Comment…
        </button>
        <button onClick={() => onOpen(path)}>Open the file</button>
        <button aria-label="Close the diff" title="Close (Esc)" onClick={onClose}>
          ×
        </button>
      </Header>
      {error && <p class="section-note">{error}</p>}
      <div class="editor" ref={host} />
      {review.list}
    </section>
  );
}
