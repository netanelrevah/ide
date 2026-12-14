/* Tray panel: a header (open count, version, "Restart to update" once one is downloaded, settings: the update lane,
   Check for updates, the editor tools' registration with Claude Code, Quit) over two tabs. Projects: search, "Open now" and "Recent"
   groups, a ⋮ menu per row, "+" to open a folder. Terminals: every IDE shell, where it's shown, Show and Kill; herdr-core
   restarted or updated in place (the shells keep running). A project window's "+" shows the project list alone (`tray` off); `onOpened` hears a project opened from it. */
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "preact/hooks";
import { ask } from "../ask";
import { agent_registered, register_agent } from "../ipc/mcp";
import { kill_terminal, restart_terminal_core, terminals, type Terminal, update_terminal_core } from "../ipc/runner";
import { commandKey } from "../keymap";
import {
  detect_project,
  forget_project,
  open_project,
  pick_project,
  project_windows,
  quit,
  recent_projects,
  reveal_path,
  type Project,
} from "../ipc/projects";
import {
  check_for_updates,
  install_update,
  type Lane,
  lanes,
  pending_update,
  set_update_lane,
  update_folder,
  update_lane,
} from "../ipc/updater";
import { ShellIcon, shellName, TechIcon, type Tech } from "../shell-icon";

const agentRegistered = "Claude Code has the editor tools",
  addingAgent = "Adding the editor tools…";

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

export const badge = (tech: Tech | "none") => (tech === "none" ? "?" : <TechIcon name={tech} />);

export const icon = (d: string, size = 12) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
);

/* The front two rects are filled with --logo-fill, the surface under the logo (the top bar's by default). */
export const logo = (size: number) => (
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
const name = (line: string) =>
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
    {tabs.map((t) => (
      <button key={t} role="tab" aria-selected={tab === t} onClick={() => onSelect(t)}>
        {t}
      </button>
    ))}
  </div>
);

