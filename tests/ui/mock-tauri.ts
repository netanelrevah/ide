/* The Rust side, mocked for UI tests: loaded before main.tsx (app.spec.ts puts it in the page), it answers `invoke`
   from the test's `window.scenario`, logs every call on `window.calls` (JSON-copied: Channels become ids) and hands
   the test `emit` for Rust's events. Commands it doesn't know resolve to undefined. */
import type { Channel } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { uriOf } from "../../src/editor/file-uri";
import type { LanguageServerEvent, LanguageServerSettings } from "../../src/ipc/language-servers";
import type { ExcludeList, Workspace } from "../../src/ipc/modules";
import type { Note, NoteEdit } from "../../src/ipc/notes";
import type { Project, WindowFile } from "../../src/ipc/projects";
import type { Event, ProjectTerminal, Terminal } from "../../src/ipc/runner";

/** `projects`: this window's tabs; `workspaces`, `excludes`: every project's modules, every row's exclude lists; `files`: path → text for read_file, and the folders list_dir sees; `recent`: the "+" list's projects;
    `stdout` / `stderr`: a call's command and values, space-joined ("call_rg needle", "call_git_add src/a.ts") → its
    output lines (a call not listed prints nothing); `progress`: the same, `\r`-drawn lines sent first; a call with
    stderr exits 128, any other 0; `terminals`: a project → its live shells (project_terminals; an id alone runs in the project's folder), answered after the
    editor's file read when `slowTerminals` (as herdr-core does after a restart); `slowWrites`: write_file checks and
    writes 300 ms after the call, so saves can overlap; `slowGit`: git calls answer 300 ms after the call; `listed`: herdr-core's
    terminals (the `terminals` command), and when set the page is the tray panel (window "main"); `detected`:
    what detect_project finds in every project (none when unset); `notOnPath`: programs programs_on_path leaves out;
    `languageServer`: the mocked server's stderr lines and its definition's place (a file and 0-based line, character);
    it answers initialize and publishes one error on every opened file's first word; `exitsFirst`: the first server
    started exits with 2 before it answers; `messages`: what it asks to show the user (window/showMessage) once a file
    opens; `hover`: its markdown for any place in the code; `languageServerSettings`: "project:language" → what Rust
    holds for it (the defaults when unset); `updateFolder`: config.toml's `[updates] folder` (none when unset);
    `gitOperation`: the merge or the like stopped midway (none when unset); `notes`: a list's name → its items, in
    every project; `failedNoteReads`: how many read_notes fail first;
    `windowFile`: when set the page is that file's window, `ide desktop open-file`'s; `heldFiles`: read_file answers
    only once the test calls `releaseFiles`. */
export type Scenario = {
  languageServer?: {
    stderr?: string[];
    definition?: { path: string; line: number; character: number };
    exitsFirst?: boolean;
    messages?: { type: number; message: string }[];
    hover?: string;
  };
  languageServerSettings?: Record<string, LanguageServerSettings>;
  projects: string[];
  workspaces?: Workspace[];
  excludes?: ExcludeList[];
  detected?: Project;
  files?: Record<string, string>;
  recent?: string[];
  stdout?: Record<string, string[]>;
  stderr?: Record<string, string[]>;
  progress?: Record<string, string[]>;
  terminals?: Record<string, (string | ProjectTerminal)[]>;
  slowTerminals?: boolean;
  slowWrites?: boolean;
  slowGit?: boolean;
  listed?: Terminal[];
  notOnPath?: string[];
  updateFolder?: string;
  gitOperation?: string;
  notes?: Record<string, Note[]>;
  failedNoteReads?: number;
  windowFile?: WindowFile;
  heldFiles?: boolean;
};
export type Call = { cmd: string; args: Record<string, unknown> };
declare global {
  // biome-ignore lint/style/useConsistentTypeDefinitions: only an interface merges into the DOM's Window
  interface Window {
    scenario: Scenario;
    calls: Call[];
    emit: typeof emit;
    /** Shell `id` exits, as herdr-core tells its tab. */
    exitTerminal: (id: string) => void;
    /** Rust gave up reconnecting to herdr-core and tells the tab of shell `id`. */
    giveUpReconnecting: (id: string) => void;
    /** Shell `id` prints `text`. */
    printTerminal: (id: string, text: string) => void;
    /** Another window, used last, gives shell `id` its size. */
    resizeFromElsewhere: (id: string, cols: number, rows: number) => void;
    /** Shell `id`'s program reports itself (`app`, as Claude Code's "claude-code"), or none: it left. */
    reportStatus: (id: string, app: string | null, state?: string) => void;
    /** An agent edits project `project`'s list `list`, as through the MCP server. */
    agentEditsNotes: (project: string, list: string, edit: NoteEdit) => Note[];
    /** `ide desktop open-file` names the window's file again, at `place`. */
    openWindowFileAgain: (place: WindowFile["place"]) => void;
    /** With `heldFiles`: read_file answers from now on. */
    releaseFiles: () => void;
  }
}

