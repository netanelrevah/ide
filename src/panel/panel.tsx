/* Tray panel: a header (open count, version, "Restart to update" once one is downloaded, a menu: Settings (a page
   in the panel: settings.tsx), Check for updates, Quit) over two tabs. Projects: search, "Open now" and "Recent"
   groups, a ⋮ menu per row, "+" to open a folder. Terminals: every IDE shell, where it's shown, Show and Kill; herdr-core
   restarted or updated in place (the shells keep running). A project window's "+" shows the project list alone (`tray` off); `onOpened` hears a project opened from it. */
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "preact/hooks";
import { ask } from "../ask";
import {
  detect_project,
  forget_project,
  open_project,
  type Project,
  pick_project,
  project_windows,
  quit,
  recent_projects,
  reveal_path,
} from "../ipc/projects";
import { kill_terminal, restart_terminal_core, type Terminal, terminals, update_terminal_core } from "../ipc/runner";
import { check_for_updates, install_update, pending_update } from "../ipc/updater";
import { commandKey, platformKeys } from "../keymap";
import { copyItem, folderLabel, onDesktop, showMenu } from "../menu";
import { ShellIcon, shellName, type Tech, TechIcon } from "../shell-icon";
import { Settings } from "./settings";

/** A kind's main tech: its badge icon and --badge-* colour token; "none" for an unknown or undetected project. */
export const techOf = (project?: Project | null): Tech | "none" =>
  project
    ? (
        {
          "Tauri app": "tauri",
          "Rust crate": "rust",
          "Go service": "go",
          "Go workspace": "go",
          "Python CLI": "python",
        } as const
      )[project.kind]
    : "none";

export const renderBadge = (tech: Tech | "none") => (tech === "none" ? "?" : <TechIcon name={tech} />);

export const renderIcon = (strokes: string, size = 12) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    aria-hidden="true"
  >
    <path d={strokes} />
  </svg>
);

/* The front two rects are filled with --logo-fill, the surface under the logo (the top bar's by default). */
export const renderLogo = (size: number) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    aria-hidden="true"
  >
    {[2, 7, 12].map((x) => (
      <rect
        key={x}
        x={x}
        y="3"
        width="6"
        height="14"
        rx="1.5"
        style={x > 2 ? { fill: "var(--logo-fill, var(--bg-chrome))" } : undefined}
      />
    ))}
  </svg>
);

/** A recents line's projects: one, or those a window had together (tab-separated, as tray.rs writes them). */
const projectsOfLine = (line: string) => line.split("\t");
const projectNames = (line: string) =>
  projectsOfLine(line)
    .map((path) => path.split(/[\\/]/).filter(Boolean).pop() ?? path)
    .join(", ");
const dots = (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    {[3.5, 8, 12.5].map((y) => (
      <circle key={y} cx="8" cy={y} r="1.3" />
    ))}
  </svg>
);

const tabs = ["Projects", "Terminals"] as const;
type PanelTab = (typeof tabs)[number];

export const PanelTabs = ({ tab, onSelect }: { tab: PanelTab; onSelect: (tab: PanelTab) => void }) => (
  <div class="panel-tabs" role="tablist">
    {tabs.map((title) => (
      <button key={title} role="tab" aria-selected={tab === title} onClick={() => onSelect(title)}>
        {title}
      </button>
    ))}
  </div>
);

/** The Terminals tab. `windows`: window label → its projects, for "In …". `error`: herdr-core's (not installed, say). */
export function TerminalList({
  shells,
  windows,
  error,
  onShow,
  onKill,
}: {
  shells: Terminal[];
  windows: Record<string, string[]>;
  error: string;
  onShow: (cwd: string) => void;
  onKill: (terminal: Terminal) => void;
}) {
  return (
    <ul class="project-list">
      {shells.map((shell) => (
        <li
          key={shell.id}
          class="row"
          onContextMenu={(event) =>
            showMenu(event, `${shellName(shell.shell)} ${shell.id} actions`, [
              { label: "Show", action: () => onShow(shell.cwd) },
              copyItem("Copy path", shell.cwd),
              "-",
              { label: "Kill", danger: true, action: () => onKill(shell) },
            ])
          }
        >
          <button class="row-main" title={`Show ${projectNames(shell.cwd)}`} onClick={() => onShow(shell.cwd)}>
            <span class="badge">
              <ShellIcon name={shellName(shell.shell)} />
              {shell.window && <span class="live" role="img" aria-label="Shown in a window" />}
            </span>
            <span class="text">
              <span class="name">{projectNames(shell.cwd)}</span>
              <span class="meta">
                {shellName(shell.shell)} · {shell.id}
              </span>
              <span class="path">
                {shell.window ? `In ${projectNames(windows[shell.window]?.join("\t") ?? shell.window)}` : "Detached"}
              </span>
            </span>
          </button>
          <button
            class="more"
            aria-label={`Kill ${shellName(shell.shell)} ${shell.id}`}
            title="Kill"
            onClick={() => onKill(shell)}
          >
            {renderIcon("M4 4l8 8M12 4l-8 8", 14)}
          </button>
        </li>
      ))}
      {!shells.length && !error && <li class="empty">No terminals running.</li>}
      {error && <li class="empty problem">{error}</li>}
    </ul>
  );
}

