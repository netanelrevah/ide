/* Editing pane: the editor on one file over the search bar, whose search takes the pane's place while it runs. */
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { useEffect, useRef, useState } from "preact/hooks";
import { missing_files, pick_file, read_file, write_file } from "../ipc/files";
import { onAgentRequest, share_open_file } from "../ipc/mcp";
import { useBinding } from "../keymap";
import { Search } from "../search/search";
import { withForwardSlashes } from "../window/topbar";
import { Diagram, type DiagramHighlight, isDiagram } from "./diagram";
import type { Diff } from "./diff-view";
import {
  type Caret,
  Editor,
  type EditorSnapshot,
  endHighlight,
  Header,
  type Highlight,
  highlightLines,
  liveEditors,
  loadLanguage,
  menuItems,
  positionOf,
  StatusLine,
  selectedLines,
} from "./editor";
import { LanguageServerStatus, useLanguageServerKeys, useLanguageServers } from "./language-servers";
import type { Review } from "./review-comments";

type OpenFileArguments = { path: string; line?: number; column?: number; preview?: boolean };
type HighlightArguments = { path: string; tooltip?: string; timeout_seconds?: number };
type HighlightLinesArguments = HighlightArguments & { start_line: number; end_line?: number };
type HighlightDiagramArguments = HighlightArguments & { elements: string[] };
/** A diagram highlight with `elements`, else lines. */
type TourStop = { path: string; start_line?: number; end_line?: number; elements?: string[]; tooltip?: string };
type StartTourArguments = { stops: TourStop[]; seconds: number };
type Tour = StartTourArguments & { at: number; paused: boolean; shows: number };

export const absolutePath = (cwd: string, path: string) => (/^([a-z]:)?[\\/]/i.test(path) ? path : `${cwd}/${path}`);

const checkDiagram = (path: string) => {
  if (!isDiagram(path)) {
    throw `${path}: not a mermaid file (.mmd, .mermaid)`;
  }
};

type Latest = {
  active: boolean;
  cwd: string;
  file?: { path: string };
  view?: EditorView;
  onOpen: PaneProps["onOpen"];
  setPreviewing: (previewing: boolean) => void;
  showHighlight: (path: string, highlight: Highlight) => void;
  showDiagramHighlight: (path: string, highlight: DiagramHighlight) => void;
  startTour: (tour: StartTourArguments) => void;
  endTour: () => void;
};

