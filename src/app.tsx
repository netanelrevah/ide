/* App shell. One bundle serves both windows: the panel ("main") and project windows.
   A project window: top bar (one tab per project) over the current project's editing pane and utility pane. */
import type { ViewUpdate } from "@codemirror/view";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { type CaretHistory, CaretHistoryBox, mapCarets, reachableCaret, recordCaret } from "./context/caret-history";
import { useContextPages } from "./context/context";
import { outputIcon } from "./context/git-section";
import type { Diff } from "./editor/diff-view";
import { EditingPane } from "./editor/editing-pane";
import { type Caret, type EditorSnapshot, Header, liveEditors, saveAllEditors } from "./editor/editor";
import { missing_files } from "./ipc/files";
import { open_checkout } from "./ipc/git";
import {
  close_project,
  detect_project,
  type FileToOpen,
  move_project,
  take_file_to_open,
  window_projects,
} from "./ipc/projects";
import type { ProgramStatus } from "./ipc/runner";
import { onGitChanged } from "./ipc/watcher";
import { KeymapHelp, useBinding } from "./keymap";
import { Panel } from "./panel/panel";
import { useRemembered } from "./remembered";
import { focusedShellKey, type Shells, Utility, type UtilityTabKey } from "./utility/utility";
import { inBrowserTab, projectPage } from "./web-tauri";
import { ProjectList, useWorktrees } from "./window/spaces";
import { folderName, type SplitView, type Tab, TopBar, withForwardSlashes } from "./window/topbar";

/* Through localStorage, the one store both windows share; the shells go through herdr-core. */
type Handoff = { editor?: EditorSnapshot };
const handoffKey = (cwd: string) => `moved:${cwd}`;
const lastFileKey = (root: string) => `last-file:${root}`;
const checkoutKey = (cwd: string) => `checkout:${cwd}`;
const checkoutOf = (cwd: string) => localStorage.getItem(checkoutKey(cwd)) ?? cwd;

/* Each project's editor checkout (its folder, or one of its worktrees): Rust lets the window in once git lists it; one
   it doesn't (removed since) falls back to the project's folder. */
function useCheckouts(cwds: string[]) {
  const [checkouts, setCheckouts] = useState<Record<string, string>>({});
  const choose = (cwd: string, checkout: string) =>
    (checkout === cwd ? Promise.resolve() : open_checkout(cwd, checkout))
      .then(
        () => checkout,
        () => cwd,
      )
      .then((chosen) => {
        localStorage.setItem(checkoutKey(cwd), chosen);
        setCheckouts((all) => ({ ...all, [cwd]: chosen }));
      });
  useEffect(() => {
    for (const cwd of cwds) {
      if (!(cwd in checkouts)) {
        choose(cwd, checkoutOf(cwd));
      }
    }
  }, [cwds]);
  return { checkouts, choose };
}

/* The editor a move brought, for the checkout it came from: gone once the editor leaves it. */
function useHandoff(cwd: string, root: string) {
  const [handoff] = useState<Handoff | undefined>(() => {
    const stored = localStorage.getItem(handoffKey(cwd));
    localStorage.removeItem(handoffKey(cwd));
    return stored ? JSON.parse(stored) : undefined;
  });
  const handedTo = useRef(root);
  if (root !== handedTo.current) {
    handedTo.current = "";
  }
  return handedTo.current ? handoff : undefined;
}

function useOpenFile(root: string) {
  const [opened, setOpened] = useState<{ root: string; path: string }>();
  const path = opened?.root === root ? opened.path : (localStorage.getItem(lastFileKey(root)) ?? "");
  const [goTo, setGoTo] = useState<{ path: string; line: number; column: number }>();
  // A new object each time, so going to the same place again lands again.
  const open = (newPath: string, at?: { line: number; column: number }) => {
    localStorage.setItem(lastFileKey(root), newPath);
    setOpened({ root, path: newPath });
    setGoTo(at && { path: newPath, line: at.line, column: at.column });
  };
  return { path, goTo, open };
}
type OpenFile = ReturnType<typeof useOpenFile>;

/* `from`: the entry the box opened at, where Esc goes back to. */
type CaretBox = { from: number };

/* Alt+← / Alt+→ step. Double Alt opens the box while the second Alt is held: releasing it, an entry, Esc or a click
   outside closes it. */
