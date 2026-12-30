/* Search bar, under the editor: one query in four modes, the radios on its right. In file runs its own search over the
   editor's text; the others run real tools and show the command line they run, so they teach them. While it searches,
   the pane is a preview (the editor itself for In file) over the results' tree over the bar; Enter opens, Esc cancels
   back to the open file as it was. A mode whose programs aren't on PATH shows what to install instead. */
import { Compartment, type EditorSelection, StateEffect, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { ComponentChildren, Ref } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { ask, askText } from "../ask";
import { renderSectionIcon, toggleItem } from "../context/section";
import { dragHeight } from "../drag-height";
import { findMatches, type MatchPosition, type MatchRange, Preview, setSearchPattern } from "../editor/editor";
import { folderStatuses } from "../git/git";
import { git } from "../git/git-output";
import { create_path, delete_file, rename_path, searched_folders, set_searched } from "../ipc/files";
import { call_git_ls_files } from "../ipc/git";
import type { Workspace, WorkspaceKind } from "../ipc/modules";
import { kill, programs_on_path, write_terminal } from "../ipc/runner";
import { read_search_command_line, type SearchOptions, searches } from "../ipc/search";
import { commandKey, platformKeys, useBinding } from "../keymap";
import { type MenuItem, placeMenu } from "../menu";
import { useRemembered } from "../remembered";
import { hostOs } from "../web-tauri";
import { withForwardSlashes } from "../window/topbar";
import { useWorkspaces, WorkspaceLines } from "./modules";
import {
  FolderRows,
  type Hideable,
  LineRow,
  MatchTree,
  matchedTree,
  rowId,
  rowSelection,
  type SearchResult,
  type Selection,
  selectionOf,
} from "./tree";
import { TreeMenu } from "./tree-menu";
import { useTreeScroll } from "./tree-scroll";

const newFileIcon = renderSectionIcon("M8 2.5v11M2.5 8h11");
const openFileIcon = renderSectionIcon("M8 3a5 5 0 1 1 0 10a5 5 0 1 1 0-10zM8 .5v4M8 11.5v4M.5 8h4M11.5 8h4");
const collapseAllIcon = renderSectionIcon("M4.5 2.5L8 6l3.5-3.5M4.5 13.5L8 10l3.5 3.5");

/** `command`: Rust's search for it, which builds the pipeline; `install`: each program the pipeline runs → the command
    that installs it, per OS; `result`: an output line's row. */
export type SearchTool = {
  command: keyof typeof searches;
  install: Record<string, ReturnType<typeof installCommands>>;
  result: (line: string) => SearchResult | undefined;
};

type RgMatch = {
  type: string;
  data: {
    path: { text?: string };
    lines: { text?: string };
    line_number: number;
    submatches: { start: number; end: number }[];
  };
};

/* rg's `match` events; its columns count bytes, the editor's count characters. Non-UTF-8 paths and lines come as
   base64 `bytes`, and are left out. */
function rgResult(line: string): SearchResult | undefined {
  const { type, data }: RgMatch = JSON.parse(line);
  if (type !== "match" || data.path.text === undefined || data.lines.text === undefined) {
    return;
  }
  const bytes = new TextEncoder().encode(data.lines.text);
  const characters = (byte: number) => new TextDecoder().decode(bytes.slice(0, byte)).length;
  const marks = data.submatches.map(({ start, end }): [number, number] => [characters(start), characters(end)]);
  return {
    path: data.path.text,
    line: data.line_number,
    column: marks[0]![0] + 1,
    text: data.lines.text.trimEnd(),
    marks,
  };
}

type AstGrepMatch = {
  file: string;
  lines: string;
  range: { start: { line: number; column: number }; end: { line: number; column: number } };
};

/* ast-grep's matches: lines and columns from 0, columns in characters; the row shows the first line. */
function astGrepResult(line: string): SearchResult {
  const { file, lines, range }: AstGrepMatch = JSON.parse(line);
  const text = lines.split("\n")[0]!.trimEnd();
  const { start, end } = range;
  const marks: [number, number][] = [[start.column, end.line === start.line ? end.column : text.length]];
  return { path: file.replaceAll("\\", "/"), line: start.line + 1, column: start.column + 1, text, marks };
}

const installCommands = (
  wingetPackage: string,
  brewFormula: string,
  linuxCommand = `sudo apt install ${brewFormula}`,
) => ({
  windows: `winget install ${wingetPackage}`,
  macos: `brew install ${brewFormula}`,
  linux: linuxCommand,
});

const filesTool: SearchTool = {
  command: "call_fd_fzf",
  install: {
    fd: installCommands("sharkdp.fd", "fd", "sudo apt install fd-find"),
    fzf: installCommands("junegunn.fzf", "fzf"),
  },
  // Ubuntu 22.04's fd (8.3) starts each path with `./`.
  result: (line) => ({ path: line.replace(/^\.\//, "") }),
};

/** `tool`: what runs the search, none for In file's own; `options`: the toggles it takes. */
export type SearchMode = {
  name: string;
  keys: string;
  placeholder: string;
  options: (keyof SearchOptions)[];
  tool?: SearchTool;
};
const textOptions: (keyof SearchOptions)[] = ["matchCase", "wholeWord", "regex"];
export const searchModes: SearchMode[] = [
  { name: "In file", keys: "Ctrl+F", placeholder: "Search the file", options: textOptions },
  {
    name: "Files",
    keys: "Shift Shift, Ctrl+Alt+F",
    placeholder: "Find a file",
    options: ["matchCase", "allModules"],
    tool: filesTool,
  },
  {
    name: "In files",
    keys: "Shift Shift Tab, Ctrl+Shift+F",
    placeholder: "Search the text",
    options: [...textOptions, "allModules"],
    tool: {
      command: "call_rg",
      install: { rg: installCommands("BurntSushi.ripgrep.MSVC", "ripgrep") },
      result: rgResult,
    },
  },
  {
    name: "Structure",
    keys: "Shift Shift Tab Tab",
    placeholder: "Search the code's structure",
    options: ["allModules"],
    tool: {
      command: "call_ast_grep",
      install: { "ast-grep": installCommands("ast-grep.ast-grep", "ast-grep", "npm install --global @ast-grep/cli") },
      result: astGrepResult,
    },
  },
];
const [IN_FILE, FILES, IN_FILES] = [0, 1, 2];
const programs = searchModes.flatMap((mode) => Object.keys(mode.tool?.install ?? {}));
const missingPrograms = (tool?: SearchTool, onPath?: string[]) =>
  tool && onPath ? Object.keys(tool.install).filter((program) => !onPath.includes(program)) : [];
const RESULTS_KEPT = 200;
const docListener = new Compartment();
const optionButtons: [keyof SearchOptions, string, string, string][] = [
  ["matchCase", "Aa", "Match case", "C"],
  ["wholeWord", "W", "Whole word", "W"],
  ["regex", ".*", "Regex", "R"],
  ["allModules", "All modules", "Search the inactive modules too", "M"],
];

const quoteForPowerShell = (argument: string) =>
  /^[\w./:=-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", "''")}'`;
const commandLine = (pipeline: string[][]) =>
  pipeline.map((argv) => argv.map(quoteForPowerShell).join(" ")).join(" | ");

/* An edited command line as PowerShell splits it: spaces between arguments, `|` between commands, an argument's
   parts in single quotes (a quote inside doubled), double quotes (taken as they are) or bare. */
function splitCommandLine(line: string) {
  const pipeline: string[][] = [[]];
  let argument: string | undefined;
  const end = () => {
    if (argument !== undefined) {
      pipeline.at(-1)!.push(argument);
    }
    argument = undefined;
  };
  for (const [part, space, pipe, single, double] of line.matchAll(
    /(\s+)|(\|)|'((?:[^']|'')*)'?|"([^"]*)"?|[^\s|'"]+/g,
  )) {
    if (space || pipe) {
      end();
    } else {
      argument = (argument ?? "") + (single?.replaceAll("''", "'") ?? double ?? part);
    }
    if (pipe) {
      pipeline.push([]);
    }
  }
  end();
  return pipeline;
}

function MissingPrograms({ tool, missing }: { tool: SearchTool; missing: string[] }) {
  return (
    <div class="install">
      Not on PATH: {missing.join(", ")}. To install:
      {missing.map((program) => (
        <code key={program}>{tool.install[program]![hostOs]}</code>
      ))}
    </div>
  );
}

/* `tool`'s search for `query`: the pipeline Rust runs for it, the results and error lines, with the output lines the
   tool can't read; a new search kills the previous run, and so does the RESULTS_KEPT-th result. The pipeline stays
   shown until the next one starts. A change of `workspaces` searches again: Rust leaves their inactive modules out. */
function useRun(
  cwd: string,
  tool: SearchTool,
  options: SearchOptions,
  folder: string,
  workspaces: Workspace[],
  query?: string,
) {
  const [pipeline, setPipeline] = useState<string[][]>();
  const [results, setResults] = useState<SearchResult[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [finished, setFinished] = useState<string>();
  useEffect(() => {
    setResults([]);
    setErrors([]);
    setFinished(undefined);
    if (query === undefined) {
      return setPipeline(undefined);
    }
    let [done, replaced] = [false, false];
    const kept: SearchResult[] = [];
    const stop = () => {
      if (done) {
        return;
      }
      done = true;
      void started.then(({ id }) => kill(id));
    };
    const started = searches[tool.command](cwd, query, options, folder, (event) => {
      if (done || event.kind === "progress") {
        return;
      }
      if (event.kind === "exit") {
        done = true;
        setFinished(query);
        return;
      }
      const unread = () => setErrors((all) => [...all, event.line]);
      if (event.kind === "stderr") {
        unread();
      } else {
        let result: SearchResult | undefined;
        try {
          result = tool.result(event.line);
        } catch {
          return unread();
        }
        if (!result) {
          return;
        }
        kept.push(result);
        setResults([...kept]);
        if (kept.length === RESULTS_KEPT) {
          stop();
        }
      }
    });
    started.then(
      (run) => replaced || setPipeline(run.pipeline),
      (error) => {
        if (replaced) {
          return;
        }
        done = true;
        setErrors([String(error)]);
        setFinished(query);
      },
    );
    return () => {
      replaced = true;
      stop();
    };
  }, [cwd, tool, options, folder, workspaces, query]);
  return { pipeline, results, errors, running: query !== undefined && finished !== query };
}

export const listParents = (path: string) =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join("/"));

/* The query as the options read it, for In file's own search and the editor's highlights; none for an invalid regex. */
function buildPattern(query: string, { matchCase, wholeWord, regex }: SearchOptions) {
  if (!query) {
    return undefined;
  }
  try {
    const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(wholeWord ? `\\b(?:${source})\\b` : source, matchCase ? "g" : "gi");
  } catch {
    return undefined;
  }
}

function showMatchOnFirstLine(doc: Text, path: string, { from, to }: MatchRange): SearchResult {
  const line = doc.lineAt(from);
  const [start, end] = [from - line.from, Math.min(to, line.to) - line.from];
  return { path, line: line.number, column: start + 1, text: line.text, marks: [[start, end]] };
}

type BarProps = {
  mode: SearchMode;
  hasFile: boolean;
  onPath?: string[];
  query: string;
  options: SearchOptions;
  /** Some module is inactive: the toggle that searches them too shows. */
  hasInactive: boolean;
  /** The project-relative folder the tools search in; "" for the whole project. */
  folder?: string;
  /** In file's "3 / 12", a tool's "12 results", or why there are none. */
  count?: string;
  /** The pane is open: the command line and the radios show. */
  open: boolean;
  /** The results' and the selected row's element ids. */
  treeId?: string;
  selectedId?: string;
  /** The command line, the run's or the user's; none before the first run (it can't be edited then). */
  command?: string;
  /** The edited command line isn't one the mode runs: the query field greys out, nothing runs. */
  unsupported: boolean;
  input?: Ref<HTMLInputElement>;
  onQuery: (query: string) => void;
  onCommand: (line: string) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onFocus: () => void;
  onMode: (index: number) => void;
  onOption: (option: keyof SearchOptions) => void;
  /** Searches the whole project again. */
  onClearFolder: () => void;
};

/* The query field and the command line keep the focus and the keys: the buttons don't take it. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

export function SearchBar(props: BarProps) {
  const {
    mode,
    hasFile,
    onPath,
    query,
    options,
    hasInactive,
    folder,
    count,
    open,
    treeId,
    selectedId,
    command,
    unsupported,
    input,
    ...on
  } = props;
  const shownOptions = optionButtons.filter(([option]) => option !== "allModules" || (hasInactive && mode.tool));
  return (
    <>
      {open && mode.tool && missingPrograms(mode.tool, onPath).length === 0 && (
        <input
          class="command-line"
          aria-label="Command line"
          title="The flags the mode shows, in any order. Ctrl+Enter: write it into the shell"
          placeholder="The command the search runs"
          spellcheck={false}
          value={command ?? ""}
          readOnly={command === undefined}
          aria-invalid={unsupported}
          onInput={(event) => on.onCommand(event.currentTarget.value)}
          onKeyDown={on.onKeyDown}
          onFocus={on.onFocus}
        />
      )}
      <div class="search-bar">
        {folder && mode.tool && (
          <span class="folder" title={`Only in ${folder}. Esc: the whole project`}>
            <span>{folder}</span>
            <button
              tabIndex={-1}
              aria-label="Search the whole project"
              onMouseDown={keepFocus}
              onClick={on.onClearFolder}
            >
              ×
            </button>
          </span>
        )}
        <div class="query">
          <input
            ref={input}
            class={unsupported ? "unsupported" : undefined}
            value={query}
            placeholder={mode.placeholder}
            role="combobox"
            aria-label="Search"
            aria-haspopup="tree"
            aria-expanded={open}
            aria-controls={open ? treeId : undefined}
            aria-activedescendant={selectedId}
            onInput={(event) => on.onQuery(event.currentTarget.value)}
            onKeyDown={on.onKeyDown}
            onFocus={on.onFocus}
          />
          {query && (
            <button
              class="clear"
              tabIndex={-1}
              aria-label="Clear the search"
              title="Clear"
              onMouseDown={keepFocus}
              onClick={() => on.onQuery("")}
            >
              ×
            </button>
          )}
        </div>
        <span class="count" role="status">
          {count}
        </span>
        {shownOptions.map(([option, label, name, key]) => (
          <button
            key={option}
            class="option"
            tabIndex={-1}
            aria-label={name}
            title={`${name} (Alt+${key})`}
            aria-pressed={options[option]}
            disabled={!mode.options.includes(option)}
            onMouseDown={keepFocus}
            onClick={() => on.onOption(option)}
          >
            {label}
          </button>
        ))}
        {open && (
          <div class="modes" role="tablist" aria-label="Search in">
            {searchModes.map((each, index) => (
              <button
                key={each.name}
                role="tab"
                tabIndex={-1}
                title={platformKeys(each.keys)}
                aria-selected={each === mode}
                disabled={index === IN_FILE && !hasFile}
                class={missingPrograms(each.tool, onPath).length > 0 ? "missing" : undefined}
                onMouseDown={keepFocus}
                onClick={() => on.onMode(index)}
              >
                {each.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

type SearchProps = {
  cwd: string;
  /** The project is on screen: the window-wide keys are its. */
  active: boolean;
  /** The open file, absolute; "" for none. */
  path: string;
  /** With no file open, the folder the files tree goes to, project-relative. */
  openFolder?: string;
  /** A move to a place in a file: opening one closes the search. */
  goTo?: object;
  view?: EditorView;
  /** Why the last file closed. */
  error: string;
  statuses: Map<string, string>;
  onOpen: (path: string, at?: MatchPosition) => void;
  /** A new shell in the project, starting in this project-relative folder ("" for the project's). */
  onNewShell: (folder: string) => void;
  onModulesChanged: (language: WorkspaceKind) => void;
  children: ComponentChildren;
};

const hideTitles: Record<Hideable, string> = {
  "git-ignored": "Only in this tree (Alt+G). A search skips what git ignores, except in folders whose eye is on",
  "outside active modules": "Only in this tree (Alt+I). A search skips the inactive modules, unless All modules is on",
};

/* Double Shift and Ctrl+Alt+F search Files, Ctrl+Shift+F In files, from anywhere in the window; Ctrl+F In file, from
   the editing pane. A selection fills the query; else Files opens on the whole tree. With no file open it searches
   Files, and Esc clears the query. */
export function Search(props: SearchProps) {
  const { cwd, active, path, openFolder, goTo, view, error, statuses, onOpen, onNewShell, onModulesChanged, children } =
    props;
  const modules = useWorkspaces(cwd, onModulesChanged);
  const hasInactive = modules.workspaces.some(({ inactive }) => inactive.length > 0);
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [menuRow, setMenuRow] = useState<Selection>();
  const [menuToggles, setMenuToggles] = useState<MenuItem[]>([]);
  const [folded, setFolded] = useState<string[]>([]);
  const [failure, setFailure] = useState("");
  const [previewHeight, setPreviewHeight] = useRemembered<number | null>("search-preview-height", null);
  const [modeIndex, setModeIndex] = useRemembered(`search-mode:${cwd}`, FILES, (stored) =>
    searchModes[stored] ? stored : FILES,
  );
  const [options, setOptions] = useState<SearchOptions>({
    matchCase: false,
    wholeWord: false,
    regex: false,
    allModules: false,
  });
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<Selection>();
  const [expanded, setExpanded] = useRemembered<string[]>(`files-expanded:${cwd}`, []);
  const [hidden, setHidden] = useRemembered<Hideable[]>(`files-hidden:${cwd}`, []);
  const [onPath, setOnPath] = useState<string[]>();
  const [searched, setSearched] = useState<string[]>([]);
  // The command line as the user edits it; the run's again once the query, an option or the mode changes.
  const [edited, setEdited] = useState<{ line: string; unsupported: boolean }>();
  const input = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const placeBeforeSearch = useRef<{ selection: EditorSelection; scrollTop: number }>(undefined);
  const shown = searching || !path;
  const mode = searchModes[modeIndex === IN_FILE && !view ? FILES : modeIndex]!;
  const inFile = shown && mode === searchModes[IN_FILE];
  const missing = missingPrograms(mode.tool, onPath);
  const treeShown = shown && !inFile && !query;
  const relative = (absolute: string) => absolute.slice(cwd.length + 1).replaceAll("\\", "/");
  const openPath = withForwardSlashes(path).startsWith(`${withForwardSlashes(cwd)}/`) ? relative(path) : "";
  const scrollToRow = useTreeScroll(rows, `files-scroll:${cwd}`, treeShown && !folder, openPath);
  const ready = shown && query !== "" && onPath !== undefined && missing.length === 0 && !edited?.unsupported;
  const toolQuery = ready && mode.tool ? query : undefined;
  const run = useRun(cwd, mode.tool ?? filesTool, options, folder, modules.workspaces, toolQuery);
  const command = edited?.line ?? (run.pipeline && commandLine(run.pipeline));
  // The open file's text, so In file's matches follow an edit made under the bar (a reload from disk).
  const [doc, setDoc] = useState<Text>();
  useEffect(() => {
    setDoc(view?.state.doc);
    if (!view) {
      return;
    }
    const listener = EditorView.updateListener.of((update) => update.docChanged && setDoc(update.state.doc));
    view.dispatch({
      effects: docListener.get(view.state)
        ? docListener.reconfigure(listener)
        : StateEffect.appendConfig.of(docListener.of(listener)),
    });
    // A destroyed view takes a dispatch quietly (it only updates its state).
    return () => view.dispatch({ effects: docListener.reconfigure([]) });
  }, [view]);
  const pattern = useMemo(() => buildPattern(query, options), [query, options]);
  const found = useMemo(() => {
    if (!inFile || !view) {
      return { ranges: [], results: [] };
    }
    const ranges = findMatches(view.state.doc, pattern, RESULTS_KEPT);
    return { ranges, results: ranges.map((range) => showMatchOnFirstLine(view.state.doc, relative(path), range)) };
  }, [inFile, view, doc, pattern]);
  const results = inFile ? found.results : run.results;

  const start = () => {
    if (!shown && view) {
      placeBeforeSearch.current = { selection: view.state.selection, scrollTop: view.scrollDOM.scrollTop };
    }
    setSearching(true);
  };
  const openSearch = (index: number) => {
    const main = view?.state.selection.main;
    const picked = main && view!.state.sliceDoc(main.from, main.to);
    const filled = picked && !picked.includes("\n");
    if (filled || (index === FILES && !shown)) {
      editQuery(filled ? picked : "");
      input.current!.value = filled ? picked : "";
    }
    if (!shown) {
      setFolder("");
    }
    start();
    setModeIndex(index);
    input.current!.focus();
    input.current!.select();
  };
  const cancel = () => {
    if (folder && !inFile) {
      return setFolder("");
    }
    if (!path) {
      return editQuery("");
    }
    if (inFile && placeBeforeSearch.current) {
      view!.dispatch({ selection: placeBeforeSearch.current.selection });
      view!.scrollDOM.scrollTop = placeBeforeSearch.current.scrollTop;
    }
    setSearching(false);
  };
  const select = (selection: Selection, move = true) => {
    setSelected(selection);
    if (!move || !inFile || !selection.at) {
      return;
    }
    const line = view!.state.doc.line(selection.at.line);
    const from = line.from + selection.at.column - 1;
    view!.dispatch({
      selection: { anchor: from, head: from + selection.at.length },
      effects: EditorView.scrollIntoView(from, { y: "center" }),
    });
  };
  const openedPath = useRef("");
  // Closes first, so the editor is shown when it scrolls to the place; a file's row opens at its first match.
  const openRow = (selection: Selection) => {
    setSearching(false);
    const first = results.find((result) => result.path === selection.path && result.line !== undefined);
    if (!inFile) {
      openedPath.current = selection.path;
      onOpen(`${cwd}/${selection.path}`, selection.at ?? (first && selectionOf(first).at));
    }
  };
  const toggle = (folderPath: string) =>
    (query ? setFolded : setExpanded)((all: string[]) => toggleItem(all, folderPath));
  const show = (shownPath: string, isFolder = false) => {
    setExpanded((all) => [...new Set([...all, ...listParents(shownPath)])]);
    setSelected({ key: shownPath, path: shownPath, folder: isFolder });
  };
  const showOpenFile = () => {
    if (folder && !openPath.startsWith(`${folder}/`)) {
      setFolder("");
    }
    show(openPath);
    scrollToRow(openPath);
  };
  // The selection goes to the closed folder it's now in.
  const collapseAll = () => {
    if (query) {
      setFolded([...new Set(results.flatMap((result) => listParents(result.path)))]);
    } else {
      setExpanded([]);
    }
    setSelected((now) => {
      const top = now?.path.slice(folder ? folder.length + 1 : 0).split("/")[0];
      const topPath = folder && !query ? `${folder}/${top}` : top;
      return top && topPath !== now!.path ? { key: topPath!, path: topPath!, folder: true } : now;
    });
  };
  const toggleHidden = async (kind: Hideable) => {
    setHidden((all) => toggleItem(all, kind));
    await undefined; // the rows left are rendered
    if (!rows.current?.querySelector(`[aria-current="true"]`)) {
      setSelected(undefined);
    }
  };

  useBinding(active, { keys: "Shift Shift", where: "anywhere", name: "Search files", action: () => openSearch(FILES) });
  useBinding(active, {
    keys: "Ctrl+Alt+KeyF",
    where: "anywhere",
    name: "Search files",
    action: () => openSearch(FILES),
  });
  useBinding(active, {
    keys: "Ctrl+Shift+KeyF",
    where: "anywhere",
    name: "Search in files",
    action: () => openSearch(IN_FILES),
  });
  useBinding(active, {
    keys: "Ctrl+KeyF",
    where: "editing",
    name: "Search in the file",
    action: () => view && openSearch(IN_FILE),
  });
  useEffect(() => void programs_on_path(programs).then(setOnPath), []);
  useEffect(() => void searched_folders(cwd).then(setSearched), [cwd]);
  // A file opened from elsewhere closes the search; its own is read after it closed, maybe once it's open again.
  useEffect(() => {
    if (!openPath || openedPath.current !== openPath) {
      setSearching(false);
    }
    openedPath.current = "";
  }, [path, goTo]);
  useEffect(() => setEdited(undefined), [mode, shown]);
  useEffect(() => {
    if (path) {
      show(relative(path));
    }
  }, [path]);
  useEffect(() => {
    if (openFolder === undefined) {
      return;
    }
    editQuery("");
    setFolder("");
    setSelected(undefined);
    if (openFolder) {
      show(openFolder, true);
      setExpanded((all) => [...new Set([...all, openFolder])]);
      scrollToRow(openFolder);
    }
  }, [openFolder]);
  useEffect(() => setFolded([]), [query, mode]);
  useEffect(() => setFailure(""), [query, shown]);
  // An editor arriving (its file read) takes the keys, but not from a shell: a restored one took them back.
  useLayoutEffect(() => {
    if (shown) {
      input.current!.focus();
    } else if (!document.activeElement?.closest(".xterm")) {
      view?.focus();
    }
  }, [shown, view]);
  const firstKey = results[0] && selectionOf(results[0]).key;
  useEffect(() => {
    if (results[0] && !inFile) {
      setSelected(selectionOf(results[0]));
    }
  }, [firstKey]);
  const foundNothing = !!query && !inFile && !run.running && results.length === 0;
  useEffect(() => {
    if (foundNothing) {
      setSelected(undefined);
    }
  }, [foundNothing]);
  // Before the paint, so a key right after the query steps from the new first match. An edit only re-finds the match
  // at the caret: the caret and the scroll stay.
  const searchedDoc = useRef(doc);
  useLayoutEffect(() => {
    const docChanged = searchedDoc.current !== doc;
    searchedDoc.current = doc;
    if (!inFile) {
      return;
    }
    const from = docChanged ? view!.state.selection.main.from : (placeBeforeSearch.current?.selection.main.from ?? 0);
    const index = Math.max(
      0,
      found.ranges.findIndex((range) => range.from >= from),
    );
    if (found.results[index]) {
      select(selectionOf(found.results[index]), !docChanged);
    }
  }, [found]);
  useEffect(() => view?.dispatch({ effects: setSearchPattern.of(pattern) }), [view, pattern]);

  const moveTo = (row?: HTMLElement | null) => {
    if (!row) {
      return;
    }
    select(rowSelection(row));
    row.scrollIntoView({ block: "nearest" });
  };
  const stepTo = (step: number) => {
    const all = [...rows.current!.querySelectorAll<HTMLElement>("[data-key]")];
    const index = all.findIndex((row) => row.dataset.key === selected?.key);
    moveTo(all[Math.min(Math.max(index + step, 0), all.length - 1)]);
  };
  /* ← closes an open folder, else goes to the folder the row is in; → opens a closed one, else goes into it. */
  const fold = (key: string, row: HTMLElement) => {
    const folderOpen = row.getAttribute("aria-expanded");
    if (folderOpen === (key === "ArrowLeft" ? "true" : "false")) {
      toggle(row.dataset.path!);
    } else if (key === "ArrowLeft") {
      const parent = listParents(row.dataset.path!).at(-1) ?? "";
      moveTo(rows.current!.querySelector<HTMLElement>(`[data-key="${CSS.escape(parent)}"]`));
    } else if (folderOpen) {
      stepTo(1);
    }
  };
  const cycle = (step: number) => {
    let index = searchModes.indexOf(mode);
    do {
      index = (index + step + searchModes.length) % searchModes.length;
    } while (index === IN_FILE && !view);
    setModeIndex(index);
  };
  const toggleOption = (option: keyof SearchOptions) => {
    setEdited(undefined);
    setOptions((all) => ({ ...all, [option]: !all[option] }));
  };
  const editQuery = (text: string) => {
    setEdited(undefined);
    setQuery(text);
  };
  // Rust reads the line back into the query and the mode's options; the last answer to the last line counts.
  const editing = useRef("");
  const editCommand = (line: string) => {
    editing.current = line;
    setEdited((previous) => ({ line, unsupported: previous?.unsupported ?? false }));
    void read_search_command_line(cwd, mode.tool!.command, splitCommandLine(line), folder).then((values) => {
      if (editing.current !== line) {
        return;
      }
      setEdited({ line, unsupported: !values });
      if (!values) {
        return;
      }
      setQuery(values.query);
      setOptions((all) => ({ ...all, ...Object.fromEntries(mode.options.map((option) => [option, values[option]])) }));
    });
  };
  // Into the shell shown in the terminal pane, a new one when there's none, without Enter: the user runs it there.
  const writeToShell = (text?: string) => {
    const panes = input.current!.closest(".panes");
    if (!text || !panes) {
      return;
    }
    const write = () => {
      const shell = panes.querySelector<HTMLElement>(".layer[data-shell]:not([hidden])");
      if (!shell?.dataset.shell) {
        return false;
      }
      void write_terminal(shell.dataset.shell, text);
      shell.querySelector("textarea")?.focus();
      return true;
    };
    if (write()) {
      return;
    }
    const observer = new MutationObserver(() => write() && observer.disconnect());
    observer.observe(panes, { subtree: true, childList: true, attributeFilter: ["data-shell", "hidden"] });
    setTimeout(() => observer.disconnect(), 10_000);
    onNewShell("");
  };
  const report = async (action: Promise<unknown>) => {
    setFailure("");
    try {
      await action;
    } catch (reason) {
      setFailure(String(reason));
    }
  };
  const create = async (parent: string, isFolder: boolean) => {
    const title = `New ${isFolder ? "folder" : "file"} in ${parent || "the project"}`;
    const name = (await askText(title, "", "Create"))?.trim();
    if (!name) {
      return;
    }
    const created = parent ? `${parent}/${name}` : name;
    await create_path(cwd, created, isFolder);
    if (isFolder) {
      show(created, true);
    } else {
      onOpen(`${cwd}/${created}`);
    }
  };
  // The open file, renamed itself or by its folder, stays open.
  const rename = async ({ path: from, folder: isFolder }: Selection) => {
    const parts = from.split("/");
    const name = (await askText(`Rename ${from}`, parts.at(-1), "Rename"))?.trim();
    if (!name || name === parts.at(-1)) {
      return;
    }
    const to = [...parts.slice(0, -1), name].join("/");
    const rebase = (old: string) => (`${old}/`.startsWith(`${from}/`) ? to + old.slice(from.length) : old);
    await rename_path(cwd, from, to);
    setExpanded((all) => all.map(rebase));
    if (rebase(openPath) === openPath) {
      show(to, isFolder);
    } else {
      onOpen(`${cwd}/${rebase(openPath)}`);
    }
  };
  const describeLoss = (deleted: string) => {
    const status = statuses.get(deleted);
    if (status === "U") {
      return "It's untracked: nothing can bring it back.";
    }
    if (status) {
      return "git brings back only what was committed or staged: the changes since are lost.";
    }
    return git(cwd, call_git_ls_files(deleted)).then(
      () => "git can bring it back.",
      () => "git doesn't keep it: nothing can bring it back.",
    );
  };
  const remove = async (deleted: string) => {
    const loss = await describeLoss(deleted);
    const question = (
      <>
        Delete <code>{deleted}</code>? {loss}
      </>
    );
    if (await ask("Delete the file", question)) {
      await delete_file(cwd, deleted);
    }
  };
  const openMenu = async (row: HTMLElement, x: number, y: number) => {
    const selection = rowSelection(row);
    const buttons =
      row.parentElement?.querySelectorAll<HTMLElement>(":scope > :is(.option, .module-toggle)[aria-pressed]") ?? [];
    select(selection);
    setMenuRow(selection);
    setMenuToggles(
      Array.from(buttons, (button) => ({
        label: `${button.ariaPressed === "true" ? "✓ " : ""}${button.ariaLabel}`,
        action: () => button.click(),
      })),
    );
    await undefined; // the row's items are rendered: the menu is placed by its size
    placeMenu(menu.current!, x, y);
  };
  const searchFolder = (folderPath: string) => {
    setFolder(folderPath);
    setEdited(undefined);
    if (mode === searchModes[IN_FILE]) {
      setModeIndex(FILES);
    }
    input.current!.focus();
  };
  const createBySelection = () => {
    const parent = selected?.folder ? selected.path : listParents(selected?.path ?? "").at(-1);
    void report(create(parent ?? folder, false));
  };
  const hideable: Hideable[] =
    modules.workspaces.length > 0 ? ["git-ignored", "outside active modules"] : ["git-ignored"];
  // The tree's own keys, with Alt; none while its button isn't shown.
  const treeActions: Record<string, (() => void) | undefined> = {
    KeyO: treeShown && openPath ? showOpenFile : undefined,
    KeyA: shown && !inFile ? collapseAll : undefined,
    KeyN: treeShown ? createBySelection : undefined,
    KeyG: treeShown ? () => void toggleHidden("git-ignored") : undefined,
    KeyI: treeShown && hideable.length > 1 ? () => void toggleHidden("outside active modules") : undefined,
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const selectedRow = rows.current?.querySelector<HTMLElement>(`[aria-current="true"]`);
    const menuKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
    const page = Math.max(1, Math.floor((rows.current?.clientHeight ?? 0) / 24) - 1);
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
    if (!query) {
      Object.assign(steps, { Home: Number.NEGATIVE_INFINITY, End: Number.POSITIVE_INFINITY });
    }
    const step = steps[event.key];
    const treeAction = event.altKey ? treeActions[event.code] : undefined;
    const option = event.altKey ? optionButtons.find(([, , , key]) => event.code === `Key${key}`)?.[0] : undefined;
    if (event.key === "Tab") {
      cycle(event.shiftKey ? -1 : 1);
    } else if (event.key === "Enter" && commandKey(event)) {
      writeToShell(command);
    } else if (event.key === "Escape") {
      cancel();
    } else if (!shown) {
      return;
    } else if (menuKey && selectedRow) {
      const { left, bottom } = selectedRow.getBoundingClientRect();
      void openMenu(selectedRow, left, bottom).then(() => menu.current!.querySelector("button")?.focus());
    } else if (step) {
      stepTo(step);
    } else if (event.key === "Enter" && inFile) {
      setSearching(false);
    } else if (event.key === "Enter" && selected && selectedRow) {
      if (selected.folder) {
        toggle(selected.path);
      } else {
        openRow(selected);
      }
    } else if (["ArrowLeft", "ArrowRight"].includes(event.key) && selectedRow && !query) {
      fold(event.key, selectedRow);
    } else if (treeAction) {
      treeAction();
    } else if (option && mode.options.includes(option) && (option !== "allModules" || hasInactive)) {
      toggleOption(option);
    } else {
      return;
    }
    event.preventDefault();
  };

  const toggleSearched = (folderPath: string) =>
    set_searched(cwd, folderPath, !searched.includes(folderPath)).then(() =>
      setSearched((all) => toggleItem(all, folderPath)),
    );
  const tree = {
    cwd,
    hidden: hidden.filter((kind) => hideable.includes(kind)),
    openPath,
    expanded,
    folded,
    selected: selected?.key,
    select,
    toggle,
    onOpen: openRow,
    searched,
    toggleSearched,
    modules,
    statuses,
    folderStatuses: useMemo(() => folderStatuses(statuses), [statuses]),
    openMenu,
  };
  const describeNone = () => {
    if (!inFile) {
      return run.running ? "Searching…" : "No results";
    }
    return pattern ? "No results" : "Invalid regex";
  };
  const describeCount = () => {
    if (!query || (!inFile && (!toolQuery || (run.errors.length > 0 && !results.length)))) {
      return undefined;
    }
    if (!results.length) {
      return describeNone();
    }
    const total = `${results.length}${results.length === RESULTS_KEPT ? "+" : ""}`;
    if (!inFile) {
      return `${total} ${results.length === 1 ? "result" : "results"}`;
    }
    const selectedIndex = results.findIndex((result) => selectionOf(result).key === selected?.key);
    return `${selectedIndex + 1} / ${total}`;
  };
  const count = describeCount();
  const renderTreeButton = (name: string, key: string, icon: ComponentChildren) =>
    treeActions[`Key${key}`] && (
      <button
        tabIndex={-1}
        aria-label={name}
        title={`${name} (Alt+${key})`}
        onMouseDown={keepFocus}
        onClick={treeActions[`Key${key}`]}
      >
        {icon}
      </button>
    );
  const renderResults = () => {
    if (mode.tool && missing.length > 0 && query) {
      return <MissingPrograms tool={mode.tool} missing={missing} />;
    }
    if (inFile) {
      return results.map((result) => (
        <LineRow key={`${result.line}:${result.column}`} result={result} depth={0} tree={tree} />
      ));
    }
    if (query) {
      return <MatchTree folder={matchedTree(results)} path="" depth={0} tree={tree} />;
    }
    return <FolderRows key={folder} path={folder} depth={0} tree={tree} ignored={false} />;
  };
  return (
    <div
      class={`layer search-pane${inFile ? " in-file" : ""}${previewHeight === null ? "" : " sized"}`}
      style={previewHeight === null ? undefined : { "--preview-height": `${previewHeight}px` }}
    >
      <div class="layer" hidden={shown && !inFile} onFocusIn={() => setSearching(false)}>
        {children}
      </div>
      {/* Keyed: unkeyed, Preact misplaces the results' wrapper when the Preview gives way to the div. */}
      {shown &&
        !inFile &&
        (selected && !selected.folder ? (
          <Preview
            key="file"
            cwd={cwd}
            path={`${cwd}/${selected.path}`}
            at={selected.at}
            pattern={pattern}
            onOpen={() => openRow(selected)}
          />
        ) : (
          <div key="folder" class="preview" />
        ))}
      {shown && !inFile && (
        <div class="search-split" title="Drag to size the preview" onPointerDown={dragHeight(setPreviewHeight)} />
      )}
      <div class={searching && path ? "search-results over-terminal" : "search-results"}>
        {shown && (failure || error) && (
          <p class="section-note problem" role="alert">
            {failure || error}
          </p>
        )}
        {shown && (
          <section class="search-tree" ref={rows}>
            {treeShown && <WorkspaceLines {...modules} />}
            <div id={rowId(cwd, "")} role="tree" aria-label="Results">
              {renderResults()}
            </div>
            {count && !results.length && (
              <p class="section-note">
                {count}
                {folder && !inFile && ` in ${folder}`}
              </p>
            )}
            {query && results.length === RESULTS_KEPT && (
              <p class="section-note">The first {RESULTS_KEPT} only: narrow the search for the rest.</p>
            )}
            {run.errors.length > 0 && <pre class="errors">{run.errors.join("\n")}</pre>}
          </section>
        )}
        {shown && !inFile && (
          <div class="tree-toolbar">
            {treeShown && (
              <fieldset class="tree-filters" aria-label="Hide" onMouseDown={keepFocus}>
                Hide
                {hideable.map((kind) => (
                  <label key={kind} title={hideTitles[kind]}>
                    <input
                      type="checkbox"
                      tabIndex={-1}
                      checked={hidden.includes(kind)}
                      onChange={() => void toggleHidden(kind)}
                    />
                    {kind}
                  </label>
                ))}
              </fieldset>
            )}
            {renderTreeButton("New file", "N", newFileIcon)}
            {renderTreeButton("Show the open file in the tree", "O", openFileIcon)}
            {renderTreeButton("Collapse all folders", "A", collapseAllIcon)}
          </div>
        )}
        <TreeMenu
          popover={menu}
          cwd={cwd}
          row={menuRow}
          onOpen={openRow}
          onSearchFolder={searchFolder}
          onHistory={(historyPath) => writeToShell(`git log --follow -- ${quoteForPowerShell(historyPath)}`)}
          onCreate={(parent, isFolder) => void report(create(parent, isFolder))}
          onRename={(row) => void report(rename(row))}
          onDelete={(deleted) => void report(remove(deleted))}
          onTerminal={onNewShell}
          toggles={menuToggles}
        />
        <SearchBar
          mode={mode}
          hasFile={!!view}
          onPath={onPath}
          query={query}
          options={options}
          hasInactive={hasInactive}
          folder={folder}
          count={count}
          open={shown}
          treeId={rowId(cwd, "")}
          selectedId={shown && selected ? rowId(cwd, selected.key) : undefined}
          command={command}
          unsupported={!!edited?.unsupported}
          input={input}
          onQuery={editQuery}
          onCommand={editCommand}
          onKeyDown={onKeyDown}
          onFocus={start}
          onMode={setModeIndex}
          onOption={toggleOption}
          onClearFolder={() => setFolder("")}
        />
      </div>
    </div>
  );
}
