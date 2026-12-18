/* Editing pane: the editor on one file over the search bar, whose search takes the pane's place while it runs. */
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { useEffect, useRef, useState } from "preact/hooks";
import { missing_files, pick_file, read_file, write_file } from "../ipc/files";
import { onAgentRequest } from "../ipc/mcp";
import { useBinding } from "../keymap";
import { Search } from "../search/search";
import {
  Editor,
  Header,
  liveEditors,
  loadLanguage,
  positionOf,
  StatusLine,
  type Caret,
  type EditorSnapshot,
} from "./editor";
import { LanguageServerStatus, useLanguageServerKeys, useLanguageServers } from "./language-servers";

type OpenFileArguments = { path: string; line?: number; column?: number };

/* The agents' editor tools (src-tauri/src/mcp_server.rs lists them) on project `project`'s pane. */
function useAgentTools(
  project: string,
  latest: { current: { cwd: string; file?: { path: string }; view?: EditorView; onOpen: PaneProps["onOpen"] } },
) {
  useEffect(
    () =>
      onAgentRequest(project, async (tool, args) => {
        const { cwd, file, view, onOpen } = latest.current;
        switch (tool) {
          case "get_open_file": {
            if (!file || !view) throw "no file is open";
            const { from, to, head } = view.state.selection.main;
            return {
              path: file.path,
              caret: positionOf(view.state, head),
              selection: from === to ? null : { start: positionOf(view.state, from), end: positionOf(view.state, to) },
              selectedText: view.state.sliceDoc(from, to),
              unsaved: liveEditors.get(file.path)?.().saved !== view.state.sliceDoc(),
            };
          }
          case "open_file": {
            const { path: asked, line, column = 1 } = args as OpenFileArguments;
            const path = /^([a-z]:)?[\\/]/i.test(asked) ? asked : `${cwd}/${asked}`;
            if ((await missing_files(cwd, [path])).length) throw `${path}: no such file`;
            onOpen(path, line ? { line, column } : undefined);
            return { path };
          }
        }
        throw `no editor tool ${tool}`;
      }),
    [project],
  );
}

type PaneProps = {
  /** The project, whose agents' tool calls this pane answers; `cwd` may be one of its worktrees. */
  project: string;
  cwd: string;
  /** The project is on screen. */
  active: boolean;
  /** The editor shows its minimap. */
  minimap: boolean;
  path: string;
  restore?: EditorSnapshot;
  goTo?: { path: string; line: number; column: number };
  onOpen: (path: string, at?: { line: number; column: number }) => void;
  onCaret: (caret: Caret) => void;
  onEdit: (path: string, update: ViewUpdate) => void;
  onNewShell: (folder: string) => void;
  /** Each changed path's git status letter, for the search tree. */
  statuses: Map<string, string>;
  /** The open file's git state, for the status line. */
  fileGitState: string;
};

/* Shows `path` (absolute, "" for none) in the editor. A file that can't be read closes and is forgotten, with the
   error over the search. The picker (Ctrl O) asks for another through `onOpen`. `restore`: the editor a moved project
   brought, used on its own file; `goTo`: a caret to move to, used on its own file. */
export function EditingPane({
  project,
  cwd,
  active,
  minimap,
  path,
  restore,
  goTo,
  onOpen,
  onCaret,
  onEdit,
  onNewShell,
  statuses,
  fileGitState,
}: PaneProps) {
  const [file, setFile] = useState<{ path: string; text: string }>();
  const [error, setError] = useState("");
  const [view, setView] = useState<EditorView>();
  const [caret, setCaret] = useState<Caret>();
  // A call can come before an effect would re-register its listener with the new file.
  const latest = useRef({ cwd, file, view, onOpen });
  latest.current = { cwd, file, view, onOpen };
  useAgentTools(project, latest);
  const languageServers = useLanguageServers(project, cwd, onOpen);
  useLanguageServerKeys(active, latest);
  const server = file && languageServers.serverFor(file.path);
  // A failed or exited server gets another try when the next file opens: its environment may have been fixed.
  useEffect(() => {
    if (server?.state.kind === "failed" || server?.state.kind === "exited") server.restart();
  }, [file?.path]);
  // Used once: the first editor on its file takes it (children's effects run first), later ones read the file.
  const restoring = useRef(restore);
  useEffect(() => {
    if (file) restoring.current = undefined;
  }, [file]);
  useEffect(() => {
    if (!path) setFile(undefined);
    // With its language, so the file opens coloured.
    else
      Promise.all([read_file(cwd, path), loadLanguage(path)?.catch(() => undefined)]).then(
        ([text]) => {
          setFile({ path, text });
          setError("");
        },
        (error) => {
          setFile(undefined);
          setError(String(error));
          onOpen("");
        },
      );
  }, [cwd, path]);
  const open = () =>
    pick_file(cwd).then(
      (path) => path && onOpen(path),
      (e) => setError(String(e)),
    );
  const save = (text: string, expected: string | null) =>
    write_file(cwd, file!.path, text, expected).then(
      () => setError(""),
      (error) => {
        setError(String(error));
        return Promise.reject(error);
      },
    );
  useBinding(active, { keys: "Ctrl+KeyO", where: "editing", name: "Open a file", action: open });
  return (
    <div class="layer">
      <Search
        cwd={cwd}
        active={active}
        path={path}
        goTo={goTo}
        view={view}
        error={file ? "" : error}
        statuses={statuses}
        onOpen={onOpen}
        onNewShell={onNewShell}
      >
        {file && (
          <>
            <Header cwd={cwd} path={file.path} error={error} />
            <Editor
              key={file.path}
              cwd={cwd}
              doc={file.text}
              path={file.path}
              minimap={minimap}
              restore={restoring.current?.path === file.path ? restoring.current : undefined}
              onSave={save}
              goTo={goTo?.path === file.path ? goTo : undefined}
              onCaret={(caret) => {
                setCaret(caret);
                onCaret(caret);
              }}
              onEdit={onEdit}
              onGone={() => {
                setError("");
                onOpen("");
              }}
              onDiskTextLoaded={() => setError("")}
              onView={(shown) => {
                setView(shown);
                if (shown) languageServers.viewShown(file.path, shown);
              }}
              extensions={languageServers.extensionFor(file.path)}
            />
            {view && (
              <StatusLine view={view} path={file.path} caret={caret} gitState={fileGitState}>
                {server && <LanguageServerStatus server={server} />}
              </StatusLine>
            )}
          </>
        )}
      </Search>
    </div>
  );
}