function useCaretHistory(root: string, file: OpenFile, active: boolean) {
  const [history, setHistory] = useRemembered<CaretHistory>(`caret-history:${root}`, { entries: [], index: -1 });
  const [missing, setMissing] = useState<string[]>([]);
  const [box, setBox] = useState<CaretBox>();
  const paths = [...new Set(history.entries.map((caret) => caret.path))];
  useEffect(() => {
    const check = () => void missing_files(root, paths).then(setMissing);
    check();
    return onGitChanged(root, check);
  }, [root, paths.join("\n")]);
  // A key can come before an effect would re-register its listener with the new history.
  const latest = useRef({ history, missing, box });
  latest.current = { history, missing, box };
  const changeBox = (next?: CaretBox) => {
    latest.current.box = next;
    setBox(next);
  };
  const go = (index: number) => {
    const caret = latest.current.history.entries[index];
    if (!caret || latest.current.missing.includes(caret.path)) {
      return;
    }
    setHistory((current) => ({ ...current, index }));
    file.open(caret.path, caret);
  };
  const step = (direction: number) => {
    const index = reachableCaret(latest.current.history, latest.current.missing, direction);
    if (index !== undefined) {
      go(index);
    }
  };
  useBinding(active, {
    keys: "Alt Alt",
    where: "anywhere",
    name: "Caret history (hold the second Alt)",
    action: () => changeBox({ from: latest.current.history.index }),
  });
  useBinding(active, {
    keys: "Alt+ArrowLeft",
    where: "editing",
    name: "Back in caret history",
    action: () => step(-1),
  });
  useBinding(active, {
    keys: "Alt+ArrowRight",
    where: "editing",
    name: "Forward in caret history",
    action: () => step(1),
  });
  useEffect(() => {
    if (!active) {
      return;
    }
    const close = () => changeBox();
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Alt") {
        close();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const current = latest.current.box;
      if (event.key !== "Escape" || !current) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      go(current.from);
      close();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as Element).closest(".caret-box")) {
        close();
      }
    };
    addEventListener("keyup", onKeyUp, true);
    addEventListener("keydown", onKeyDown, true);
    addEventListener("pointerdown", onPointerDown, true);
    addEventListener("blur", close);
    return () => {
      removeEventListener("keyup", onKeyUp, true);
      removeEventListener("keydown", onKeyDown, true);
      removeEventListener("pointerdown", onPointerDown, true);
      removeEventListener("blur", close);
    };
  }, [active]);
  const goFromBox = (index: number) => {
    go(index);
    changeBox();
  };
  const record = (caret: Caret) => setHistory((current) => recordCaret(current, caret));
  const edited = (path: string, update: ViewUpdate) => setHistory((current) => mapCarets(current, path, update));
  return { history, missing, boxShown: box !== undefined, goFromBox, record, edited };
}

/** A config chip's file: a click toggles its quick look, a double-click opens it in the editor, as `ide desktop
    open-file` does, at its place. */
type FileRequest = { path: string; inEditor?: boolean; place?: { line: number; column: number } };

/* A config chip toggles its file: one on screen closes, another opens in the quick look tab; a file the editor opens
   leaves quick look. */
function useUtilityPane(cwd: string, file: OpenFile, fileRequest?: FileRequest) {
  // A shell's id doesn't outlive its window, so a remembered shell view becomes the first shell.
  const [view, setView] = useRemembered<UtilityTabKey>(`utility-view:${cwd}`, 0, (remembered) =>
    typeof remembered === "number" ? 0 : remembered,
  );
  const [git, setGit] = useRemembered(`utility-git:${cwd}`, false, Boolean);
  const [look, setLook] = useRemembered<string | null>(`utility-look:${cwd}`, null);
  const editorFile = withForwardSlashes(file.path);
  useEffect(() => {
    if (!fileRequest) {
      return;
    }
    if (fileRequest.inEditor) {
      file.open(fileRequest.path, fileRequest.place);
    } else if (fileRequest.path === editorFile) {
      file.open("");
    } else if (view === "look" && look === fileRequest.path) {
      setLook(null);
    } else {
      setLook(fileRequest.path);
      setView("look");
    }
  }, [fileRequest]);
  useEffect(() => {
    if (look === editorFile) {
      setLook(null);
    }
  }, [editorFile]);
  const showGitOutputs = () => {
    setGit(true);
    setView("git-outputs");
  };
  const [diff, setDiff] = useState<Diff | null>(null);
  const showDiff = (nextDiff: Diff) => {
    setDiff(nextDiff);
    setView("diff");
  };
  const lookOnTop = view === "look" ? look : null;
  return { view, setView, git, setGit, look, setLook, lookOnTop, showGitOutputs, diff, setDiff, showDiff };
}

