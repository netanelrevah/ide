/* A file's diff between two commits, or a commit and the worktree, read-only: over the open file in
   the editing pane (app.tsx), nothing is checked out to see it. */
import { syntaxHighlighting } from "@codemirror/language";
import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Change } from "../git/git";
import { git } from "../git/git-output";
import { read_file } from "../ipc/files";
import { call_git_show_commit } from "../ipc/git";
import { onGitChanged } from "../ipc/watcher";
import { editorTheme, Header, highlightStyle, loadLanguage } from "./editor";

/** `base`, `head`: hashes; the worktree when `head` is null. */
export type Diff = { cwd: string; base: string; head: string | null; change: Change };

type DiffViewProps = { diff: Diff; onOpen: (path: string) => void; onClose: () => void };

export function DiffView({ diff, onOpen, onClose }: DiffViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const { cwd, base, head, change } = diff;
  const path = `${cwd}/${change.path}`;
  useEffect(() => {
    let stale = false;
    let view: EditorView | undefined;
    setError("");
    if (change.added === undefined && change.status !== "U") {
      setError("A binary file: no text to compare.");
      return;
    }
    const readCommit = (hash: string) =>
      git(cwd, call_git_show_commit(hash, change.path)).then((lines) => lines.join("\n"));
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
              unifiedMergeView({ original, gutter: false, mergeControls: false, collapseUnchanged: {} }),
            ],
          });
          const opening = !view;
          view ??= new EditorView({ parent: host.current! });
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
          {base.slice(0, 7)} → {head?.slice(0, 7) ?? "now"}
        </span>
        <button onClick={() => onOpen(path)}>Open the file</button>
        <button aria-label="Close the diff" title="Close (Esc)" onClick={onClose}>
          ×
        </button>
      </Header>
      {error && <p class="section-note">{error}</p>}
      <div class="editor" ref={host} />
    </section>
  );
}
