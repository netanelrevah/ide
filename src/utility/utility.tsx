/* Utility pane: one tab bar over Context's tabs, the shells and other views (git outputs, quick look); with the
   sidebar, the shells are its rows and Context's tabs its bottom half instead. One view shows at a time; all stay mounted, so hidden shells keep running. */
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { QuickLook } from "../editor/editor";
import { GitOutput, GitOutputLabel } from "../git/git-output";
import {
  default_shell,
  kill_terminal,
  type ProgramStatus,
  type ProjectTerminal,
  project_terminals,
} from "../ipc/runner";
import { useRemembered } from "../remembered";
import { ShellIcon, shellName } from "../shell-icon";
import { name } from "../window/topbar";
import { mostUrgent, StatusDot } from "./program-status";
import { type Command, Terminal } from "./terminal";

export type View = Page["key"] | number; // a number is a shell's tab

type Props = {
  cwd: string;
  /** Context's tabs, first and always open. */
  context: Page[];
  view: View;
  setView: (v: View) => void;
  git: boolean;
  setGit: (open: boolean) => void;
  /** Quick look's config file, null when closed; double-clicking its tab locks it: moves it to the editing pane. */
  look: string | null;
  setLook: (path: string | null) => void;
  onLock: (path: string) => void;
  /** The sidebar's project list, the shells under their checkouts; when given, the sidebar (left of the views) holds
      them and Context. */
  projects?: false | ((shells: Shells) => ComponentChildren);
  /** Hears the most urgent status of the programs in its shells, for its project's tab. */
  onStatus: (status: ProgramStatus | null) => void;
  /** Each new object opens a shell in `checkout`, starting in its project-relative folder `startIn` ("" for its own). */
  newShell?: { checkout: string; startIn: string };
};
/** Project `cwd`'s shells for the sidebar: `checkouts` those with one, `of` a checkout's rows (`onPick` hears a row
    picked), `add` a new one there. */
export type Shells = {
  cwd: string;
  checkouts: string[];
  of: (checkout: string, name: string, onPick: () => void) => ComponentChildren;
  add: (checkout: string) => void;
};
// A view that isn't a shell; one with `close` comes and goes with `open`, one without is always there.
export type Page = {
  key: "git" | "branches" | "git-outputs" | "look";
  name: string;
  label: ComponentChildren;
  open?: boolean;
  close?: () => void;
  onDoubleClick?: () => void;
  hint?: string;
  content: ComponentChildren;
};

type TabProps = {
  name: string;
  label: ComponentChildren;
  selected: boolean;
  hint?: string;
  onSelect: () => void;
  onClose?: () => void;
  onDoubleClick?: () => void;
};

/* One pill: its label + × (none without `onClose`); a middle click closes it too (mousedown stopped, or WebView2
   starts autoscroll). `hint` (the title) says what a double-click does. */
export function Tab({ name, label, selected, hint, onSelect, onClose, onDoubleClick }: TabProps) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the tab button inside is the control; the span only catches the middle click
    <span
      class="tab"
      data-tab={name}
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={(e) => e.button === 1 && onClose?.()}
    >
      <button
        role="tab"
        aria-selected={selected}
        aria-label={name}
        title={hint ?? name}
        onClick={onSelect}
        onDblClick={onDoubleClick}
      >
        {label}
      </button>
      {onClose && (
        <button aria-label={`Close ${name}`} onClick={onClose}>
          ×
        </button>
      )}
    </span>
  );
}

/* The sidebar: Spaces (`children`: the projects and the shells) over Context's pages (Git, Branches), their own tabs
   showing one. Stacked it's too short for both halves: `Spaces | Git | Branches` tabs show one (project.css);
   otherwise a drag on the line between them sizes Spaces. The choices and the size are the same in every project. */
