/* Utility pane: one tab bar over Context's tabs, the shells and other views (git outputs, quick look); with the
   sidebar, the shells are its rows and Context's tabs its bottom half instead. One view shows at a time; all stay mounted, so hidden shells keep running. */
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { copyText } from "../clipboard";
import { absolutePath } from "../editor/editing-pane";
import { QuickLook } from "../editor/editor";
import { GitOutput, GitOutputLabel } from "../git/git-output";
import { edit_notes, forget_notes, type Note, type NoteEdit, onNotesChanged, open_url, read_notes } from "../ipc/notes";
import {
  default_shell,
  kill_terminal,
  type ProgramStatus,
  type ProjectTerminal,
  project_terminals,
} from "../ipc/runner";
import { commandKey } from "../keymap";
import { copyItem, type MenuItems, pathItems, showMenu } from "../menu";
import { useRemembered } from "../remembered";
import { ShellIcon, shellName } from "../shell-icon";
import { name } from "../window/topbar";
import { mostUrgent, StatusDot } from "./program-status";
import { type Command, Terminal } from "./terminal";

export type View = Page["key"] | number; // a number is a shell's tab
type OpenFile = (path: string, at?: { line: number; column: number }) => void;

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
  /** Opens a file in the editor: quick look's locked one, a bookmarked one. */
  onOpen: OpenFile;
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
  items?: MenuItems;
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
  /** Its right-click menu's items, before Close. */
  items?: MenuItems;
};

/* One pill: its label + × (none without `onClose`); a middle click closes it too (mousedown stopped, or WebView2
   starts autoscroll). `hint` (the title) says what a double-click does. */
export function Tab({ name, label, selected, hint, onSelect, onClose, onDoubleClick, items = [] }: TabProps) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the tab button inside is the control; the span only catches the middle click and the right one
    <span
      class="tab"
      data-tab={name}
      onContextMenu={(e) =>
        showMenu(e, `${name} actions`, [...items, "-", onClose && { label: "Close", action: onClose }])
      }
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

/** A drag on a split line sets the height of the part over it. */
const dragHeight = (setHeight: (height: number) => void) => (down: PointerEvent) => {
  const line = down.currentTarget as HTMLElement;
  const top = line.previousElementSibling!.getBoundingClientRect().top;
  line.setPointerCapture(down.pointerId);
  line.onpointermove = (move) => setHeight(Math.max(0, Math.round(move.clientY - top)));
  line.onpointerup = () => {
    line.onpointermove = null;
  };
};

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
      <div class="sidebar-split" onPointerDown={dragHeight(setSpacesHeight)} />
      <div class="sidebar-context">
        <div class="tabs sidebar-pages" role="tablist" aria-label="Context">
          {contextTabs((key) => page === key)}
        </div>
        {context.map((p) => (
          <div key={p.key} class={`sidebar-half${half === p.key ? " shown" : ""}${page === p.key ? " current" : ""}`}>
            {p.content}
          </div>
        ))}
      </div>
    </nav>
  );
}

/* The shown shell's commands, oldest first, kept scrolled to the newest unless scrolled up. A row shows how the
   command ended, its line and folder, how long it took; a click scrolls the terminal to it, ⎘ pastes it at the
   prompt. */
