/* Top bar (design §Top bar): the product, one tab per project in this window, "+" to open another, and the window's
   own buttons (the window is frameless). The brand and the empty strip drag the window; double-click maximizes. */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { project_window_at_cursor, project_windows, type Project } from "../ipc/projects";
import type { ProgramStatus } from "../ipc/runner";
import { mac, platformKeys } from "../keymap";
import { badge, icon, logo, Panel, techOf } from "../panel/panel";
import { techOfFile, TechIcon } from "../shell-icon";
import { StatusDot } from "../utility/program-status";
import { tab } from "../web-tauri";

/** Each project's most urgent program status (cwd → status). */
export type Statuses = Record<string, ProgramStatus | null>;

/** `project`: undefined while detecting (or failed: `detectError`), null for no manifest it knows. */
export type Tab = { cwd: string; project?: Project | null; detectError?: string };

export const name = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;
/** One spelling for a Windows path, so a chip's file and the editor's compare equal. */
export const slashed = (path: string) => path.replaceAll("\\", "/");

export type MoveProject = (cwd: string, to?: string) => void;

/** A project dragged out like a browser tab: dropped on another project window it moves there, on anything but a
    project window to a new one, back on its own window it stays. The page keeps the pointer events while the button is
    held, outside the window too. A browser tab can't see the windows under the pointer: no dragging there. */
export function dragProject(down: PointerEvent, cwd: string, onMove: MoveProject) {
  if (down.button !== 0 || tab) return;
  const dragged = down.currentTarget as HTMLElement;
  const follow = (move: PointerEvent) =>
    Math.hypot(move.screenX - down.screenX, move.screenY - down.screenY) > 8 && dragged.classList.add("dragged");
  addEventListener("pointermove", follow);
  addEventListener(
    "pointerup",
    () => {
      removeEventListener("pointermove", follow);
      if (!dragged.classList.contains("dragged")) return;
      dragged.classList.remove("dragged");
      project_window_at_cursor().then((label) => label !== getCurrentWindow().label && onMove(cwd, label ?? undefined));
    },
    { once: true },
  );
}

/* × or a middle click closes the tab (mousedown stopped, or WebView2 starts autoscroll); right-click opens its menu.
   The current tab carries a chip per manifest (design §Config chips) that opens it in the utility pane. */
function ProjectTab({
  cwd,
  project,
  detectError,
  status,
  current,
  menuOpen,
  showing,
  onClick,
  onClose,
  onMenu,
  onMove,
  onQuickLook,
  onOpenInEditor,
}: Tab & {
  status?: ProgramStatus | null;
  current: boolean;
  menuOpen: boolean;
  showing: string[];
  onClick: () => void;
  onClose: () => void;
  onMenu: () => void;
  onMove: MoveProject;
  onQuickLook: (path: string) => void;
  onOpenInEditor: (path: string) => void;
}) {
  const tech = techOf(project);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the button inside is the control; the div only catches mouse gestures
    <div
      class={menuOpen ? "project-tab menu-open" : "project-tab"}
      aria-current={current ? "page" : undefined}
      style={{ "--accent": `var(--badge-${tech})` }}
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onPointerDown={(e) => dragProject(e, cwd, onMove)}
      onAuxClick={(e) => e.button === 1 && onClose()}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu();
      }}
    >
      <button
        onClick={onClick}
        title={
          project
            ? `Detected from ${project.manifests.join(" + ")}`
            : project === null
              ? "No manifest this IDE knows"
              : (detectError ?? "Detecting…")
        }
      >
        <span class="badge">{badge(tech)}</span>
        <span class="name">{name(cwd)}</span>
        {project && <span class="kind">{project.kind}</span>}
        <StatusDot status={status} />
      </button>
      {current &&
        project &&
        [...project.manifests, ...project.configs].map((file) => {
          const path = slashed(`${cwd}/${file}`);
          return (
            <button
              key={path}
              class="config-chip"
              aria-label={`Quick look at ${file}`}
              title={`${file} (double-click to edit)`}
              aria-pressed={showing.includes(path)}
              onClick={() => onQuickLook(path)}
              onDblClick={() => onOpenInEditor(path)}
            >
              <TechIcon name={techOfFile(file.split("/").at(-1)!)!} />
            </button>
          );
        })}
      <button class="close" aria-label={`Close ${name(cwd)}`} title={`Close (${closeKeys})`} onClick={onClose}>
        {icon("M4 4l8 8M12 4l-8 8", 10)}
      </button>
    </div>
  );
}