type ProjectProps = {
  cwd: string;
  /** The editor's checkout: the editor, Files and Git work in it; the shells and the utility pane stay the project's. */
  root: string;
  current: boolean;
  /** The window has room for the editor's minimap (project.css). */
  minimap: boolean;
  fileRequest?: FileRequest;
  onShowing: (paths: string[]) => void;
  /** The sidebar's project list, its shells under their checkouts, when the window is wide enough for the sidebar. */
  projects?: false | ((shells: Shells) => ComponentChildren);
  onStatus: (status: ProgramStatus | null) => void;
};

/* A hidden project stays mounted (inert, invisible), so its shells and editor live on. */
function Project({ cwd, root, current, minimap, fileRequest, onShowing, projects, onStatus }: ProjectProps) {
  const handoff = useHandoff(cwd, root);
  const file = useOpenFile(root);
  const carets = useCaretHistory(root, file, current);
  const utility = useUtilityPane(cwd, file, fileRequest);
  const [newShell, setNewShell] = useState<{ checkout: string; startIn: string }>();
  const context = useContextPages({
    cwd: root,
    path: file.path,
    onOpen: file.open,
    onDiff: utility.showDiff,
    onShowOutputs: utility.showGitOutputs,
    actions: (
      <button
        aria-pressed={utility.view === "git-outputs"}
        onClick={utility.showGitOutputs}
        aria-label="Git outputs"
        title="Git outputs"
      >
        {outputIcon}
      </button>
    ),
  });
  // The top bar lights the chips of the files on screen.
  useEffect(() => {
    if (current) {
      onShowing([withForwardSlashes(file.path), utility.lookOnTop].filter((path) => path !== null));
    }
  }, [current, file.path, utility.lookOnTop]);
  // Back to the project by its top bar tab, the keys go where they typed when it was left: its editor, a shell (the
  // sidebar's rows send them on, spaces.tsx). Not a button: the tab that switched away is one. Which shell outlives the
  // window, for a restart.
  const focused = useRef<HTMLElement>(null);
  useEffect(() => {
    if (current) {
      focused.current?.focus();
    }
  }, [current]);
  const remember = (event: FocusEvent) => {
    if (event.target instanceof HTMLButtonElement) {
      return;
    }
    focused.current = event.target as HTMLElement;
    const shell = focused.current.closest<HTMLElement>("[data-shell]")?.dataset.shell;
    if (shell) {
      localStorage.setItem(focusedShellKey(cwd), shell);
    } else {
      localStorage.removeItem(focusedShellKey(cwd));
    }
  };
  return (
    <main class="panes" inert={!current} onFocusIn={remember}>
      <section class="editing" aria-label="Editing pane">
        <EditingPane
          key={root}
          project={cwd}
          cwd={root}
          active={current}
          minimap={minimap}
          path={file.path}
          restore={handoff?.editor}
          goTo={file.goTo}
          onOpen={file.open}
          onCaret={carets.record}
          onEdit={carets.edited}
          onNewShell={(startIn) => setNewShell({ checkout: root, startIn })}
          statuses={context.statuses}
          fileGitState={context.fileGitState}
        />
      </section>
      {/* The open file at a revision, beside the editor for a split diff; the editor shows and fills it (editor.tsx). */}
      <section class="original" aria-label="Original" hidden>
        <Header cwd={root} path={file.path}>
          <span class="original-revision" />
          <button class="original-close" aria-label="Close the original" title="Close (Esc)">
            ×
          </button>
        </Header>
        <div class="editor" />
      </section>
      {/* The editor's minimap, beside it when the window has room, empty with no file so the first doesn't move the
          editor; the editor puts it here (editor.tsx). */}
      <section class="minimap" aria-label="Minimap" hidden={!minimap} />
      <section class="utility" aria-label="Utility pane">
        <Utility
          cwd={cwd}
          context={context.pages}
          view={utility.view}
          setView={utility.setView}
          git={utility.git}
          setGit={utility.setGit}
          look={utility.look}
          setLook={utility.setLook}
          diff={utility.diff}
          setDiff={utility.setDiff}
          onOpen={file.open}
          projects={projects}
          onStatus={onStatus}
          newShell={newShell}
        />
      </section>
      {carets.boxShown && <CaretHistoryBox history={carets.history} missing={carets.missing} onGo={carets.goFromBox} />}
    </main>
  );
}