export function Panel({ tray, onOpened }: { tray?: boolean; onOpened?: () => void }) {
  const [tab, setTab] = useState<PanelTab>("Projects");
  const [recent, setRecent] = useState<string[]>([]);
  const [windows, setWindows] = useState<Record<string, string[]>>({});
  const [kinds, setKinds] = useState<Record<string, Project | null>>({});
  const [shells, setShells] = useState<Terminal[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [hostError, setHostError] = useState("");
  const [coreAnswer, setCoreAnswer] = useState("");
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [checked, setChecked] = useState<string>();
  const checkForUpdates = () => {
    setChecked("Checking…");
    check_for_updates().then(
      (newVersion) => setChecked(newVersion ? `Version ${newVersion} is ready` : "Up to date"),
      (failure) => setChecked(String(failure)),
    );
  };
  const search = useRef<HTMLInputElement>(null);
  const open = Object.values(windows).flat();
  const showShells = (list: Terminal[], problem = "") => {
    setShells(list);
    setHostError(problem);
  };
  const load = () => {
    if (tray) {
      terminals().then(showShells, (failure) => showShells([], String(failure)));
    }
    return Promise.all([recent_projects(), project_windows()]).then(
      ([recentLines, openWindows]) => {
        setRecent(recentLines);
        setWindows(openWindows);
        for (const path of new Set([...Object.values(openWindows).flat(), ...recentLines.flatMap(projectsOfLine)])) {
          detect_project(path).then((project) => setKinds((all) => ({ ...all, [path]: project })));
        }
      },
      (failure) => setError(String(failure)),
    );
  };
  const killShell = async (killed: Terminal) => {
    const question = `${shellName(killed.shell)} in ${projectNames(killed.cwd)} is open in a window.`;
    if (killed.window && !(await ask("Kill the shell", question))) {
      return;
    }
    kill_terminal(killed.id).then(
      () => setShells((all) => all.filter((shell) => shell.id !== killed.id)),
      (failure) => setHostError(String(failure)),
    );
  };
  // herdr-core's answer under the buttons: `working` until it comes.
  const callCore = (call: Promise<string>, working: string) => {
    setCoreAnswer(working);
    setHostError("");
    call.then(setCoreAnswer, (failure) => {
      setCoreAnswer("");
      setHostError(String(failure));
    });
  };
  const run = (call: Promise<unknown>) =>
    call
      .then(() => "", String)
      .then(setError)
      .then(load);
  const openProject = (path: string, newWindow = false) => run(open_project(path, newWindow).then(onOpened));
  const openFolder = () => run(pick_project().then(onOpened));
  // Reload when shown: the panel is hidden, not closed, and `ide <path>` or another window may have opened a project.
  useEffect(() => {
    load();
    getVersion().then(setVersion);
    addEventListener("focus", load);
    return () => removeEventListener("focus", load);
  }, []);
  useEffect(() => {
    if (!tray) {
      return;
    }
    pending_update().then((pending) => setUpdate(pending ?? null));
    const unlisten = getCurrentWindow().listen<string | null>("update-ready", ({ payload }) => setUpdate(payload));
    return () => void unlisten.then((stop) => stop());
  }, []);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "/" && search.current && event.target !== search.current) {
      event.preventDefault();
      search.current!.focus();
    }
    if (commandKey(event) && event.key === "o") {
      event.preventDefault();
      openFolder();
    }
  };
  const searched = query.toLowerCase();
  const matches = (line: string) =>
    projectsOfLine(line).some((path) => `${path}\n${kinds[path]?.kind ?? ""}`.toLowerCase().includes(searched));
  const groups: [string, string[]][] = [
    ["Open now", open.filter(matches)],
    ["Recent", recent.filter((line) => !projectsOfLine(line).every((path) => open.includes(path)) && matches(line))],
  ];
  const describeKind = (projects: string[]) => {
    if (projects.length > 1) {
      return `${projects.length} projects`;
    }
    const project = kinds[projects[0]!];
    return project === null ? "No manifest this IDE knows" : project?.kind;
  };
  const renderProjectLine = (line: string) => {
    const projects = projectsOfLine(line);
    const tech = techOf(kinds[projects[0]!]);
    const isOpen = projects.every((project) => open.includes(project));
    const openMenu = (event: MouseEvent) =>
      showMenu(event, `${projectNames(line)} actions`, [
        { label: isOpen ? "Switch to window" : "Open", keys: "Enter", action: () => openProject(line) },
        { label: "Open in new window", keys: "Ctrl+Enter", action: () => openProject(line, true) },
        "-",
        projects.length === 1 && onDesktop() && { label: folderLabel(), action: () => run(reveal_path(line)) },
        copyItem(projects.length > 1 ? "Copy paths" : "Copy path", projects.join("\n")),
        "-",
        { label: "Remove from list", danger: true, action: () => run(forget_project(line)) },
      ]);
    return (
      <li key={line} class="row" onContextMenu={openMenu}>
        <button
          class="row-main"
          title={`${isOpen ? "Switch to" : "Open"} ${projectNames(line)}`}
          onClick={() => openProject(line)}
          onKeyDown={(event) => {
            if (!commandKey(event) || event.key !== "Enter") {
              return;
            }
            event.preventDefault();
            openProject(line, true);
          }}
        >
          <span class="badge">
            {renderBadge(tech)}
            {isOpen && <span class="live" role="img" aria-label="Open now" />}
          </span>
          <span class="text">
            <span class="name">{projectNames(line)}</span>
            <span class="meta">{describeKind(projects)}</span>
            <span class="path">{projects.join(", ")}</span>
          </span>
        </button>
        <button
          class="more"
          aria-label={`More actions for ${projectNames(line)}`}
          aria-haspopup="menu"
          onClick={openMenu}
        >
          {dots}
        </button>
      </li>
    );
  };
  return (
    <main class="panel" onKeyDown={onKey}>
      {tray && (
        <header class="panel-header">
          {renderLogo(20)}
          <div class="title">
            <b>IDE</b>
            <small>
              {open.length} projects open · version {version}
            </small>
          </div>
          {update && (
            <button
              class="update-ready"
              title={`Install version ${update} and reopen these windows`}
              onClick={install_update}
            >
              Restart to update
            </button>
          )}
          <button class="icon-button settings" aria-label="Settings" aria-haspopup="menu" popovertarget="settings-menu">
            {/* Lucide's "settings" gear: rounded teeth, drawn on a 24 grid. */}
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
          <div id="settings-menu" class="menu settings-menu" popover="auto" role="menu" aria-label="Settings">
            <button
              class="menu-item"
              role="menuitem"
              onClick={() => {
                document.getElementById("settings-menu")!.hidePopover();
                setSettingsOpen(true);
              }}
            >
              {renderIcon("M3 5h10M3 8h10M3 11h10", 14)}Settings…
            </button>
            <button
              class="menu-item"
              role="menuitem"
              disabled={checked === "Checking…"}
              title={checked}
              onClick={checkForUpdates}
            >
              {renderIcon("M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3", 14)}
              {checked ?? "Check for updates"}
            </button>
            <hr />
            <button class="menu-item danger" role="menuitem" onClick={quit}>
              {renderIcon("M6 2.5H3v11h3M10 5l3 3-3 3M13 8H6", 14)}Quit IDE
            </button>
          </div>
        </header>
      )}
      {tray && !settingsOpen && <PanelTabs tab={tab} onSelect={setTab} />}
      {settingsOpen && <Settings onBack={() => setSettingsOpen(false)} />}
      {!settingsOpen && tab === "Terminals" && (
        <>
          <TerminalList
            shells={shells}
            windows={windows}
            error={hostError}
            onShow={(cwd) => openProject(cwd)}
            onKill={killShell}
          />
          <footer class="panel-footer">
            <button
              class="menu-item"
              onClick={() =>
                callCore(
                  restart_terminal_core().then(() => ""),
                  "Restarting herdr-core…",
                )
              }
            >
              {renderIcon("M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3", 14)}Restart core
            </button>
            <button class="menu-item" onClick={() => callCore(update_terminal_core(), "Updating herdr-core…")}>
              {renderIcon("M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10", 14)}Update core
            </button>
            {coreAnswer && (
              <small class="core-answer" role="status">
                {coreAnswer}
              </small>
            )}
          </footer>
        </>
      )}
      {!settingsOpen && tab === "Projects" && (
        <>
          <label class="search">
            {renderIcon("M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0M10.5 10.5 14 14", 14)}
            <input
              ref={search}
              type="search"
              placeholder="Search projects"
              aria-label="Search projects"
              autofocus
              value={query}
              onInput={(event) => setQuery(event.currentTarget.value)}
            />
            <kbd>/</kbd>
          </label>
          <ul class="project-list">
            {groups
              .filter(([, paths]) => paths.length)
              .map(([title, paths]) => [
                <li key={title} class="group">
                  {title}
                  <span>{paths.length}</span>
                </li>,
                ...paths.map(renderProjectLine),
              ])}
            {!groups.some(([, paths]) => paths.length) && (
              <li class="empty">{query ? `No projects match “${query}”.` : "No projects yet."}</li>
            )}
            {error && <li class="empty problem">{error}</li>}
          </ul>
          <button class="fab" aria-label="Add a project" aria-haspopup="menu" popovertarget="add-menu">
            {renderIcon("M8 3v10M3 8h10", 20)}
          </button>
          <div id="add-menu" class="menu add-menu" popover="auto" role="menu" aria-label="Add a project">
            <button
              class="menu-item"
              role="menuitem"
              onClick={(event) => {
                event.currentTarget.parentElement!.hidePopover();
                openFolder();
              }}
            >
              {renderIcon("M2 4.5h4l1.5 1.5H14v6.5H2z", 14)}Open folder…<kbd>{platformKeys("Ctrl+O")}</kbd>
            </button>
          </div>
        </>
      )}
    </main>
  );
}