export type SplitView = "stacked" | "tabs";
const viewButtons: [view: SplitView, label: string, path: string][] = [
  ["stacked", "Stacked", "M2.5 3.5h11v9h-11zM2.5 8h11"],
  ["tabs", `Tabs (${platformKeys("Alt F12")} switches)`, "M2.5 5.5h11v7h-11zM2.5 5.5v-2h4v2"],
];
const closeKeys = mac ? "⌘W" : "Ctrl F4";

const windowButtons = (maximized: boolean): [label: string, path: string, action: () => Promise<void>][] => [
  ["Minimize", "M3 8h10", () => getCurrentWindow().minimize()],
  maximized
    ? ["Restore", "M3.5 5.5h7v7h-7zM5.5 5.5v-2h7v7h-2", () => getCurrentWindow().toggleMaximize()]
    : ["Maximize", "M3.5 3.5h9v9h-9z", () => getCurrentWindow().toggleMaximize()],
  ["Close", "M3.5 3.5l9 9M12.5 3.5l-9 9", () => getCurrentWindow().close()],
];

/** Whether this window is maximized, kept current on resize (maximize, restore, snap, double-click). */
function useMaximized() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const current = getCurrentWindow(),
      update = () => current.isMaximized().then(setMaximized);
    update();
    const unlisten = current.onResized(update);
    return () => void unlisten.then((stop) => stop());
  }, []);
  return maximized;
}

type TopBarProps = {
  tabs: Tab[];
  statuses: Statuses;
  view: string;
  /** A full screen: side by side only; else stacked or tabs. */
  full: boolean;
  onView: (view: SplitView) => void;
  current: string;
  onSelect: (cwd: string) => void;
  onClose: (cwd: string) => void;
  /** `to`: another window's label, or a new window. */
  onMove: MoveProject;
  /** A config file of the current project to show in its utility pane. */
  onQuickLook: (path: string) => void;
  /** A config file of the current project to open in its editor (a chip's double-click). */
  onOpenInEditor: (path: string) => void;
  /** The current project's files on screen (editor, quick look on top), slashed: their chips are highlighted. */
  showing: string[];
};

/* The projects' tabs, `crowded` when they don't all fit: only the current one shows, a hamburger before it lists them
   all. Checked with every tab shown, in one layout, so it's never painted half-way; on a render, and on a resize. */
function useCrowded() {
  const nav = useRef<HTMLElement>(null);
  const fit = () => {
    const tabs = nav.current!;
    tabs.classList.remove("crowded");
    tabs.classList.toggle("crowded", tabs.scrollWidth > tabs.clientWidth);
  };
  useLayoutEffect(fit);
  useEffect(() => {
    const observer = new ResizeObserver(fit);
    observer.observe(nav.current!.parentElement!);
    return () => observer.disconnect();
  }, []);
  return nav;
}

/* "+" shows the tray panel's list under it: a recent project or "Open…" becomes a tab here. A tab's menu moves it to
   a new window or to another one (named by its projects). */