// When each project was last the current tab: a window reopening (a recents line or a reload) selects its latest.
const shownAtKey = (cwd: string) => `shown-at:${cwd}`;
const shownAt = (cwd: string) => Number(localStorage.getItem(shownAtKey(cwd)) ?? 0);

/* The window's projects come from Rust (so a reload keeps them); "show-project" adds a tab or switches to one.
   Closing a tab detaches its project's shells; closing the last one closes the window. */
function useProjectTabs() {
  const [cwds, setCwds] = useState<string[]>([]);
  const [current, setCurrent] = useState("");
  const closedLast = useRef(false);
  const closing = useRef<string[]>([]);
  const remove = (cwd: string) => {
    const rest = cwds.filter((other) => other !== cwd);
    if (cwd === current) {
      setCurrent(rest[cwds.indexOf(cwd)] ?? rest.at(-1) ?? "");
    }
    setCwds(rest);
    closedLast.current = rest.length === 0;
  };
  const close = (cwd: string) => {
    remove(cwd);
    closing.current.push(cwd);
  };
  // Rust hands the shells over to the target window before the tab goes.
  const move = (cwd: string, targetWindow?: string) => {
    const handoff: Handoff = { editor: liveEditors.get(localStorage.getItem(lastFileKey(checkoutOf(cwd))) ?? "")?.() };
    localStorage.setItem(handoffKey(cwd), JSON.stringify(handoff));
    move_project(cwd, targetWindow).then(
      () => remove(cwd),
      () => localStorage.removeItem(handoffKey(cwd)),
    );
  };
  // Alt+F4 and the window's close button: the editor's blur may not come before the webview goes. Tauri destroys the
  // window once this is done.
  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async () => void (await saveAllEditors()));
    return () => void unlisten.then((stopListening) => stopListening());
  }, []);
  useEffect(() => {
    const unlisten = getCurrentWindow().listen<string>("show-project", ({ payload: cwd }) => {
      setCwds((all) => (all.includes(cwd) ? all : [...all, cwd]));
      setCurrent(cwd);
    });
    window_projects().then((all) => {
      setCwds(all);
      setCurrent(all.reduce((latest, cwd) => (shownAt(cwd) > shownAt(latest) ? cwd : latest), all[0] ?? ""));
    });
    return () => unlisten.then((stopListening) => stopListening());
  }, []);
  // Ctrl+F4 like JetBrains, not Chrome's Ctrl+W: shells take Ctrl+W (delete a word). A Mac's ⌘W leaves the shell its ⌃W.
  useBinding(current !== "", {
    keys: "Ctrl+F4",
    mac: "Ctrl+KeyW",
    where: "anywhere",
    name: "Close the project",
    action: () => close(current),
  });
  useEffect(() => {
    if (inBrowserTab && cwds.length) {
      history.replaceState(null, "", projectPage(cwds));
    }
  }, [cwds]);
  // After the closed tabs' editors sent their last saves, which Rust refuses once their project is closed.
  useEffect(() => {
    const closed = closing.current.splice(0);
    const last = closedLast.current;
    if (!closed.length && !last) {
      return;
    }
    saveAllEditors().then(() => {
      for (const cwd of closed) {
        close_project(cwd);
      }
      if (last) {
        getCurrentWindow().close();
      }
    });
  }, [cwds]);
  useEffect(() => {
    if (!current) {
      return;
    }
    getCurrentWindow().setTitle(folderName(current));
    localStorage.setItem(shownAtKey(current), String(Date.now()));
  }, [current]);
  return { cwds, current, setCurrent, close, move };
}

/* Each tab's project kind, detected once; a failure stays as the tab's error. */
function useDetectedTabs(cwds: string[]): Tab[] {
  const [detections, setDetections] = useState<Record<string, Omit<Tab, "cwd">>>({});
  const detected = (cwd: string, detection: Omit<Tab, "cwd">) => setDetections((all) => ({ ...all, [cwd]: detection }));
  useEffect(() => {
    for (const cwd of cwds) {
      if (cwd in detections) {
        continue;
      }
      detect_project(cwd).then(
        (project) => detected(cwd, { project }),
        (error) => detected(cwd, { detectError: String(error) }),
      );
    }
  }, [cwds]);
  return cwds.map((cwd) => ({ cwd, ...detections[cwd] }));
}

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const update = () => setMatches(list.matches);
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, []);
  return matches;
}