const {
  projects,
  workspaces = [],
  excludes = [],
  detected,
  files = {},
  recent = [],
  stdout = {},
  stderr = {},
  progress = {},
  terminals = {},
  slowTerminals,
  slowWrites,
  slowGit,
  listed,
  notOnPath = [],
  languageServer = {},
  languageServerSettings = {},
  updateFolder,
  gitOperation,
  notes = {},
  failedNoteReads = 0,
  windowFile,
  heldFiles,
} = window.scenario;
const filesReleased = heldFiles
  ? new Promise<void>((release) => {
      window.releaseFiles = release;
    })
  : Promise.resolve();
let noteReads = 0;
window.openWindowFileAgain = (place) => {
  windowFile!.place = place;
  emit("window-file-changed");
};
window.calls = [];
window.emit = emit;
let nextTerminal = 1;
let nextNote = 1;
const terminalEvents: Record<string, Channel<unknown>> = {};
window.exitTerminal = (id) => terminalEvents[id]!.onmessage({ kind: "exit", code: 0 });
window.giveUpReconnecting = (id) => terminalEvents[id]!.onmessage({ kind: "unreachable" });
window.printTerminal = (id, text) => terminalEvents[id]!.onmessage([...new TextEncoder().encode(text)]);
window.resizeFromElsewhere = (id, cols, rows) => terminalEvents[id]!.onmessage({ kind: "size", cols, rows });
window.reportStatus = (id, app, state = "idle") =>
  terminalEvents[id]!.onmessage({ kind: "status", status: app && { state, kind: null, app } });