/* The agents' editor tools (core/src/mcp_server.rs lists them) on project `project`'s pane. */
function useAgentTools(project: string, latest: { current: Latest }) {
  useEffect(
    () =>
      onAgentRequest(project, async (tool, args) => {
        const { cwd, file, view, onOpen, setPreviewing, showHighlight, showDiagramHighlight, startTour, endTour } =
          latest.current;
        const existing = async (asked: string) => {
          const path = absolutePath(cwd, asked);
          if ((await missing_files(cwd, [path])).length) {
            throw `${path}: no such file`;
          }
          return path;
        };
        switch (tool) {
          case "get_open_file": {
            if (!file || !view) {
              throw "no file is open";
            }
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
            const { path: asked, line, column = 1, preview } = args as OpenFileArguments;
            const path = await existing(asked);
            if (preview !== undefined) {
              checkDiagram(path);
              setPreviewing(preview);
            }
            onOpen(path, line ? { line, column } : undefined);
            return { path };
          }
          case "highlight_lines": {
            const { path: asked, start_line, end_line, tooltip, timeout_seconds } = args as HighlightLinesArguments;
            const path = await existing(asked);
            showHighlight(path, { startLine: start_line, endLine: end_line, tooltip, seconds: timeout_seconds });
            return { path };
          }
          case "highlight_diagram": {
            const { path: asked, elements, tooltip, timeout_seconds } = args as HighlightDiagramArguments;
            const path = await existing(asked);
            checkDiagram(path);
            showDiagramHighlight(path, { elements, tooltip, seconds: timeout_seconds });
            return { path };
          }
          case "start_tour": {
            const { stops: asked, seconds } = args as StartTourArguments;
            const stops = await Promise.all(asked.map(async (stop) => ({ ...stop, path: await existing(stop.path) })));
            for (const stop of stops) {
              if (stop.elements) {
                checkDiagram(stop.path);
              }
            }
            startTour({ stops, seconds });
            return { paths: stops.map((stop) => stop.path) };
          }
          case "stop_tour":
            endTour();
            return {};
          // Not an agent's tool: mcp_server.rs asks it after a notes edit. Why the user can't see the list (`shell`'s
          // tasks, or the project's notes), or null.
          case "notes_hidden_reason": {
            const { shell } = args as { shell?: string };
            if (document.hidden || !latest.current.active) {
              return "the IDE window is hidden or shows another project";
            }
            const card = [...document.querySelectorAll<HTMLElement>(".notes")].find((notes) =>
              notes.checkVisibility({ visibilityProperty: true }),
            );
            if (!card) {
              return "the window is too narrow for the notes card (2352 px)";
            }
            if (shell && card.dataset.tasksShell !== shell) {
              return "the terminal shows another shell";
            }
            return null;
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
  minimap: boolean;
  path: string;
  /** With no file open, the project-relative folder the files tree goes to. */
  folder?: string;
  restore?: EditorSnapshot;
  goTo?: { path: string; line: number; column: number };
  /** The diff to show in its file's editor. */
  diff?: Diff;
  review: Review;
  onOpen: (path: string, at?: { line: number; column: number }) => void;
  /** `path`, the open file, isn't on the disk any more: something else has to open. */
  onGone: (path: string) => void;
  onCaret: (caret: Caret) => void;
  onEdit: (path: string, update: ViewUpdate) => void;
  onNewShell: (folder: string) => void;
  statuses: Map<string, string>;
  fileGitState: string;
};

/* Shows `path` (absolute, "" for none) in the editor. A project file gone from the disk gives way through `onGone`; one
   that can't be read closes and is forgotten, with the error over the search. The picker (Ctrl O) asks for
   another through `onOpen`. `restore`: the editor a moved project brought, used on its own file; `goTo`: a caret to
   move to, used on its own file. */
export function EditingPane({
  project,
  cwd,
  active,
  minimap,
  path,
  folder,
  restore,
  goTo,
  diff,
  review,
  onOpen,
  onGone,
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
  const [previewing, setPreviewing] = useState(false);
  // Counts the file's edits, so a previewed diagram is drawn again after one from outside the editor (the disk's).
  const [, setDiagramEdits] = useState(0);
  const [diagramHighlight, setDiagramHighlight] = useState<{ path: string; highlight: DiagramHighlight }>();
  const shows = (filePath: string) => !!file && withForwardSlashes(file.path) === withForwardSlashes(filePath);
  // A highlight on a file not shown yet, for its editor once it opens.
  const pendingHighlight = useRef<{ path: string; highlight: Highlight }>(undefined);
  const showHighlight = (filePath: string, highlight: Highlight) => {
    if (view && shows(filePath)) {
      return highlightLines(view, highlight);
    }
    pendingHighlight.current = { path: filePath, highlight };
    onOpen(filePath);
  };
  const showDiagramHighlight = (filePath: string, highlight: DiagramHighlight) => {
    setPreviewing(true);
    setDiagramHighlight({ path: filePath, highlight });
    if (!shows(filePath)) {
      onOpen(filePath);
    }
  };
  // `shows` counts the moves to a stop, each showing it again (resuming too: a focus that paused cleared it).
  const [tour, setTour] = useState<Tour>();
  const startTour = (started: StartTourArguments) => setTour({ ...started, at: 0, paused: false, shows: 0 });
  const moveTour = (at: number, paused: boolean) =>
    setTour((running) => running && { ...running, at, paused, shows: running.shows + 1 });
  const pauseTour = () => setTour((running) => running && { ...running, paused: true });
  const endTour = () => {
    setTour(undefined);
    setDiagramHighlight(undefined);
    if (latest.current.view) {
      endHighlight(latest.current.view);
    }
  };
  useEffect(() => {
    if (!tour) {
      return;
    }
    const { path: stopPath, start_line = 1, end_line, elements, tooltip } = tour.stops[tour.at]!;
    // A stop stays until the tour moves on (a day: an Infinity timeout would fire at once).
    const seconds = 86400;
    if (elements) {
      showDiagramHighlight(stopPath, { elements, tooltip, seconds });
    } else {
      showHighlight(stopPath, { startLine: start_line, endLine: end_line, tooltip, seconds });
    }
  }, [tour?.stops, tour?.shows]);
  useEffect(() => {
    if (!tour || tour.paused) {
      return;
    }
    const last = tour.at + 1 === tour.stops.length;
    const timer = setTimeout(() => (last ? endTour() : moveTour(tour.at + 1, false)), tour.seconds * 1000);
    return () => clearTimeout(timer);
  }, [tour]);
  // Esc ends the tour; looking closer at a stop pauses it (a click or a key there clears its highlight).
  useEffect(() => {
    if (!active || !tour) {
      return;
    }
    const onUser = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        endTour();
      } else if ((event.target as Element).closest(".cm-editor, .diagram")) {
        pauseTour();
      }
    };
    const types = ["keydown", "pointerdown"];
    for (const type of types) {
      addEventListener(type, onUser, true);
    }
    return () => {
      for (const type of types) {
        removeEventListener(type, onUser, true);
      }
    };
  }, [active, !tour]);
  // The preview would cover it.
  useEffect(() => {
    if (diff) {
      setPreviewing(false);
    }
  }, [diff]);
  // A call can come before an effect would re-register its listener with the new file.
  const tools = { showHighlight, showDiagramHighlight, startTour, endTour, setPreviewing };
  const latest = useRef<Latest>({ active, cwd, file, view, onOpen, ...tools });
  latest.current = { active, cwd, file, view, onOpen, ...tools };
  useAgentTools(project, latest);
  // Once the caret rests: a drag moves it many times. `caret` is a new one on each move and selection.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!file || !view) {
        return share_open_file(project, null);
      }
      const { from, to } = view.state.selection.main;
      const [start, end] = [positionOf(view.state, from), positionOf(view.state, to)];
      share_open_file(project, { path: file.path, selected_text: view.state.sliceDoc(from, to), start, end });
    }, 100);
    return () => clearTimeout(timer);
  }, [project, file?.path, view, caret]);
  const languageServers = useLanguageServers(project, cwd, onOpen);
  useLanguageServerKeys(active, latest);
  const server = file && languageServers.serverFor(file.path);
  // A failed or exited server gets another try when the next file opens: its environment may have been fixed.
  useEffect(() => {
    if (server?.state.kind === "failed" || server?.state.kind === "exited") {
      server.restart();
    }
  }, [file?.path]);
  // Used once: the first editor on its file takes it (children's effects run first), later ones read the file.
  const restoring = useRef(restore);
  useEffect(() => {
    if (file) {
      restoring.current = undefined;
    }
  }, [file]);
  // Another file's diagram highlight is over: coming back to its file doesn't show it again. By the asked path, not
  // the read file: the read of the file before may land after the highlight came.
  useEffect(() => {
    setDiagramHighlight((shown) =>
      shown && path && withForwardSlashes(path) === withForwardSlashes(shown.path) ? shown : undefined,
    );
  }, [path]);
  useEffect(() => {
    if (!path) {
      return setFile(undefined);
    }
    // A slower read of the file before (its language loading) doesn't replace this one.
    let current = true;
    // With its language, so the file opens coloured.
    Promise.all([read_file(cwd, path), loadLanguage(path)?.catch(() => undefined)]).then(
      ([text]) => {
        if (!current) {
          return;
        }
        setFile({ path, text });
        setError("");
      },
      async (failure) => {
        const inProject = withForwardSlashes(path).startsWith(`${withForwardSlashes(cwd)}/`);
        const gone = inProject && (await missing_files(cwd, [path])).length > 0;
        if (!current) {
          return;
        }
        if (gone) {
          setError("");
          return onGone(path);
        }
        setFile(undefined);
        setError(String(failure));
        onOpen("");
      },
    );
    return () => {
      current = false;
    };
  }, [cwd, path]);
  const pickFile = () =>
    pick_file(cwd).then(
      (picked) => picked && onOpen(picked),
      (failure) => setError(String(failure)),
    );
  const save = (text: string, expected: string | null) =>
    write_file(cwd, file!.path, text, expected).then(
      () => setError(""),
      (failure) => {
        setError(String(failure));
        return Promise.reject(failure);
      },
    );
  useBinding(active, { keys: "Ctrl+KeyO", where: "editing", name: "Open a file", action: pickFile });
  return (
    <div class="layer">
      <Search
        cwd={cwd}
        active={active}
        path={path}
        openFolder={folder}
        goTo={goTo}
        view={view}
        error={file ? "" : error}
        statuses={statuses}
        onOpen={onOpen}
        onNewShell={onNewShell}
        onModulesChanged={languageServers.markModulesChanged}
      >
        {file && (
          <>
            <Header cwd={cwd} path={file.path} error={error} />
            <div class="editor-frame">
              <Editor
                key={file.path}
                cwd={cwd}
                doc={file.text}
                path={file.path}
                minimap={minimap}
                restore={restoring.current?.path === file.path ? restoring.current : undefined}
                onSave={save}
                goTo={goTo?.path === file.path ? goTo : undefined}
                diffAgainst={diff && shows(`${cwd}/${diff.change.path}`) ? diff : undefined}
                onCaret={(moved) => {
                  setCaret(moved);
                  onCaret(moved);
                }}
                onEdit={(editedPath, update) => {
                  onEdit(editedPath, update);
                  setDiagramEdits((edits) => edits + 1);
                }}
                onGone={() => {
                  setError("");
                  onGone(file.path);
                }}
                onDiskTextLoaded={() => setError("")}
                onView={(shown) => {
                  setView(shown);
                  if (!shown) {
                    return;
                  }
                  languageServers.viewShown(file.path, shown);
                  const pending = pendingHighlight.current;
                  if (pending && withForwardSlashes(pending.path) === withForwardSlashes(file.path)) {
                    pendingHighlight.current = undefined;
                    highlightLines(shown, pending.highlight);
                  }
                }}
                extensions={[
                  languageServers.extensionFor(file.path) ?? [],
                  menuItems.of((shown) => [
                    { label: "Comment…", action: () => review.comment(selectedLines(shown, file.path)) },
                  ]),
                ]}
              />
              {previewing && isDiagram(file.path) && view && (
                <Diagram
                  text={view.state.sliceDoc()}
                  highlight={diagramHighlight && shows(diagramHighlight.path) ? diagramHighlight.highlight : undefined}
                />
              )}
              {isDiagram(file.path) && (
                <button
                  type="button"
                  class="preview-toggle"
                  aria-label="Preview"
                  title="Preview"
                  aria-pressed={previewing}
                  onClick={() => setPreviewing(!previewing)}
                >
                  👁
                </button>
              )}
              {tour && (
                <div class="tour" role="toolbar" aria-label="Tour">
                  <button
                    type="button"
                    aria-label="Previous stop"
                    title="Previous stop"
                    disabled={!tour.at}
                    onClick={() => moveTour(tour.at - 1, tour.paused)}
                  >
                    ⏮
                  </button>
                  <button
                    type="button"
                    aria-label={tour.paused ? "Play" : "Pause"}
                    title={tour.paused ? "Play" : "Pause"}
                    onClick={() => (tour.paused ? moveTour(tour.at, false) : pauseTour())}
                  >
                    {tour.paused ? "⏵" : "⏸"}
                  </button>
                  <button
                    type="button"
                    aria-label="Next stop"
                    title="Next stop"
                    disabled={tour.at + 1 === tour.stops.length}
                    onClick={() => moveTour(tour.at + 1, tour.paused)}
                  >
                    ⏭
                  </button>
                  <button type="button" aria-label="End the tour" title="End the tour (Esc)" onClick={endTour}>
                    ⏹
                  </button>
                  <span>
                    {tour.at + 1} / {tour.stops.length}
                  </span>
                </div>
              )}
            </div>
            {review.list}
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