/** The Terminals tab. `windows`: window label → its projects, for "In …". `error`: herdr-core's (not installed, say). */
export function TerminalList({
  terminals,
  windows,
  error,
  onShow,
  onKill,
}: {
  terminals: Terminal[];
  windows: Record<string, string[]>;
  error: string;
  onShow: (cwd: string) => void;
  onKill: (terminal: Terminal) => void;
}) {
  return (
    <ul class="project-list">
      {terminals.map((t) => (
        <li key={t.id} class="row">
          <button class="row-main" title={`Show ${name(t.cwd)}`} onClick={() => onShow(t.cwd)}>
            <span class="badge">
              <ShellIcon name={shellName(t.shell)} />
              {t.window && <span class="live" role="img" aria-label="Shown in a window" />}
            </span>
            <span class="text">
              <span class="name">{name(t.cwd)}</span>
              <span class="meta">
                {shellName(t.shell)} · {t.id}
              </span>
              <span class="path">
                {t.window ? `In ${name(windows[t.window]?.join("\t") ?? t.window)}` : "Detached"}
              </span>
            </span>
          </button>
          <button class="more" aria-label={`Kill ${shellName(t.shell)} ${t.id}`} title="Kill" onClick={() => onKill(t)}>
            {icon("M4 4l8 8M12 4l-8 8", 14)}
          </button>
        </li>
      ))}
      {!terminals.length && !error && <li class="empty">No terminals running.</li>}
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
  const [lane, setLane] = useState<Lane>("stable");
  const [updateFolder, setUpdateFolder] = useState<string | null>(null);
  const [checked, setChecked] = useState<string>();
  const checkForUpdates = () => {
    setChecked("Checking…");
    check_for_updates().then(
      (version) => setChecked(version ? `Version ${version} is ready` : "Up to date"),
      (error) => setChecked(String(error)),
    );
  };
  // Unregistered (none, a new install): the item adds the tools; registered, it says so.
  const [agent, setAgent] = useState<string>();
  const registerAgent = () => {
    setAgent(addingAgent);
    register_agent().then(
      () => setAgent(agentRegistered),
      (error) => setAgent(String(error)),
    );
  };
  const [menuFor, setMenuFor] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const rowMenu = useRef<HTMLDivElement>(null);
  const open = Object.values(windows).flat();
  const showShells = (list: Terminal[], problem = "") => {
    setShells(list);
    setHostError(problem);
  };
  const load = () => {
    if (tray) terminals().then(showShells, (e) => showShells([], String(e)));
    return Promise.all([recent_projects(), project_windows()]).then(
      ([r, w]) => {
        setRecent(r);
        setWindows(w);
        for (const p of new Set([...Object.values(w).flat(), ...r.flatMap(projectsOfLine)]))
          detect_project(p).then((k) => setKinds((x) => ({ ...x, [p]: k })));
      },
      (e) => setError(String(e)),
    );
  };
  const killShell = async (t: Terminal) => {
    if (t.window && !(await ask("Kill the shell", `${shellName(t.shell)} in ${name(t.cwd)} is open in a window.`)))
      return;
    kill_terminal(t.id).then(
      () => setShells((all) => all.filter((s) => s.id !== t.id)),
      (e) => setHostError(String(e)),
    );
  };
  // herdr-core's answer under the buttons: `working` until it comes.
  const callCore = (call: Promise<string>, working: string) => {
    setCoreAnswer(working);
    setHostError("");
    call.then(setCoreAnswer, (e) => {
      setCoreAnswer("");
      setHostError(String(e));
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
    if (!tray) return;
    pending_update().then((v) => setUpdate(v ?? null));
    update_lane().then((l) => setLane(l ?? "stable"));
    update_folder().then((f) => setUpdateFolder(f ?? null));
    agent_registered().then((registered) => registered && setAgent(agentRegistered));
    const unlisten = getCurrentWindow().listen<string | null>("update-ready", ({ payload }) => setUpdate(payload));
    return () => void unlisten.then((stop) => stop());
  }, []);
  const showMenu = (path: string) => {
    setMenuFor(path);
    rowMenu.current!.showPopover();
  };
  // A menu item closes its menu, then acts.
  const item = (action: () => unknown) => () => {
    rowMenu.current!.hidePopover();
    action();
  };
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
  const q = query.toLowerCase();
  const matches = (line: string) =>
    projectsOfLine(line).some((p) => [p, kinds[p]?.kind ?? ""].some((x) => x.toLowerCase().includes(q)));
  const groups: [string, string[]][] = [
    ["Open now", open.filter(matches)],
    ["Recent", recent.filter((line) => !projectsOfLine(line).every((p) => open.includes(p)) && matches(line))],
  ];
  // A line of several projects: the first one's badge, "N projects" for a kind, every path.
  const row = (p: string) => {
    const projects = projectsOfLine(p);
    const kind =
      projects.length > 1
        ? `${projects.length} projects`
        : kinds[p] === null
          ? "No manifest this IDE knows"
          : kinds[p]?.kind;
    const tech = techOf(kinds[projects[0]!]);
    const isOpen = projects.every((project) => open.includes(project));
    return (
      <li
        key={p}
        class={menuFor === p ? "row menu-open" : "row"}
        onContextMenu={(event) => {
          event.preventDefault();
          showMenu(p);
        }}
      >
        <button
          class="row-main"
          title={`${isOpen ? "Switch to" : "Open"} ${name(p)}`}
          onClick={() => openProject(p)}
          onKeyDown={(event) => {
            if (!commandKey(event) || event.key !== "Enter") return;
            event.preventDefault();
            openProject(p, true);
          }}
        >
          <span class="badge">
            {badge(tech)}
            {isOpen && <span class="live" role="img" aria-label="Open now" />}
          </span>
          <span class="text">
            <span class="name">{name(p)}</span>
            <span class="meta">{kind}</span>
            <span class="path">{projects.join(", ")}</span>
          </span>
        </button>
        <button
          class="more"
          aria-label={`More actions for ${name(p)}`}
          aria-haspopup="menu"
          aria-expanded={menuFor === p}
          onClick={() => showMenu(p)}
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
          {logo(20)}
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
            {lanes.map((l) => (
              <button
                key={l}
                class="menu-item"
                role="menuitemradio"
                aria-checked={lane === l}
                onClick={() => {
                  setLane(l);
                  set_update_lane(l);
                }}
              >
                {icon(lane === l ? "M3 8.5l3 3 7-7" : "", 14)}
                {l[0]!.toUpperCase() + l.slice(1)} updates
              </button>
            ))}
            {updateFolder && (
              <button
                class="menu-item"
                role="menuitem"
                disabled
                title="[updates] folder in ~/.config/ide/config.toml: the newer of it and the lane wins"
              >
                {icon("", 14)}Also from {updateFolder} (config.toml)
              </button>
            )}
            <button
              class="menu-item"
              role="menuitem"
              disabled={checked === "Checking…"}
              title={checked}
              onClick={checkForUpdates}
            >
              {icon("M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3", 14)}
              {checked ?? "Check for updates"}
            </button>
            <button
              class="menu-item"
              role="menuitem"
              disabled={agent === agentRegistered || agent === addingAgent}
              title={agent}
              onClick={registerAgent}
            >
              {icon(agent === agentRegistered ? "M3 8.5l3 3 7-7" : "M8 3v10M3 8h10", 14)}
              {agent ?? "Add the editor tools to Claude Code"}
            </button>
            <hr />
            <button class="menu-item danger" role="menuitem" onClick={quit}>
              {icon("M6 2.5H3v11h3M10 5l3 3-3 3M13 8H6", 14)}Quit IDE
            </button>
          </div>
        </header>
      )}
      {tray && <PanelTabs tab={tab} onSelect={setTab} />}
      {tab === "Terminals" ? (
        <>
          <TerminalList
            terminals={shells}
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
              {icon("M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3", 14)}Restart core
            </button>
            <button class="menu-item" onClick={() => callCore(update_terminal_core(), "Updating herdr-core…")}>
              {icon("M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10", 14)}Update core
            </button>
            {coreAnswer && (
              <small class="core-answer" role="status">
                {coreAnswer}
              </small>
            )}
          </footer>
        </>
      ) : (
        <>
          <label class="search">
            {icon("M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0M10.5 10.5 14 14", 14)}
            <input
              ref={search}
              type="search"
              placeholder="Search projects"
              aria-label="Search projects"
              autofocus
              value={query}
              onInput={(e) => setQuery(e.currentTarget.value)}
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
                ...paths.map(row),
              ])}
            {!groups.some(([, paths]) => paths.length) && (
              <li class="empty">{query ? `No projects match “${query}”.` : "No projects yet."}</li>
            )}
            {error && <li class="empty problem">{error}</li>}
          </ul>
          <div
            class="menu row-menu"
            popover="auto"
            ref={rowMenu}
            role="menu"
            aria-label={`${name(menuFor)} actions`}
            onToggle={(e) => e.newState === "closed" && setMenuFor("")}
          >
            <button class="menu-item" role="menuitem" onClick={item(() => openProject(menuFor))}>
              {projectsOfLine(menuFor).every((p) => open.includes(p)) ? "Switch to window" : "Open"}
              <kbd>Enter</kbd>
            </button>
            <button class="menu-item" role="menuitem" onClick={item(() => openProject(menuFor, true))}>
              Open in new window<kbd>Ctrl Enter</kbd>
            </button>
            <hr />
            {!menuFor.includes("\t") && (
              <button class="menu-item" role="menuitem" onClick={item(() => run(reveal_path(menuFor)))}>
                Show in folder
              </button>
            )}
            <button
              class="menu-item"
              role="menuitem"
              onClick={item(() => navigator.clipboard.writeText(projectsOfLine(menuFor).join("\n")))}
            >
              Copy path
            </button>
            <hr />
            <button class="menu-item danger" role="menuitem" onClick={item(() => run(forget_project(menuFor)))}>
              Remove from list
            </button>
          </div>
          <button class="fab" aria-label="Add a project" aria-haspopup="menu" popovertarget="add-menu">
            {icon("M8 3v10M3 8h10", 20)}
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
              {icon("M2 4.5h4l1.5 1.5H14v6.5H2z", 14)}Open folder…<kbd>Ctrl O</kbd>
            </button>
          </div>
        </>
      )}
    </main>
  );
}
