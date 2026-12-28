/* Top bar (design §Top bar): the product, one tab per project in this window, "+" to open another, and the window's
   own buttons (the window is frameless). The brand and the empty strip drag the window; double-click maximizes. */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type Project, project_window_at_cursor, project_windows } from "../ipc/projects";
import type { ProgramStatus } from "../ipc/runner";
import { isMac, platformKeys } from "../keymap";
import { type MenuItems, pathItems, showMenu } from "../menu";
import { Panel, renderBadge, renderIcon, renderLogo, techOf } from "../panel/panel";
import { TechIcon, techOfFile } from "../shell-icon";
import { StatusDot } from "../utility/program-status";
import { inBrowserTab } from "../web-tauri";

/** Each project's most urgent program status (cwd → status). */
export type Statuses = Record<string, ProgramStatus | null>;

/** `project`: undefined while detecting (or failed: `detectError`), null for no manifest it knows. */
export type Tab = { cwd: string; project?: Project | null; detectError?: string };

export const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;
/** One spelling for a Windows path, so a chip's file and the editor's compare equal. */
export const withForwardSlashes = (path: string) => path.replaceAll("\\", "/");

export type MoveProject = (cwd: string, targetWindow?: string) => void;

/** A project dragged out like a browser tab: dropped on another project window it moves there, on anything but a
    project window to a new one, back on its own window it stays. The page keeps the pointer events while the button is
    held, outside the window too. A browser tab can't see the windows under the pointer: no dragging there. */
export function dragProject(down: PointerEvent, cwd: string, onMove: MoveProject) {
  if (down.button !== 0 || inBrowserTab) {
    return;
  }
  const dragged = down.currentTarget as HTMLElement;
  const follow = (move: PointerEvent) =>
    Math.hypot(move.screenX - down.screenX, move.screenY - down.screenY) > 8 && dragged.classList.add("dragged");
  addEventListener("pointermove", follow);
  addEventListener(
    "pointerup",
    () => {
      removeEventListener("pointermove", follow);
      if (!dragged.classList.contains("dragged")) {
        return;
      }
      dragged.classList.remove("dragged");
      project_window_at_cursor().then((label) => label !== getCurrentWindow().label && onMove(cwd, label ?? undefined));
    },
    { once: true },
  );
}

const closeKeys = isMac ? "⌘W" : "Ctrl F4";

/* A project's menu, on its tab and its sidebar row: to a new window or another one (named by its projects). */
export async function projectItems(cwd: string, onMove: MoveProject, onClose?: () => void): Promise<MenuItems> {
  const windows = await project_windows().catch(() => ({}) as Record<string, string[]>);
  const others = Object.entries(windows).filter(([label]) => label !== getCurrentWindow().label);
  return [
    { label: "Move to new window", action: () => onMove(cwd) },
    ...others.map(([label, cwds]) => ({
      label: `Move to window with ${cwds.map(folderName).join(", ")}`,
      action: () => onMove(cwd, label),
    })),
    "-",
    ...pathItems(cwd),
    "-",
    onClose && { label: "Close", keys: closeKeys, action: onClose },
  ];
}

function describeDetection(project: Tab["project"], detectError?: string) {
  if (project) {
    return `Detected from ${project.manifests.join(" + ")}`;
  }
  return project === null ? "No manifest this IDE knows" : (detectError ?? "Detecting…");
}

/* × or a middle click closes the tab (mousedown stopped, or WebView2 starts autoscroll); right-click opens its menu.
   The current tab carries a chip per manifest (design §Config chips) that opens it in the utility pane. */
