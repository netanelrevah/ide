/* Utility pane: one tab bar over Context's tabs, the shells and other views (git outputs, quick look); with the
   sidebar, the shells are its rows and Context's tabs its bottom half instead. One view shows at a time; all stay mounted, so hidden shells keep running. */
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { copyText } from "../clipboard";
import { type Diff, DiffView } from "../editor/diff-view";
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
import { copyItem, type MenuItems, pathItems, showMenu } from "../menu";
import { useRemembered } from "../remembered";
import { ShellIcon, shellName } from "../shell-icon";
import { folderName } from "../window/topbar";
import { mostUrgent, StatusDot } from "./program-status";
import { type Command, Terminal } from "./terminal";

export type UtilityTabKey = UtilityPage["key"] | number; // a number is a shell's tab
type OpenFile = (path: string, at?: { line: number; column: number }) => void;

type Props = {
  cwd: string;
  /** Context's tabs, first and always open. */
  context: UtilityPage[];
  view: UtilityTabKey;
  setView: (view: UtilityTabKey) => void;
  git: boolean;
  setGit: (open: boolean) => void;
  /** Quick look's config file, null when closed; double-clicking its tab locks it: moves it to the editing pane. */
  look: string | null;
  setLook: (path: string | null) => void;
  diff: Diff | null;
  setDiff: (diff: Diff | null) => void;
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
export type UtilityPage = {
  key: "git" | "branches" | "pulls" | "git-outputs" | "look" | "diff";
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
  items?: MenuItems;
};

/* One tab: its label + × (none without `onClose`); a middle click closes it too (mousedown stopped, or WebView2
   starts autoscroll). `hint` (the title) says what a double-click does. */
export function Tab({ name, label, selected, hint, onSelect, onClose, onDoubleClick, items = [] }: TabProps) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the tab button inside is the control; the span only catches the middle click and the right one
    <span
      class="tab"
      data-tab={name}
      onContextMenu={(event) =>
        showMenu(event, `${name} actions`, [...items, "-", onClose && { label: "Close", action: onClose }])
      }
      onMouseDown={(event) => event.button === 1 && event.preventDefault()}
      onAuxClick={(event) => event.button === 1 && onClose?.()}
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
function Sidebar({ context, children }: { context: UtilityPage[]; children: ComponentChildren }) {
  const [half, setHalf] = useRemembered<"spaces" | UtilityPage["key"]>("sidebar-half", "spaces");
  const [page, setPage] = useRemembered<UtilityPage["key"]>("sidebar-page", context[0]!.key);
  const contextTabs = (selected: (key: UtilityPage["key"]) => boolean) =>
    context.map(({ key, name, label, hint }) => (
      <Tab
        key={key}
        name={name}
        label={label}
        hint={hint}
        selected={selected(key)}
        onSelect={() => {
          setHalf(key);
          setPage(key);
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
        {context.map(({ key, content }) => (
          <div key={key} class={`sidebar-half${half === key ? " shown" : ""}${page === key ? " current" : ""}`}>
            {content}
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
  const formatDuration = (milliseconds: number) =>
    milliseconds < 60_000 ? `${(milliseconds / 1000).toFixed(1)}s` : `${Math.round(milliseconds / 60_000)}m`;
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    if (atBottom.current) {
      list.current?.scrollTo({ top: list.current.scrollHeight });
    }
  }, [commands]);
  return (
    <section class="commands" aria-label="Commands" style={style}>
      <header class="pane-header">Commands</header>
      {commands.length ? (
        <ol
          ref={list}
          onScroll={({ currentTarget }) => {
            const { scrollTop, clientHeight, scrollHeight } = currentTarget;
            atBottom.current = scrollTop + clientHeight >= scrollHeight - 1;
          }}
        >
          {commands.map(({ text, folder, exit, took, jump, paste }, index) => (
            <li
              key={index}
              data-failed={exit !== 0}
              onContextMenu={(event) =>
                showMenu(event, "Command actions", [
                  jump && { label: "Scroll to it", action: jump },
                  { label: "Paste to the shell", action: paste },
                  "-",
                  copyItem("Copy command", text),
                  copyItem("Copy folder", folder),
                ])
              }
            >
              <button class="command" title={`${text}\n${folder}`} onClick={jump} disabled={!jump}>
                <span class="command-exit">{exit === 0 ? "✓" : `✗ ${exit}`}</span>
                <span class="command-text">{text}</span>
                <span class="command-folder">{folder.split(/[\\/]/).filter(Boolean).at(-1)}</span>
                {took !== undefined && <span class="command-took">{formatDuration(took)}</span>}
              </button>
              <button
                class="command-paste"
                aria-label={`Paste ${text} to the shell`}
                title="Paste to the shell"
                onClick={paste}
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
      (failure) => ifLast(() => setError(String(failure))),
    );
  };
  useEffect(() => {
    lastRequest.current = undefined;
    setItems([]);
    setError("");
    if (list) {
      return onNotesChanged(project, list, () => show(read_notes(project, list)));
    }
  }, [project, list]);
  const edit = (change: NoteEdit) => list && show(edit_notes(project, list, change));
  return { list, items, error, setError, edit };
}
type Notes = ReturnType<typeof useNotes>;

type NoteListProps = {
  name: string;
  /** The form's fields and their placeholders, the required one first; `text` takes several lines. */
  fields: Record<string, string>;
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

/* A list the user edits as the agents do: + adds an item, ✎ edits one in place, × removes it; in the form Enter saves,
   Shift+Enter adds a line, Esc cancels. */
function NoteList({ name, fields, lines, notes, empty, pick, mark, items, style }: NoteListProps) {
  // The item in the form: its id, "" for a new one.
  const [editing, setEditing] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  useEffect(() => section.current?.querySelector<HTMLElement>(".note-form > *")?.focus(), [editing]);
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
        if (event.key === "Escape") {
          return setEditing(null);
        }
        if (event.key !== "Enter" || event.isComposing || event.target instanceof HTMLButtonElement) {
          return;
        }
        if (event.shiftKey && event.target instanceof HTMLTextAreaElement) {
          return;
        }
        event.preventDefault();
        if (!event.shiftKey && event.currentTarget.checkValidity()) {
          event.currentTarget.requestSubmit();
        }
      }}
    >
      {Object.entries(fields).map(([field, placeholder], index) => {
        const shared = {
          key: field,
          name: field,
          "aria-label": field,
          placeholder,
          defaultValue: note?.[field],
          required: index === 0,
        };
        return field === "text" ? <textarea {...shared} /> : <input {...shared} />;
      })}
      <footer>
        {"text" in fields && <span>Shift+Enter: new line</span>}
        <button type="button" title="Esc" onClick={() => setEditing(null)}>
          Cancel
        </button>
        <button class="primary" title="Enter">
          Save
        </button>
      </footer>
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
    const whole = note[Object.keys(fields)[0]!];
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
          <button class="note" title={`${whole}\n${pick.hint}`} onClick={() => pick.action(note)}>
            {text}
          </button>
        ) : (
          <span class="note" title={whole}>
            {text}
          </span>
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
        <ol class="note-chips">
          {notes.items.map((note) => (
            <li
              key={note.id}
              class="note-chip"
              data-state={note.state}
              onContextMenu={editing === note.id ? undefined : (event) => openMenu(event, note)}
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

/* Cards between the sidebar and the terminal (project.css: only with room for them): the shown shell's commands (its
   tasks while it runs Claude) over the project's snippets over its bookmarks, the gaps between them dragged to size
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
    if (/^https?:\/\//.test(target)) {
      return void open_url(target).catch((error) => bookmarks.setError(String(error)));
    }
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
          fields={{ text: "What to do" }}
          lines={({ text = "", state }) => ({ title: text, context: stateName(state) })}
          notes={tasks}
          empty={
            shellKey
              ? "Claude's tasks in this shell, and yours, show here."
              : "A new shell has a task list; this one opened before them."
          }
          mark={(task) => {
            const [state, glyph] = taskStates.find(([known]) => known === task.state) ?? taskStates[0];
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
        fields={{ text: "Text to copy", title: "Title (optional)" }}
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
        fields={{ target: "path:line or https://…", title: "Title (optional)" }}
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
    for (const type of ["keydown", "pointerdown"]) {
      window.addEventListener(type, onAct, { capture: true, signal: userActed.signal });
    }
    project_terminals(props.cwd)
      .then(
        (terminals) => {
          const tab = terminals.findIndex((terminal) => terminal.id === hadKeys);
          if (tab >= 0) {
            props.setView(tab);
          }
          setFocused(userActed.signal.aborted ? -1 : tab);
          setRestored(terminals);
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
  diff,
  setDiff,
  onOpen,
  projects,
  onStatus,
  newShell,
  restored,
  focused,
}: TabsProps) {
  const lookName = look?.split("/").at(-1) ?? "";
  const diffName = `Diff: ${diff?.change.path.split("/").at(-1)}`;
  // With the sidebar, Context's pages are its bottom half, not the strip's.
  const strip = projects ? [] : context;
  const pages: UtilityPage[] = [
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
    {
      key: "diff",
      name: diffName,
      label: diffName,
      open: diff !== null,
      close: () => setDiff(null),
      content: diff && <DiffView diff={diff} onOpen={onOpen} />,
    },
  ];
  // A restored shell's tab reattaches to it; a tab without a checkout runs in the project's folder.
  const [ids, setIds] = useState<Record<number, string>>(() => ({ ...restored.map(({ id }) => id) }));
  const [checkouts, setCheckouts] = useState<Record<number, string>>(() => ({
    ...restored.map(({ checkout }) => checkout),
  }));
  const [keys, setKeys] = useState<Record<number, string>>(() =>
    Object.fromEntries(restored.flatMap(({ key }, tab) => (key ? [[tab, key]] : []))),
  );
  const [startIns, setStartIns] = useState<Record<number, string>>({});
  const checkoutOf = (tab: number) => checkouts[tab] ?? cwd;
  // Tabs in the order they opened; a page's tab joins at the end when it opens, leaves when it closes. There's always
  // a shell tab (the last one has no ×); its shell starts when it's clicked, so a project opening runs none.
  const [order, setOrder] = useState<UtilityTabKey[]>(() => (restored.length ? restored.map((_, tab) => tab) : [0]));
  const [started, setStarted] = useState(() => restored.map((_, tab) => tab));
  const start = (id: number) => started.includes(id) || setStarted([...started, id]);
  const opened = pages.filter((page) => page.open ?? true).map((page) => page.key);
  const fixed = strip.map((page) => page.key);
  const tabs: UtilityTabKey[] = [
    ...order.filter((tab) => typeof tab === "number" || opened.includes(tab)),
    ...opened.filter((key) => !fixed.includes(key) && !order.includes(key)),
  ];
  const shells = tabs.filter((tab) => typeof tab === "number");
  const [statuses, setStatuses] = useState<Record<number, ProgramStatus | null>>({});
  const [titles, setTitles] = useState<Record<number, string>>({});
  const [commands, setCommands] = useState<Record<number, Command[]>>({});
  useEffect(() => onStatus(mostUrgent(shells.map((tab) => statuses[tab]))), [statuses]);
  const next = useRef(Math.max(restored.length, 1));
  const [shell, setShell] = useState("");
  useEffect(() => {
    default_shell().then((program) => setShell(shellName(program)));
  }, []);
  const lastShell = useRef(0);
  if (typeof view === "number") {
    lastShell.current = view;
  }
  const back = () => setView(shells.includes(lastShell.current) ? lastShell.current : (shells.at(-1) ?? 0));
  // A page closed from outside (quick look's file went to the editor) or gone after a restart: back to the terminal.
  useEffect(() => {
    if (typeof view === "string" && !opened.includes(view)) {
      back();
    }
  }, [view, git, look, diff]);
  const closePage = (page: UtilityPage) => {
    page.close!();
    setOrder(tabs.filter((tab) => tab !== page.key));
    back();
  };
  const add = (checkout: string, folder = "") => {
    const id = next.current++;
    setCheckouts({ ...checkouts, [id]: checkout });
    if (folder) {
      setStartIns({ ...startIns, [id]: folder });
    }
    setOrder([...tabs, id]);
    setStarted([...started, id]);
    setView(id);
  };
  useEffect(() => {
    if (newShell) {
      add(newShell.checkout, newShell.startIn);
    }
  }, [newShell]);
  // The only place a shell dies: closing its project or window detaches it. One that exited by itself closes too; the
  // last one leaves a fresh tab, not started (a new project's). A killed one's exit comes after its tab went. Its tasks
  // go with it.
  const close = (id: number, exited = false) => {
    const index = shells.indexOf(id);
    if (index < 0) {
      return;
    }
    if (!exited && ids[id] !== undefined) {
      kill_terminal(ids[id]);
    }
    if (keys[id]) {
      forget_notes(cwd, `tasks/${keys[id]}`);
    }
    const fresh = shells.length > 1 ? [] : [next.current++];
    setOrder([...tabs.filter((tab) => tab !== id), ...fresh]);
    if (view === id) {
      setView(shells[index - 1] ?? shells[index + 1] ?? fresh[0] ?? 0);
    }
  };
  // The terminal keeps the callbacks it opened with: its exit closes through the latest tabs.
  const closeExited = useRef(close);
  closeExited.current = close;
  // A program reporting its status (Claude Code, app "claude-code") gives the tab its icon while it runs, and its
  // title its name (Claude's session name, the state glyph it leads with, a spinner while working, dropped as it
  // comes: each turn would render the pane again); `named`: the sidebar's.
  const shellTitle = (tab: number) => {
    const app = statuses[tab]?.app;
    return app ? titles[tab] || app : shell;
  };
  const renderShellTab = (tab: number, named: boolean, onPick?: () => void) => {
    const app = statuses[tab]?.app;
    const title = shellTitle(tab);
    return (
      <Tab
        key={tab}
        name={title}
        label={
          <>
            <ShellIcon name={app?.split(/[ -]/)[0]?.toLowerCase() ?? shell} />
            {named && title}
            <StatusDot status={statuses[tab]} />
          </>
        }
        selected={view === tab}
        onSelect={() => {
          setView(tab);
          start(tab);
          onPick?.();
          // The picked shell takes the keys, once shown (a new one takes them itself, focusOnOpen).
          requestAnimationFrame(() =>
            document.querySelector<HTMLElement>(`[data-shell="${ids[tab]}"] textarea`)?.focus(),
          );
        }}
        onClose={shells.length > 1 ? () => close(tab) : undefined}
        items={[{ label: "New shell here", action: () => add(checkoutOf(tab)) }, "-", ...pathItems(checkoutOf(tab))]}
      />
    );
  };
  const sidebarShells: Shells = {
    cwd,
    checkouts: shells.map(checkoutOf),
    of: (checkout, name, onPick) => (
      <div class="sidebar-shells" role="tablist" aria-label={`Shells of ${name}`} aria-orientation="vertical">
        {shells.filter((tab) => checkoutOf(tab) === checkout).map((tab) => renderShellTab(tab, true, onPick))}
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
                <span>{folderName(checkoutOf(view))}</span>
                <span>{shellTitle(view)}</span>
              </nav>
              <StatusDot status={statuses[view]} />
            </header>
          )}
          {[...fixed, ...tabs].map((tab) => {
            const page = pages.find(({ key }) => key === tab);
            if (!page) {
              return !projects && renderShellTab(tab as number, false);
            }
            return (
              <Tab
                key={tab}
                name={page.name}
                label={page.label}
                hint={page.hint}
                selected={view === tab}
                onSelect={() => setView(page.key)}
                onDoubleClick={page.onDoubleClick}
                items={page.items}
                onClose={page.close && (() => closePage(page))}
              />
            );
          })}
          {!projects && (
            <button
              class="new-shell"
              aria-label={`New shell in ${folderName(cwd)}`}
              title="New shell"
              onClick={() => add(cwd)}
            >
              +
            </button>
          )}
        </div>
        {pages.map(
          (page) =>
            opened.includes(page.key) && (
              <div key={page.key} class="layer" hidden={view !== page.key}>
                {page.content}
              </div>
            ),
        )}
        {shells.map(
          (tab) =>
            started.includes(tab) && (
              <div key={tab} class="layer" hidden={view !== tab} data-shell={ids[tab]}>
                <Terminal
                  cwd={cwd}
                  checkout={checkoutOf(tab)}
                  startIn={startIns[tab]}
                  attach={ids[tab]}
                  shellKey={keys[tab]}
                  onId={(id, key) => {
                    setIds((all) => ({ ...all, [tab]: id }));
                    if (key) {
                      setKeys((all) => ({ ...all, [tab]: key }));
                    }
                  }}
                  onStatus={(status) =>
                    setStatuses((all) =>
                      JSON.stringify(all[tab]) === JSON.stringify(status) ? all : { ...all, [tab]: status },
                    )
                  }
                  onTitle={(title) => {
                    const withoutGlyph = title.replace(/^[^\p{L}\p{N}]\s+/u, "");
                    setTitles((all) => (all[tab] === withoutGlyph ? all : { ...all, [tab]: withoutGlyph }));
                  }}
                  onCommands={(list) => setCommands((all) => ({ ...all, [tab]: list }))}
                  onExit={() => closeExited.current(tab, true)}
                  focusOnOpen={tab >= restored.length || tab === focused}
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