export function TopBar({
  tabs,
  statuses,
  view,
  full,
  onView,
  current,
  onSelect,
  onClose,
  onMove,
  onQuickLook,
  onOpenInEditor,
  showing,
}: TopBarProps) {
  const picker = useRef<HTMLDivElement>(null);
  const tabMenu = useRef<HTMLDivElement>(null);
  const nav = useCrowded();
  const [menuFor, setMenuFor] = useState("");
  const maximized = useMaximized();
  const [otherWindows, setOtherWindows] = useState<[label: string, cwds: string[]][]>([]);
  const showMenu = (cwd: string) => {
    project_windows().then((w) =>
      setOtherWindows(Object.entries(w).filter(([label]) => label !== getCurrentWindow().label)),
    );
    setMenuFor(cwd);
    tabMenu.current!.showPopover();
  };
  const item = (action: () => unknown) => (event: MouseEvent) => {
    (event.currentTarget as HTMLElement).closest<HTMLElement>("[popover]")!.hidePopover();
    action();
  };
  return (
    <header class={mac ? "topbar mac" : "topbar"}>
      <div class="brand" data-tauri-drag-region>
        {logo(16)}IDE
      </div>
      <nav aria-label="Projects" ref={nav}>
        <button
          class="project-tab all-projects"
          aria-label="All projects"
          title="All projects"
          popovertarget="all-projects"
        >
          {icon("M2.5 4h11M2.5 8h11M2.5 12h11", 14)}
        </button>
        {tabs.map((t) => (
          <ProjectTab
            key={t.cwd}
            {...t}
            status={statuses[t.cwd]}
            current={t.cwd === current}
            menuOpen={t.cwd === menuFor}
            onClick={() => onSelect(t.cwd)}
            onClose={() => onClose(t.cwd)}
            onMenu={() => showMenu(t.cwd)}
            onMove={onMove}
            onQuickLook={onQuickLook}
            onOpenInEditor={onOpenInEditor}
            showing={showing}
          />
        ))}
        <button
          class="project-tab add-project"
          aria-label="Open project"
          title="Open project"
          popovertarget="project-picker"
        >
          {icon("M8 3v10M3 8h10", 14)}
        </button>
      </nav>
      <div id="all-projects" class="menu all-projects-menu" popover="auto" role="menu" aria-label="All projects">
        {tabs.map((t) => (
          <button
            key={t.cwd}
            class="menu-item"
            role="menuitem"
            aria-current={t.cwd === current ? "page" : undefined}
            onClick={item(() => onSelect(t.cwd))}
          >
            <span class="badge">{badge(techOf(t.project))}</span>
            {name(t.cwd)}
            <StatusDot status={statuses[t.cwd]} />
          </button>
        ))}
      </div>
      <div id="project-picker" class="project-picker" popover="auto" ref={picker}>
        <Panel onOpened={() => picker.current!.hidePopover()} />
      </div>
      <div
        class="menu tab-menu"
        popover="auto"
        ref={tabMenu}
        role="menu"
        aria-label={`${name(menuFor)} actions`}
        onToggle={(e) => e.newState === "closed" && setMenuFor("")}
      >
        <button class="menu-item" role="menuitem" onClick={item(() => onMove(menuFor))}>
          Move to new window
        </button>
        {otherWindows.map(([label, cwds]) => (
          <button key={label} class="menu-item" role="menuitem" onClick={item(() => onMove(menuFor, label))}>
            Move to window with {cwds.map(name).join(", ")}
          </button>
        ))}
        <hr />
        <button class="menu-item" role="menuitem" onClick={item(() => onClose(menuFor))}>
          Close<kbd>{closeKeys}</kbd>
        </button>
      </div>
      <div class="drag" data-tauri-drag-region />
      {!full && (
        <div class="view-buttons">
          {viewButtons.map(([button, label, path]) => (
            <button
              key={button}
              aria-label={label}
              title={label}
              aria-pressed={view === button}
              onClick={() => onView(button)}
            >
              {icon(path, 14)}
            </button>
          ))}
        </div>
      )}
      {!mac && !tab && (
        <div class="window-buttons">
          {windowButtons(maximized).map(([label, path, action]) => (
            <button key={label} aria-label={label} title={label} onClick={action}>
              {icon(path, 10)}
            </button>
          ))}
        </div>
      )}
    </header>
  );
}