/* The view (views.md): side by side on a full screen; stacked or tabs on a split one, the choice remembered. Tabs
   shows one card at a time, Alt+F12 switches. When stacked fits (project.css) the sidebar lists the projects too. */
function useViews() {
  const full = useMedia("(min-width: 1904px)");
  const wide = useMedia("(min-width: 990px), (max-device-width: 1920px) and (min-width: 918px)");
  const fits = useMedia(
    "(min-width: 1098px) and (max-width: 1903px), (max-device-width: 1920px) and (min-width: 1026px) and (max-width: 1903px), (min-width: 2012px)",
  );
  const [splitView, setSplitView] = useRemembered<SplitView>("split-view", "stacked");
  const minimap = fits && (full || splitView === "stacked");
  const [shown, setShown] = useState<"editing" | "utility">("editing");
  useBinding(true, {
    keys: "Alt+F12",
    where: "anywhere",
    name: "Editor ↔ terminal (tabs view)",
    action: () => setShown((pane) => (pane === "editing" ? "utility" : "editing")),
  });
  return { view: full ? "side" : splitView, full, wide, minimap, setSplitView, shown };
}

function useFilesToOpen(cwds: string[], onFile: (cwd: string, file: FileToOpen) => void) {
  const [event, setEvent] = useState<object>();
  useEffect(() => {
    const unlisten = getCurrentWindow().listen("file-to-open", setEvent);
    return () => void unlisten.then((stopListening) => stopListening());
  }, []);
  useEffect(() => {
    for (const cwd of cwds) {
      take_file_to_open(cwd).then((file) => file && onFile(cwd, file));
    }
  }, [cwds.join("\n"), event]);
}

function ProjectWindow() {
  const { cwds, current, setCurrent, close, move } = useProjectTabs();
  const tabs = useDetectedTabs(cwds);
  // Its project's only: another tab becoming current mustn't take it.
  const [fileRequest, setFileRequest] = useState<FileRequest & { cwd: string }>();
  const [showing, setShowing] = useState<string[]>([]);
  const { view, full, wide, minimap, setSplitView, shown } = useViews();
  const [statuses, setStatuses] = useState<Record<string, ProgramStatus | null>>({});
  const worktrees = useWorktrees(cwds);
  const { checkouts, choose } = useCheckouts(cwds);
  useFilesToOpen(
    cwds.filter((cwd) => cwd in checkouts),
    async (cwd, { pathInProject, place }) => {
      await choose(cwd, cwd);
      setFileRequest({ cwd, path: `${cwd}/${pathInProject}`, inEditor: true, place: place ?? undefined });
    },
  );
  return (
    <div class="project" data-view={view} data-shown={shown}>
      <KeymapHelp />
      <TopBar
        tabs={tabs}
        statuses={statuses}
        view={view}
        full={full}
        onView={setSplitView}
        current={current}
        onSelect={setCurrent}
        onClose={close}
        onMove={move}
        onQuickLook={(path) => setFileRequest({ cwd: current, path })}
        onOpenInEditor={(path) => setFileRequest({ cwd: current, path, inEditor: true })}
        showing={showing}
      />
      <div class="projects">
        {tabs
          .filter((tab) => tab.cwd in checkouts)
          .map((tab) => (
            <Project
              key={tab.cwd}
              {...tab}
              root={checkouts[tab.cwd]!}
              current={tab.cwd === current}
              minimap={minimap}
              fileRequest={fileRequest?.cwd === tab.cwd ? fileRequest : undefined}
              onShowing={setShowing}
              projects={
                wide &&
                ((shells: Shells) => (
                  <ProjectList
                    tabs={tabs}
                    statuses={statuses}
                    current={current}
                    worktrees={worktrees}
                    shells={shells}
                    checkouts={checkouts}
                    onCheckout={(cwd, checkout) => {
                      setCurrent(cwd);
                      choose(cwd, checkout);
                    }}
                    onMove={move}
                    onClose={close}
                  />
                ))
              }
              onStatus={(status) => setStatuses((all) => ({ ...all, [tab.cwd]: status }))}
            />
          ))}
      </div>
    </div>
  );
}

// A browser tab's panel is `panel-<n>`.
export function App() {
  const { label } = getCurrentWindow();
  return label === "main" || label.startsWith("panel-") ? <Panel tray /> : <ProjectWindow />;
}