function ProjectTab({
  cwd,
  project,
  detectError,
  status,
  current,
  showing,
  onClick,
  onClose,
  onMove,
  onQuickLook,
  onOpenInEditor,
}: Tab & {
  status?: ProgramStatus | null;
  current: boolean;
  showing: string[];
  onClick: () => void;
  onClose: () => void;
  onMove: MoveProject;
  onQuickLook: (path: string) => void;
  onOpenInEditor: (path: string) => void;
}) {
  const tech = techOf(project);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the button inside is the control; the div only catches mouse gestures
    <div
      class="project-tab"
      aria-current={current ? "page" : undefined}
      style={{ "--accent": `var(--badge-${tech})` }}
      onMouseDown={(event) => event.button === 1 && event.preventDefault()}
      onPointerDown={(event) => dragProject(event, cwd, onMove)}
      onAuxClick={(event) => event.button === 1 && onClose()}
      onContextMenu={(event) => showMenu(event, `${folderName(cwd)} actions`, projectItems(cwd, onMove, onClose))}
    >
      <button onClick={onClick} title={describeDetection(project, detectError)}>
        <span class="badge">{renderBadge(tech)}</span>
        <span class="name">{folderName(cwd)}</span>
        {project && <span class="kind">{project.kind}</span>}
        <StatusDot status={status} />
      </button>
      {current &&
        project &&
        [...project.manifests, ...project.configs].map((file) => {
          const path = withForwardSlashes(`${cwd}/${file}`);
          return (
            <button
              key={path}
              class="config-chip"
              aria-label={`Quick look at ${file}`}
              title={`${file} (double-click to edit)`}
              aria-pressed={showing.includes(path)}
              onClick={() => onQuickLook(path)}
              onDblClick={() => onOpenInEditor(path)}
              onContextMenu={(event) =>
                showMenu(event, `${file} actions`, [
                  { label: "Quick look", action: () => onQuickLook(path) },
                  { label: "Open in the editor", action: () => onOpenInEditor(path) },
                  "-",
                  ...pathItems(path),
                ])
              }
            >
              <TechIcon name={techOfFile(file.split("/").at(-1)!)!} />
            </button>
          );
        })}
      <button class="close" aria-label={`Close ${folderName(cwd)}`} title={`Close (${closeKeys})`} onClick={onClose}>
        {renderIcon("M4 4l8 8M12 4l-8 8", 10)}
      </button>
    </div>
  );
}

export type SplitView = "stacked" | "tabs";
const viewButtons: [view: SplitView, label: string, path: string][] = [
  ["stacked", "Stacked", "M2.5 3.5h11v9h-11zM2.5 8h11"],
  ["tabs", `Tabs (${platformKeys("Alt F12")} switches)`, "M2.5 5.5h11v7h-11zM2.5 5.5v-2h4v2"],
];

const windowButtons = (maximized: boolean): [label: string, path: string, action: () => Promise<void>][] => [
  ["Minimize", "M3 8h10", () => getCurrentWindow().minimize()],
  maximized
    ? ["Restore", "M3.5 5.5h7v7h-7zM5.5 5.5v-2h7v7h-2", () => getCurrentWindow().toggleMaximize()]
    : ["Maximize", "M3.5 3.5h9v9h-9z", () => getCurrentWindow().toggleMaximize()],
  ["Close", "M3.5 3.5l9 9M12.5 3.5l-9 9", () => getCurrentWindow().close()],
];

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
  onMove: MoveProject;
  onQuickLook: (path: string) => void;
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

/* "+" shows the tray panel's list under it: a recent project or "Open…" becomes a tab here. */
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
  const nav = useCrowded();
  const maximized = useMaximized();
  const closeMenuThen = (action: () => unknown) => (event: MouseEvent) => {
    (event.currentTarget as HTMLElement).closest<HTMLElement>("[popover]")!.hidePopover();
    action();
  };
  return (
    <header class={isMac ? "topbar mac" : "topbar"}>
      <div class="brand" data-tauri-drag-region>
        {renderLogo(16)}IDE
      </div>
      <nav aria-label="Projects" ref={nav}>
        <button
          class="project-tab all-projects"
          aria-label="All projects"
          title="All projects"
          popovertarget="all-projects"
        >
          {renderIcon("M2.5 4h11M2.5 8h11M2.5 12h11", 14)}
        </button>
        {tabs.map((tab) => (
          <ProjectTab
            key={tab.cwd}
            {...tab}
            status={statuses[tab.cwd]}
            current={tab.cwd === current}
            onClick={() => onSelect(tab.cwd)}
            onClose={() => onClose(tab.cwd)}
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
          {renderIcon("M8 3v10M3 8h10", 14)}
        </button>
      </nav>
      <div id="all-projects" class="menu all-projects-menu" popover="auto" role="menu" aria-label="All projects">
        {tabs.map((tab) => (
          <button
            key={tab.cwd}
            class="menu-item"
            role="menuitem"
            aria-current={tab.cwd === current ? "page" : undefined}
            onClick={closeMenuThen(() => onSelect(tab.cwd))}
          >
            <span class="badge">{renderBadge(techOf(tab.project))}</span>
            {folderName(tab.cwd)}
            <StatusDot status={statuses[tab.cwd]} />
          </button>
        ))}
      </div>
      <div id="project-picker" class="project-picker" popover="auto" ref={picker}>
        <Panel onOpened={() => picker.current!.hidePopover()} />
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
              {renderIcon(path, 14)}
            </button>
          ))}
        </div>
      )}
      {!isMac && !inBrowserTab && (
        <div class="window-buttons">
          {windowButtons(maximized).map(([label, path, action]) => (
            <button key={label} aria-label={label} title={label} onClick={action}>
              {renderIcon(path, 10)}
            </button>
          ))}
        </div>
      )}
    </header>
  );
}