function Sidebar({ context, children }: { context: Page[]; children: ComponentChildren }) {
  const [half, setHalf] = useRemembered<"spaces" | Page["key"]>("sidebar-half", "spaces");
  const [page, setPage] = useRemembered<Page["key"]>("sidebar-page", context[0]!.key);
  const contextTabs = (selected: (key: Page["key"]) => boolean) =>
    context.map((p) => (
      <Tab
        key={p.key}
        name={p.name}
        label={p.label}
        hint={p.hint}
        selected={selected(p.key)}
        onSelect={() => {
          setHalf(p.key);
          setPage(p.key);
        }}
      />
    ));
  const [spacesHeight, setSpacesHeight] = useRemembered<number | null>("sidebar-spaces-height", null);
  const drag = (down: PointerEvent) => {
    const line = down.currentTarget as HTMLElement;
    const top = line.previousElementSibling!.getBoundingClientRect().top;
    line.setPointerCapture(down.pointerId);
    line.onpointermove = (move) => setSpacesHeight(Math.max(0, Math.round(move.clientY - top)));
    line.onpointerup = () => {
      line.onpointermove = null;
    };
  };
  return (
    <nav class="sidebar" aria-label="Sidebar">
      <div class="tabs sidebar-halves" role="tablist" aria-label="Sidebar halves">
        <Tab name="Spaces" label="Spaces" selected={half === "spaces"} onSelect={() => setHalf("spaces")} />
        {contextTabs((key) => half === key)}
      </div>
      <div
        class={`spaces sidebar-half${half === "spaces" ? " shown" : ""}`}
        style={spacesHeight === null ? undefined : { "--spaces-height": `${spacesHeight}px` }}
      >
        {children}
      </div>
      <div class="sidebar-split" onPointerDown={drag} />
      <div class="tabs sidebar-pages" role="tablist" aria-label="Context">
        {contextTabs((key) => page === key)}
      </div>
      {context.map((p) => (
        <div key={p.key} class={`sidebar-half${half === p.key ? " shown" : ""}${page === p.key ? " current" : ""}`}>
          {p.content}
        </div>
      ))}
    </nav>
  );
}

/* The shown shell's commands, newest first, a card between the sidebar and the terminal (project.css: only with room
   for it). A row shows how the command ended, its line and folder, how long it took; a click scrolls the terminal to
   it, ↻ runs it again. */