function Commands({ commands, style }: { commands: Command[]; style?: Record<string, string> }) {
  const took = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 60_000)}m`);
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    if (atBottom.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [commands]);
  return (
    <section class="commands" aria-label="Commands" style={style}>
      <header class="pane-header">Commands</header>
      {commands.length ? (
        <ol
          ref={list}
          onScroll={({ currentTarget: l }) => {
            atBottom.current = l.scrollTop + l.clientHeight >= l.scrollHeight - 1;
          }}
        >
          {commands.map((c, i) => (
            <li
              key={i}
              data-failed={c.exit !== 0}
              onContextMenu={(e) =>
                showMenu(e, "Command actions", [
                  c.jump && { label: "Scroll to it", action: c.jump },
                  { label: "Paste to the shell", action: c.paste },
                  "-",
                  copyItem("Copy command", c.text),
                  copyItem("Copy folder", c.folder),
                ])
              }
            >
              <button class="command" title={`${c.text}\n${c.folder}`} onClick={c.jump} disabled={!c.jump}>
                <span class="command-exit">{c.exit === 0 ? "✓" : `✗ ${c.exit}`}</span>
                <span class="command-text">{c.text}</span>
                <span class="command-folder">{c.folder.split(/[\\/]/).filter(Boolean).at(-1)}</span>
                {c.took !== undefined && <span class="command-took">{took(c.took)}</span>}
              </button>
              <button
                class="command-paste"
                aria-label={`Paste ${c.text} to the shell`}
                title="Paste to the shell"
                onClick={c.paste}
              >
                ⎘
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p class="notes-empty">The shell's commands show here once it marks its prompt.</p>
      )}
    </section>
  );
}

/* Project `project`'s list `list` (none: nothing to show), as it changes on either side. Only the last request's answer
   shows, a slower one before it is stale; the list arriving drops an earlier error. */
function useNotes(project: string, list?: string) {
  const [items, setItems] = useState<Note[]>([]);
  const [error, setError] = useState("");
  const lastRequest = useRef<Promise<Note[]>>(undefined);
  const show = (request: Promise<Note[]>) => {
    lastRequest.current = request;
    const ifLast = (update: () => void) => lastRequest.current === request && update();
    request.then(
      (after) =>
        ifLast(() => {
          setItems(after);
          setError("");
        }),
      (error) => ifLast(() => setError(String(error))),
    );
  };
  useEffect(() => {
    lastRequest.current = undefined;
    setItems([]);
    setError("");
    if (list) return onNotesChanged(project, list, () => show(read_notes(project, list)));
  }, [project, list]);
  const edit = (change: NoteEdit) => list && show(edit_notes(project, list, change));
  return { list, items, error, setError, edit };
}
type Notes = ReturnType<typeof useNotes>;

type NoteListProps = {
  name: string;
  /** The form's fields, the required one first. */
  fields: string[];
  /** An item's two lines: what it's called, and what it holds or its state. */
  lines: (note: Note) => { title: string; context?: string };
  notes: Notes;
  empty: string;
  /** What a click on an item does, its hint in the item's title. */
  pick?: { hint: string; action: (note: Note) => void };
  /** Before each item: a task's state, a snippet's copied mark. */
  mark?: (note: Note) => ComponentChildren;
  /** Its right-click menu's items, before Edit and Remove. */
  items: (note: Note) => MenuItems;
  style?: Record<string, string>;
};

/* A list the user edits as the agents do: + adds an item, ✎ edits one in place, × removes it; in the form Ctrl+Enter
   saves, Esc cancels. */
function NoteList({ name, fields, lines, notes, empty, pick, mark, items, style }: NoteListProps) {
  // The item in the form: its id, "" for a new one.
  const [editing, setEditing] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  useEffect(() => section.current?.querySelector("textarea")?.focus(), [editing]);
  const form = (note?: Note) => (
    <form
      class="note-form"
      onSubmit={(event) => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
        notes.edit(note ? { operation: "update", id: note.id, fields: values } : { operation: "add", fields: values });
        setEditing(null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") setEditing(null);
        else if (event.key === "Enter" && commandKey(event)) event.currentTarget.requestSubmit();
      }}
    >
      {fields.map((field, i) => {
        const shared = {
          key: field,
          name: field,
          "aria-label": field,
          placeholder: field,
          defaultValue: note?.[field],
        };
        return i ? <input {...shared} /> : <textarea {...shared} required />;
      })}
      <button>Save</button>
    </form>
  );
  const remove = (note: Note) => notes.edit({ operation: "remove", id: note.id });
  const openMenu = (event: MouseEvent, note: Note) =>
    showMenu(event, `${lines(note).title} actions`, [
      ...items(note),
      "-",
      { label: "Edit", action: () => setEditing(note.id) },
      { label: "Remove", danger: true, action: () => remove(note) },
    ]);
  const row = (note: Note) => {
    const { title, context } = lines(note);
    const text = (
      <>
        <span class="note-title">{title}</span>
        {context && <span class="note-context">{context}</span>}
      </>
    );
    return (
      <>
        {mark?.(note)}
        {pick ? (
          <button class="note" title={`${note[fields[0]!]}\n${pick.hint}`} onClick={() => pick.action(note)}>
            {text}
          </button>
        ) : (
          <span class="note">{text}</span>
        )}
        <button class="note-edit" aria-label={`Edit ${title}`} title="Edit" onClick={() => setEditing(note.id)}>
          ✎
        </button>
        <button class="note-remove" aria-label={`Remove ${title}`} title="Remove" onClick={() => remove(note)}>
          ×
        </button>
      </>
    );
  };
  return (
    <section ref={section} aria-label={name} style={style}>
      <header class="pane-header">
        {name}
        {notes.list && (
          <button class="note-add" aria-label={`Add to ${name}`} title="Add" onClick={() => setEditing("")}>
            +
          </button>
        )}
      </header>
      {notes.error && <p class="notes-error">{notes.error}</p>}
      {editing === "" && form()}
      {notes.items.length ? (
        <ol>
          {notes.items.map((note) => (
            <li
              key={note.id}
              class="note-chip"
              data-state={note.state}
              onContextMenu={editing === note.id ? undefined : (e) => openMenu(e, note)}
            >
              {editing === note.id ? form(note) : row(note)}
            </li>
          ))}
        </ol>
      ) : (
        editing !== "" && <p class="notes-empty">{empty}</p>
      )}
    </section>
  );
}

const taskStates = [
  ["pending", "○"],
  ["in_progress", "◐"],
  ["done", "●"],
] as const;
const stateName = (state = "pending") => state.replace("_", " ");

/* Without a title: a snippet goes by its first line, a bookmark by its file's or page's name. */
function snippetLines({ text = "", title }: Note) {
  const [first = "", ...rest] = text.trim().split("\n");
  return title ? { title, context: text } : { title: first, context: rest.join("\n") };
}
const bookmarkLines = ({ target = "", title }: Note) => ({
  title: title || target.split(/[\\/]/).filter(Boolean).at(-1) || target,
  context: target,
});

type NotesProps = {
  cwd: string;
  commands: Command[];
  /** The shown shell runs Claude: its tasks take the commands' place. */
  claude: boolean;
  /** The shown shell's key, its tasks' list; none on a shell from before keys. */
  shellKey?: string;
  onOpen: OpenFile;
};

/* A card between the sidebar and the terminal (project.css: only with room for it): the shown shell's commands (its
   tasks while it runs Claude) over the project's snippets over its bookmarks, the lines between them dragged to size
   the upper two, the same in every project. A snippet's click copies it; a bookmark's opens its file (`path:line`,
   under the project unless absolute) or its http(s) URL in the browser; a task's state glyph steps its state. */
function Notes({ cwd, commands, claude, shellKey, onOpen }: NotesProps) {
  const [commandsHeight, setCommandsHeight] = useRemembered<number | null>("notes-commands-height", null);
  const [snippetsHeight, setSnippetsHeight] = useRemembered<number | null>("notes-snippets-height", null);
  const sized = (height: number | null) => (height === null ? undefined : { flex: `0 1 ${height}px` });
  const tasks = useNotes(cwd, claude && shellKey ? `tasks/${shellKey}` : undefined);
  const snippets = useNotes(cwd, "snippets");
  const bookmarks = useNotes(cwd, "bookmarks");
  const [copy, setCopy] = useState<{ id: string; failed: boolean }>();
  const copySnippet = async ({ id, text = "" }: Note) => {
    const failed = await copyText(text).then(
      () => false,
      () => true,
    );
    const ended = { id, failed };
    setCopy(ended);
    setTimeout(() => setCopy((shown) => (shown === ended ? undefined : shown)), 1500);
  };
  const openBookmark = ({ target = "" }: Note) => {
    bookmarks.setError("");
    if (/^https?:\/\//.test(target)) return void open_url(target).catch((e) => bookmarks.setError(String(e)));
    const [, path = "", line] = target.match(/^(.*?)(?::(\d+))?$/)!;
    onOpen(absolutePath(cwd, path), line ? { line: Number(line), column: 1 } : undefined);
  };
  const setState = (task: Note, state: string) => tasks.edit({ operation: "update", id: task.id, fields: { state } });
  const stepState = (task: Note) => {
    const at = taskStates.findIndex(([state]) => state === task.state);
    setState(task, taskStates[(Math.max(at, 0) + 1) % 3]![0]);
  };
  return (
    <div class="notes" data-tasks-shell={claude ? shellKey : undefined}>
      {claude ? (
        <NoteList
          name="Tasks"
          fields={["text"]}
          lines={({ text = "", state }) => ({ title: text, context: stateName(state) })}
          notes={tasks}
          empty={
            shellKey
              ? "Claude's tasks in this shell, and yours, show here."
              : "A new shell has a task list; this one opened before them."
          }
          mark={(task) => {
            const [state, glyph] = taskStates.find(([state]) => state === task.state) ?? taskStates[0];
            return (
              <button
                class="task-state"
                aria-label={`${task.text}: ${stateName(state)}`}
                title="Next state"
                onClick={() => stepState(task)}
              >
                {glyph}
              </button>
            );
          }}
          items={(task) => [
            ...taskStates
              .filter(([state]) => state !== (task.state ?? "pending"))
              .map(([state]) => ({ label: `Mark ${stateName(state)}`, action: () => setState(task, state) })),
            "-",
            copyItem("Copy text", task.text ?? ""),
          ]}
          style={sized(commandsHeight)}
        />
      ) : (
        <Commands commands={commands} style={sized(commandsHeight)} />
      )}
      <div class="notes-split" onPointerDown={dragHeight(setCommandsHeight)} />
      <NoteList
        name="Snippets"
        fields={["text", "title"]}
        lines={snippetLines}
        notes={snippets}
        empty="Text to copy, yours or the agent's, shows here."
        pick={{ hint: "Click to copy", action: copySnippet }}
        mark={({ id }) =>
          copy?.id === id && (
            <span class="note-copied" data-failed={copy.failed}>
              {copy.failed ? "Not copied" : "Copied"}
            </span>
          )
        }
        items={(snippet) => [{ label: "Copy", action: () => copySnippet(snippet) }]}
        style={sized(snippetsHeight)}
      />
      <div class="notes-split" onPointerDown={dragHeight(setSnippetsHeight)} />
      <NoteList
        name="Bookmarks"
        fields={["target", "title"]}
        lines={bookmarkLines}
        notes={bookmarks}
        empty="Files and links, yours or the agent's, show here."
        pick={{ hint: "Click to open", action: openBookmark }}
        items={(bookmark) => [
          { label: "Open", action: () => openBookmark(bookmark) },
          copyItem(/^https?:/.test(bookmark.target ?? "") ? "Copy link" : "Copy path", bookmark.target ?? ""),
        ]}
      />
    </div>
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
  onOpen,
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
      onDoubleClick: () => onOpen(look!),
      hint: "Double-click to open in the editor",
      items: look ? [{ label: "Open in the editor", action: () => onOpen(look) }, "-", ...pathItems(look)] : [],
      content: look && <QuickLook cwd={cwd} path={look} />,
    },
  ];
  // A restored shell's tab reattaches to it; a tab without a checkout runs in the project's folder.
  const [ids, setIds] = useState<Record<number, string>>(() => ({ ...restored.map((t) => t.id) }));
  const [checkouts, setCheckouts] = useState<Record<number, string>>(() => ({ ...restored.map((t) => t.checkout) }));
  const [keys, setKeys] = useState<Record<number, string>>(() =>
    Object.fromEntries(restored.flatMap((t, tab) => (t.key ? [[tab, t.key]] : []))),
  );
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
  // last one leaves a fresh tab, not started (a new project's). A killed one's exit comes after its tab went. Its tasks
  // go with it.
  const close = (id: number, exited = false) => {
    const i = shells.indexOf(id);
    if (i < 0) return;
    if (!exited && ids[id] !== undefined) kill_terminal(ids[id]);
    if (keys[id]) forget_notes(cwd, `tasks/${keys[id]}`);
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
        items={[{ label: "New shell here", action: () => add(checkoutOf(t)) }, "-", ...pathItems(checkoutOf(t))]}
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
      {projects && typeof view === "number" && (
        <Notes
          cwd={cwd}
          commands={commands[view] ?? []}
          claude={Boolean(statuses[view]?.app)}
          shellKey={keys[view]}
          onOpen={onOpen}
        />
      )}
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
                items={p.items}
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
                  shellKey={keys[t]}
                  onId={(id, key) => {
                    setIds((all) => ({ ...all, [t]: id }));
                    if (key) setKeys((all) => ({ ...all, [t]: key }));
                  }}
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