// As notes.rs, without its checks (notes_tests.rs): a change is heard by every window.
function editNotes(project: string, list: string, edit: NoteEdit) {
  notes[list] ??= [];
  const items = notes[list];
  const { operation, id, index, fields } = edit as NoteEdit & { id: string; index?: number; fields: Note };
  const at = items.findIndex((item) => item.id === id);
  if (operation !== "add" && at < 0) {
    throw `no item "${id}": it may have been removed`;
  }
  if (operation === "add") {
    items.splice(index ?? items.length, 0, { ...fields, id: `n${nextNote++}` });
  }
  if (operation === "update") {
    Object.assign(items[at]!, fields);
  }
  if (operation === "move") {
    items.splice(index!, 0, ...items.splice(at, 1));
  }
  if (operation === "remove") {
    items.splice(at, 1);
  }
  emit("notes-changed", { project, list });
  return [...items];
}
window.agentEditsNotes = editNotes;
// As Rust: the file commands take only a project open in this window, or a file window's folder.
const open = new Set(windowFile ? [windowFile.folder] : projects);
function checkProject(root: string) {
  if (!open.has(root)) {
    throw `${root}: not a project of this window`;
  }
}
function emitOutput(key: string, payload: unknown) {
  const { events } = payload as { events: Channel<Event[]> };
  const lines = (kind: "progress" | "stdout" | "stderr", from: Record<string, string[]>) =>
    (from[key] ?? []).map((line) => ({ kind, line }));
  events.onmessage([...lines("progress", progress), ...lines("stdout", stdout), ...lines("stderr", stderr)]);
  events.onmessage([{ kind: "exit", code: key in stderr ? 128 : 0 }]);
}
const languageServers: Channel<LanguageServerEvent>[] = [];
const savedLanguageServerSettings: Record<string, LanguageServerSettings> = { ...languageServerSettings };
type LanguageServerMessage = { id?: number; method?: string; params?: { textDocument?: { uri: string } } };
function answerLanguageServer(events: Channel<LanguageServerEvent>, { id, method, params }: LanguageServerMessage) {
  const send = (body: object) =>
    events.onmessage({ kind: "message", body: JSON.stringify({ jsonrpc: "2.0", ...body }) });
  const { definition, hover } = languageServer;
  switch (method) {
    case "initialize":
      return send({
        id,
        result: { capabilities: { textDocumentSync: 1, definitionProvider: true, hoverProvider: !!hover } },
      });
    case "textDocument/didOpen": {
      const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } };
      const diagnostics = [{ range, severity: 1, message: "mocked problem" }];
      for (const message of languageServer.messages ?? []) {
        send({ method: "window/showMessage", params: message });
      }
      return send({
        method: "textDocument/publishDiagnostics",
        params: { uri: params?.textDocument?.uri, diagnostics },
      });
    }
    case "textDocument/hover":
      return send({ id, result: hover ? { contents: { kind: "markdown", value: hover } } : null });
    case "textDocument/definition":
      return send({
        id,
        result: definition && { uri: uriOf(definition.path), range: { start: definition, end: definition } },
      });
  }
  if (id !== undefined) {
    send({ id, result: null });
  }
}
const pageLabel = windowFile ? "file-0" : "project-1";
mockWindows(listed ? "main" : pageLabel);
mockIPC(
  (cmd, payload) => {
    const args = JSON.parse(JSON.stringify(payload ?? {}));
    window.calls.push({ cmd, args });
    if (
      [
        "read_file",
        "missing_files",
        "write_file",
        "delete_file",
        "create_path",
        "rename_path",
        "list_dir",
        "searched_folders",
        "set_searched",
        "workspaces",
        "set_active_modules",
        "excludes",
        "set_excluded",
      ].includes(cmd)
    ) {
      checkProject(args.root);
    }
    // Rust builds a call's pipeline (search_tests.rs, git_tests.rs check it); here it's the command and its values, a
    // true option by its name, a false one left out.
    if (cmd.startsWith("call_")) {
      checkProject(args.cwd);
      const values = Object.entries(args).filter(
        ([name, value]) => !["cwd", "events"].includes(name) && value !== null && value !== false,
      );
      const argv = [cmd, ...values.flatMap(([name, value]) => (value === true ? name : value)).map(String)];
      if (slowGit) {
        setTimeout(() => emitOutput(argv.join(" "), payload), 300);
      } else {
        emitOutput(argv.join(" "), payload);
      }
      return { id: 1, pipeline: [argv] };
    }
    switch (cmd) {
      // The inverse of a call's pipeline above.
      case "read_search_command_line": {
        const [[program, query, ...flags] = [], ...more]: string[][] = args.pipeline;
        const options = ["matchCase", "wholeWord", "regex", "allModules"];
        if (
          more.length ||
          program !== args.command ||
          query === undefined ||
          flags.some((flag) => !options.includes(flag))
        ) {
          return null;
        }
        return { query, ...Object.fromEntries(options.map((option) => [option, flags.includes(option)])) };
      }
      case "start_language_server": {
        const { events } = payload as { events: Channel<LanguageServerEvent> };
        const id = languageServers.push(events);
        if (languageServer.exitsFirst && id === 1) {
          setTimeout(() => events.onmessage({ kind: "exit", code: 2 }), 50);
        }
        return id;
      }
      // As Rust: the defaults where nothing was saved (gopls's directory filters are Rust's own, tested there).
      case "language_server_settings":
        return (
          savedLanguageServerSettings[`${args.project}:${args.language}`] ?? {
            disabled: false,
            command: [],
            environment: {},
            options: null,
          }
        );
      case "set_language_server_settings":
        savedLanguageServerSettings[`${args.project}:${args.language}`] = args.settings;
        return;
      case "write_language_server":
        return answerLanguageServer(languageServers[args.id - 1]!, JSON.parse(args.message));
      case "language_server_stderr":
        return languageServer.stderr ?? [];
      case "close_project":
        open.delete(args.path);
        return;
      case "window_projects":
        return projects;
      case "window_file":
        return windowFile ? { ...windowFile } : null;
      case "project_windows":
        return { "project-1": projects };
      case "terminals":
        return listed ?? [];
      case "update_terminal_core":
        return "herdr-core 0.4.0 is the latest";
      case "recent_projects":
        return recent;
      case "detect_project":
        return detected ?? null;
      case "default_shell":
        return "pwsh.exe";
      case "programs_on_path":
        return args.names.filter((name: string) => !notOnPath.includes(name));
      case "read_notes":
        if (noteReads++ < failedNoteReads) {
          throw "the notes file is busy";
        }
        return notes[args.list] ?? [];
      case "edit_notes":
        return editNotes(args.project, args.list, args.edit);
      case "forget_notes":
        delete notes[args.list];
        return;
      case "open_terminal": {
        const id = `t${nextTerminal++}`;
        terminalEvents[id] = (payload as { events: Channel<unknown> }).events;
        return id;
      }
      // A killed shell's exit comes back as the host's does, after its tab has gone.
      case "kill_terminal":
        return void setTimeout(() => terminalEvents[args.id]?.onmessage({ kind: "exit", code: 1 }));
      // Its screen, as the host sends it on attach.
      case "attach_terminal":
        terminalEvents[args.id] = (payload as { events: Channel<unknown> }).events;
        return (payload as { events: Channel<number[]> }).events.onmessage([
          ...new TextEncoder().encode(`shell ${args.id}`),
        ]);
      case "project_terminals": {
        const shells = (terminals[args.cwd] ?? []).map((shell) =>
          typeof shell === "string" ? { id: shell, checkout: args.cwd } : shell,
        );
        return new Promise((done) => setTimeout(() => done(shells), slowTerminals ? 500 : 0));
      }
      case "read_file":
        if (!(args.path in files)) {
          throw "The system cannot find the file specified. (os error 2)";
        }
        return filesReleased.then(() => files[args.path]);
      case "missing_files":
        return args.paths.filter((path: string) => !(path in files));
      case "write_file": {
        const write = () => {
          if (args.expected !== null && files[args.path] !== args.expected) {
            throw "changed on disk, not saved";
          }
          files[args.path] = args.text;
        };
        return slowWrites ? new Promise((done) => setTimeout(done, 300)).then(write) : write();
      }
      case "searched_folders":
        return [];
      case "workspaces":
        return structuredClone(workspaces);
      case "set_active_modules": {
        const workspace = workspaces.find(({ kind }) => kind === args.kind)!;
        const all = [...workspace.active, ...workspace.inactive].sort();
        workspace.active = all.filter((module) => !args.modules || args.modules.includes(module));
        workspace.inactive = all.filter((module) => !workspace.active.includes(module));
        emit("modules-changed");
        return;
      }
      case "excludes":
        return excludes;
      case "create_path":
        if (`${args.root}/${args.path}` in files) {
          throw `${args.path}: The file exists. (os error 80)`;
        }
        if (!args.folder) {
          files[`${args.root}/${args.path}`] = "";
        }
        return;
      case "rename_path":
        for (const path of Object.keys(files)) {
          if (`${path}/`.startsWith(`${args.root}/${args.from}/`)) {
            files[`${args.root}/${args.to}${path.slice(`${args.root}/${args.from}`.length)}`] = files[path]!;
            delete files[path];
          }
        }
        return;
      case "list_dir": {
        const prefix = args.path ? `${args.root}/${args.path}/` : `${args.root}/`;
        const entries = new Map(
          Object.keys(files)
            .filter((path) => path.startsWith(prefix))
            .map((path) => path.slice(prefix.length).split("/"))
            .map(([name = "", ...rest]) => [name, rest.length > 0]),
        );
        if (args.path && !entries.size) {
          throw `${args.path}: The system cannot find the path specified. (os error 3)`;
        }
        return [...entries]
          .sort(([a, aFolder], [b, bFolder]) => Number(bFolder) - Number(aFolder) || a.localeCompare(b))
          .map(([name, folder]) => [name, folder, Date.now() - 2 * 60 * 60 * 1000]);
      }
      case "read_git_operation":
        return gitOperation ?? null;
      case "open_checkout":
        checkProject(args.cwd);
        if (!stdout.call_git_worktree_list?.includes(`worktree ${args.checkout}`)) {
          throw `${args.checkout}: not a worktree of ${args.cwd}`;
        }
        open.add(args.checkout);
        return;
      // Rust shows a project opened from a project window in that window.
      case "open_project":
        open.add(args.path);
        return emit("show-project", args.path);
      case "update_folder":
        return updateFolder ?? null;
    }
  },
  { shouldMockEvents: true },
);