function Commands({ commands }: { commands: Command[] }) {
  const took = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 60_000)}m`);
  return (
    <section class="commands" aria-label="Commands">
      <header class="pane-header">Commands</header>
      {commands.length ? (
        <ol>
          {commands.toReversed().map((c, i) => (
            <li key={commands.length - i} data-failed={c.exit !== 0}>
              <button class="command" title={`${c.text}\n${c.folder}`} onClick={c.jump} disabled={!c.jump}>
                <span class="command-exit">{c.exit === 0 ? "✓" : `✗ ${c.exit}`}</span>
                <span class="command-text">{c.text}</span>
                <span class="command-folder">{c.folder.split(/[\\/]/).filter(Boolean).at(-1)}</span>
                {c.took !== undefined && <span class="command-took">{took(c.took)}</span>}
              </button>
              <button class="command-rerun" aria-label={`Run ${c.text} again`} title="Run again" onClick={c.rerun}>
                ↻
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p class="commands-empty">The shell's commands show here once it marks its prompt.</p>
      )}
    </section>
  );
}

/** The shell (its herdr-core id) that last had the project's keys, if they're still in one (app.tsx keeps it). */
export const focusedShellKey = (cwd: string) => `focused-shell:${cwd}`;

/* The tabs wait for herdr-core's word on the project's shells: after a reload, a move or a restart they come back,
   the one that had the keys selected and taking them again. Which one is read first: the editor arriving meanwhile
   takes the keys, and that forgets it. A key or a press meanwhile leaves the keys where the user put them. */
export function Utility(props: Props) {
  const [restored, setRestored] = useState<ProjectTerminal[]>();
  const [focused, setFocused] = useState(-1);
  useEffect(() => {
    const hadKeys = localStorage.getItem(focusedShellKey(props.cwd)) ?? "";
    const userActed = new AbortController();
    const onAct = () => userActed.abort();
    for (const type of ["keydown", "pointerdown"])
      window.addEventListener(type, onAct, { capture: true, signal: userActed.signal });
    project_terminals(props.cwd)
      .then(
        (ids) => {
          const at = ids.findIndex((t) => t.id === hadKeys);
          if (at >= 0) props.setView(at);
          setFocused(userActed.signal.aborted ? -1 : at);
          setRestored(ids);
        },
        () => setRestored([]),
      )
      .finally(onAct);
  }, []);
  return restored ? <UtilityTabs {...props} restored={restored} focused={focused} /> : <div class="tabbed" />;
}

/* Git outputs and quick look stay open until closed (quick look also until locked). */
type TabsProps = Props & { restored: ProjectTerminal[]; focused: number };
function UtilityTabs({
  cwd,
  context,
  view,
  setView,
  git,
  setGit,
  look,
  setLook,
  onLock,
  projects,
  onStatus,
  newShell,
  restored,
  focused,
}: TabsProps) {
  const lookName = look?.split("/").at(-1) ?? "";
  // With the sidebar, Context's pages are its bottom half, not the strip's.
  const strip = projects ? [] : context;
  const pages: Page[] = [
    ...strip,
    {
      key: "git-outputs",
      name: "git outputs",
      label: <GitOutputLabel cwd={cwd} />,
      open: git,
      close: () => setGit(false),
      content: <GitOutput cwd={cwd} shown={view === "git-outputs"} />,
    },
    {
      key: "look",
      name: lookName,
      label: lookName,
      open: look !== null,
      close: () => setLook(null),
      onDoubleClick: () => onLock(look!),
      hint: "Double-click to open in the editor",
      content: look && <QuickLook cwd={cwd} path={look} />,
    },
  ];
  // A restored shell's tab reattaches to it; a tab without a checkout runs in the project's folder.
  const [ids, setIds] = useState<Record<number, string>>(() => ({ ...restored.map((t) => t.id) }));
  const [checkouts, setCheckouts] = useState<Record<number, string>>(() => ({ ...restored.map((t) => t.checkout) }));
  const [startIns, setStartIns] = useState<Record<number, string>>({});
  const checkoutOf = (t: number) => checkouts[t] ?? cwd;
  // Tabs in the order they opened; a page's tab joins at the end when it opens, leaves when it closes. There's always
  // a shell tab (the last one has no ×); its shell starts when it's clicked, so a project opening runs none.
  const [order, setOrder] = useState<View[]>(() => (restored.length ? restored.map((_, i) => i) : [0]));
  const [started, setStarted] = useState(() => restored.map((_, tab) => tab));
  const start = (id: number) => started.includes(id) || setStarted([...started, id]);
  const opened = pages.filter((p) => p.open ?? true).map((p) => p.key);
  const fixed = strip.map((p) => p.key);
  const tabs: View[] = [
    ...order.filter((t) => typeof t === "number" || opened.includes(t)),
    ...opened.filter((k) => !fixed.includes(k) && !order.includes(k)),
  ];
  const shells = tabs.filter((t) => typeof t === "number");
  const [statuses, setStatuses] = useState<Record<number, ProgramStatus | null>>({});
  const [titles, setTitles] = useState<Record<number, string>>({});
  const [commands, setCommands] = useState<Record<number, Command[]>>({});
  useEffect(() => onStatus(mostUrgent(shells.map((t) => statuses[t]))), [statuses]);
  const next = useRef(Math.max(restored.length, 1));
  const [shell, setShell] = useState("");
  useEffect(() => {
    default_shell().then((s) => setShell(shellName(s)));
  }, []);
  const lastShell = useRef(0);
  if (typeof view === "number") lastShell.current = view;
  const back = () => setView(shells.includes(lastShell.current) ? lastShell.current : (shells.at(-1) ?? 0));
  // A page closed from outside (quick look's file went to the editor) or gone after a restart: back to the terminal.
  useEffect(() => {
    if (typeof view === "string" && !opened.includes(view)) back();
  }, [view, git, look]);
  const closePage = (p: Page, close: () => void) => {
    close();
    setOrder(tabs.filter((t) => t !== p.key));
    back();
  };
  const add = (checkout: string, folder = "") => {
    const id = next.current++;
    setCheckouts({ ...checkouts, [id]: checkout });
    if (folder) setStartIns({ ...startIns, [id]: folder });
    setOrder([...tabs, id]);
    setStarted([...started, id]);
    setView(id);
  };
  useEffect(() => {
    if (newShell) add(newShell.checkout, newShell.startIn);
  }, [newShell]);
  // The only place a shell dies: closing its project or window detaches it. One that exited by itself closes too; the
  // last one leaves a fresh tab, not started (a new project's). A killed one's exit comes after its tab went.
  const close = (id: number, exited = false) => {
    const i = shells.indexOf(id);
    if (i < 0) return;
    if (!exited && ids[id] !== undefined) kill_terminal(ids[id]);
    const fresh = shells.length > 1 ? [] : [next.current++];
    setOrder([...tabs.filter((t) => t !== id), ...fresh]);
    if (view === id) setView(shells[i - 1] ?? shells[i + 1] ?? fresh[0] ?? 0);
  };
  // The terminal keeps the callbacks it opened with: its exit closes through the latest tabs.
  const closeExited = useRef(close);
  closeExited.current = close;
  // A program reporting its status (Claude Code, app "claude-code") gives the tab its icon while it runs, and its
  // title its name (Claude's session name, the state glyph it leads with, a spinner while working, dropped as it
  // comes: each turn would render the pane again); `named`: the sidebar's.
  const shellTitle = (t: number) => {
    const app = statuses[t]?.app;
    return app ? titles[t] || app : shell;
  };
  const shellTab = (t: number, named: boolean, onPick?: () => void) => {
    const app = statuses[t]?.app,
      name = shellTitle(t);
    return (
      <Tab
        key={t}
        name={name}
        label={
          <>
            <ShellIcon name={app?.split(/[ -]/)[0]?.toLowerCase() ?? shell} />
            {named && name}
            <StatusDot status={statuses[t]} />
          </>
        }
        selected={view === t}
        onSelect={() => {
          setView(t);
          start(t);
          onPick?.();
          // The picked shell takes the keys, once shown (a new one takes them itself, focusOnOpen).
          requestAnimationFrame(() =>
            document.querySelector<HTMLElement>(`[data-shell="${ids[t]}"] textarea`)?.focus(),
          );
        }}
        onClose={shells.length > 1 ? () => close(t) : undefined}
      />
    );
  };
  const sidebarShells: Shells = {
    cwd,
    checkouts: shells.map(checkoutOf),
    of: (checkout, name, onPick) => (
      <div class="sidebar-shells" role="tablist" aria-label={`Shells of ${name}`} aria-orientation="vertical">
        {shells.filter((t) => checkoutOf(t) === checkout).map((t) => shellTab(t, true, onPick))}
      </div>
    ),
    add,
  };
  return (
    <div class="tabbed">
      {projects && <Sidebar context={context}>{projects(sidebarShells)}</Sidebar>}
      {projects && typeof view === "number" && <Commands commands={commands[view] ?? []} />}
      <div class="views">
        <div class="tabs" role="tablist" aria-label="Utility pane">
          {/* With the sidebar the shells' tabs are its rows: the shown one's header (as the editor's) stands here. */}
          {projects && typeof view === "number" && (
            <header class="shell-header">
              <nav class="crumbs" aria-label="Shell">
                <span>{name(checkoutOf(view))}</span>
                <span>{shellTitle(view)}</span>
              </nav>
              <StatusDot status={statuses[view]} />
            </header>
          )}
          {[...fixed, ...tabs].map((t) => {
            const p = pages.find((p) => p.key === t);
            if (!p) return !projects && shellTab(t as number, false);
            return (
              <Tab
                key={t}
                name={p.name}
                label={p.label}
                hint={p.hint}
                selected={view === t}
                onSelect={() => setView(p.key)}
                onDoubleClick={p.onDoubleClick}
                onClose={p.close && (() => closePage(p, p.close!))}
              />
            );
          })}
          {!projects && (
            <button
              class="new-shell"
              aria-label={`New shell in ${name(cwd)}`}
              title="New shell"
              onClick={() => add(cwd)}
            >
              +
            </button>
          )}
        </div>
        {pages.map(
          (p) =>
            opened.includes(p.key) && (
              <div key={p.key} class="layer" hidden={view !== p.key}>
                {p.content}
              </div>
            ),
        )}
        {shells.map(
          (t) =>
            started.includes(t) && (
              <div key={t} class="layer" hidden={view !== t} data-shell={ids[t]}>
                <Terminal
                  cwd={cwd}
                  checkout={checkoutOf(t)}
                  startIn={startIns[t]}
                  attach={ids[t]}
                  onId={(id) => setIds((all) => ({ ...all, [t]: id }))}
                  onStatus={(status) =>
                    setStatuses((s) => (JSON.stringify(s[t]) === JSON.stringify(status) ? s : { ...s, [t]: status }))
                  }
                  onTitle={(title) => {
                    const name = title.replace(/^[^\p{L}\p{N}]\s+/u, "");
                    setTitles((s) => (s[t] === name ? s : { ...s, [t]: name }));
                  }}
                  onCommands={(list) => setCommands((all) => ({ ...all, [t]: list }))}
                  onExit={() => closeExited.current(t, true)}
                  focusOnOpen={t >= restored.length || t === focused}
                />
              </div>
            ),
        )}
        {typeof view === "number" && !started.includes(view) && (
          <button class="hint" onClick={() => start(view)}>
            Click to open Terminal
          </button>
        )}
      </div>
    </div>
  );
}
