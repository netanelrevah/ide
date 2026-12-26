/* The search pane's tree: the project's folders as they are on disk, or a search's results as a tree (folder › file ›
   match line), the order they came in kept. The bar keeps the focus and the keys: a row only tells it what it is
   (`data-*`), the bar reads the rows from the DOM to step through them. */
import { Fragment, type ComponentChildren, type JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { icon, indent } from "../context/section";
import type { At } from "../editor/editor";
import { type Commit, relativeTime } from "../git/git";
import { git } from "../git/git-output";
import { type DirEntry, list_dir } from "../ipc/files";
import { call_git_check_ignore } from "../ipc/git";
import { onFilesChanged, onIgnoreChanged } from "../ipc/watcher";
import { techOfFile, TechIcon } from "../shell-icon";
import { useLastCommits } from "./last-commits";
import { countInside, type Modules, ModuleToggle, moduleToggles } from "./modules";

/** A file, or a line in it: `line` and `column` from 1, `marks` the matched ranges of `text`. */
export type Result = { path: string; line?: number; column?: number; text?: string; marks?: [number, number][] };

/** A row: `path` relative to the project, "/"-separated; `key` the path, or the match's place in it. */
export type Selection = { key: string; path: string; folder: boolean; at?: At };

export const selectionOf = ({ path, line, column, marks }: Result): Selection =>
  line === undefined
    ? { key: path, path, folder: false }
    : {
        key: `${path}:${line}:${column}`,
        path,
        folder: false,
        at: { line, column: column!, length: marks![0]![1] - marks![0]![0] },
      };

/* What a row element stands for, as `Row` wrote it. */
export const rowSelection = (row: HTMLElement): Selection => ({
  key: row.dataset.key!,
  path: row.dataset.path!,
  folder: row.hasAttribute("aria-expanded"),
  at: row.dataset.at ? JSON.parse(row.dataset.at) : undefined,
});

const folderIcon = icon("M1.5 3.5h4.5l1.5 1.5h7v8.5h-13z");
const eye = "M1.5 8s2.5-4.5 6.5-4.5 6.5 4.5 6.5 4.5-2.5 4.5-6.5 4.5S1.5 8 1.5 8zM8 6a2 2 0 1 1 0 4a2 2 0 1 1 0-4z";
const [searchedIcon, notSearchedIcon] = [icon(eye), icon(`${eye}M2.5 2.5l11 11`)];
const plainFileIcon = icon("M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3");

function FileTypeIcon({ name }: { name: string }) {
  const tech = techOfFile(name);
  return tech ? <TechIcon name={tech} /> : plainFileIcon;
}

export type Tree = {
  cwd: string;
  expanded: string[];
  selected?: string;
  select: (selection: Selection) => void;
  toggle: (path: string) => void;
  onOpen: (selection: Selection) => void;
  /** The git-ignored folders searched anyway (files.rs `searched`); `toggleSearched` adds or drops one. */
  searched: string[];
  toggleSearched: (folder: string) => void;
  modules: Modules;
  /** Each changed path's git status letter (git.ts `statusByPath`). */
  statuses: Map<string, string>;
  /** Each folder holding a change's status letter (git.ts `folderStatuses`). */
  folderStatuses: Map<string, string>;
  /** The row's menu opens at the pointer's place. */
  openMenu: (row: HTMLElement, x: number, y: number) => void;
};

/* A file's git status letter; a folder holding changes shows as modified. */
const statusOf = (tree: Tree, path: string, folder: boolean) =>
  (folder ? tree.folderStatuses : tree.statuses).get(path);

const isSearched = (tree: Tree, path: string) => tree.searched.some((f) => path === f || path.startsWith(`${f}/`));

type RowProps = {
  row: Selection;
  depth: number;
  expanded?: boolean;
  ignored?: boolean;
  /** Its git status letter, which colours it (search.css). */
  status?: string;
  tree: Tree;
  children: ComponentChildren;
};

function Row({ row, depth, expanded = false, ignored = false, status, tree, children }: RowProps) {
  return (
    <button
      class={ignored ? "section-row ignored" : "section-row"}
      data-status={status}
      data-key={row.key}
      data-path={row.path}
      data-at={row.at && JSON.stringify(row.at)}
      tabIndex={-1}
      aria-current={row.key === tree.selected}
      aria-expanded={row.folder ? expanded : undefined}
      style={indent(depth)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        tree.select(row);
        if (row.folder) tree.toggle(row.path);
      }}
      onDblClick={() => row.folder || tree.onOpen(row)}
      onContextMenu={(event) => {
        event.preventDefault();
        tree.openMenu(event.currentTarget, event.clientX, event.clientY);
      }}
    >
      <span class="twisty">{row.folder && (expanded ? "▾" : "▸")}</span>
      {children}
    </button>
  );
}

/* Dim, after the name: what changed it last, or when a changed one was modified. */
function Details({ modified, commit }: { modified?: number; commit?: Commit }) {
  if (modified !== undefined) return <span class="details">modified {relativeTime(modified)}</span>;
  if (!commit) return null;
  const title = `${commit.hash}\n${commit.subject}\n${commit.author}\n${new Date(commit.time).toLocaleString()}`;
  return (
    <span class="details" title={title}>
      {commit.author} · {relativeTime(commit.time)}
    </span>
  );
}

type PathRowProps = Omit<RowProps, "row" | "children" | "status"> & {
  path: string;
  folder: boolean;
  modified?: number;
  commit?: Commit;
};

function PathRow({ path, folder, modified, commit, ...props }: PathRowProps) {
  const name = path.split("/").at(-1)!;
  const status = statusOf(props.tree, path, folder);
  const moduleCount = folder && !props.expanded && countInside(props.tree.modules, path);
  return (
    <Row row={{ key: path, path, folder }} status={status} {...props}>
      {folder ? folderIcon : <FileTypeIcon name={name} />}
      <span class="name">{name}</span>
      {moduleCount && (
        <span class="module-count" title="Active modules inside">
          {moduleCount}
        </span>
      )}
      {status && !folder ? <Details modified={modified} /> : <Details commit={commit} />}
    </Row>
  );
}

/* `text` with its `marks` highlighted. */
export function Marked({ text, marks }: { text: string; marks: [number, number][] }) {
  const parts: (string | JSX.Element)[] = [];
  let at = 0;
  for (const [start, end] of marks) {
    parts.push(text.slice(at, start), <mark key={start}>{text.slice(start, end)}</mark>);
    at = end;
  }
  return (
    <span class="text">
      {parts}
      {text.slice(at)}
    </span>
  );
}

/** A match's line: its number, then the line with the match marked. */
export function LineRow({ result, depth, tree }: { result: Result; depth: number; tree: Tree }) {
  return (
    <Row row={selectionOf(result)} depth={depth} tree={tree}>
      <span class="line-number">{result.line}</span>
      <Marked text={result.text!} marks={result.marks!} />
    </Row>
  );
}

/* A folder's entries, listed when it shows, when they change and when its ignore rules do. Git-ignored ones are
   dimmed; inside an ignored folder everything is, without asking git. An ignored folder's toggle (the bar's "Aa"
   look, an eye after its name, unpressed shown on hover) has the search look into it: it and what it holds lose the dimming. */
export function Folder({ path, depth, tree, ignored }: { path: string; depth: number; tree: Tree; ignored: boolean }) {
  const [entries, setEntries] = useState<DirEntry[] | string>();
  const [ignoredPaths, setIgnoredPaths] = useState<Set<string>>();
  // A folder goes to check-ignore with its "/": patterns like `target/` match only folders.
  const gitPath = (name: string, folder: boolean) => `${path ? `${path}/` : ""}${name}${folder ? "/" : ""}`;
  const committed =
    ignoredPaths && typeof entries === "object"
      ? entries.flatMap(([name, folder]) => {
          const child = path ? `${path}/${name}` : name;
          return name === ".git" || ignoredPaths.has(gitPath(name, folder)) || (!folder && tree.statuses.has(child))
            ? []
            : [child];
        })
      : [];
  const commits = useLastCommits(tree.cwd, path, ignored ? [] : committed);
  useEffect(() => {
    const list = () =>
      list_dir(tree.cwd, path).then(
        (entries) => {
          setEntries(entries);
          if (ignored || entries.length === 0) return;
          // Exits 1 when none is ignored, 128 outside a repository: both mean none.
          git(tree.cwd, call_git_check_ignore(entries.map(([name, folder]) => gitPath(name, folder)))).then(
            (lines) => setIgnoredPaths(new Set(lines)),
            () => setIgnoredPaths(new Set()),
          );
        },
        (e) => setEntries(String(e)),
      );
    list();
    const stops = [onFilesChanged(tree.cwd, path, list), onIgnoreChanged(tree.cwd, path, list)];
    return () => {
      for (const stop of stops) stop();
    };
  }, [tree.cwd, path, ignored]);
  if (typeof entries === "string") return <p class="section-note">{entries}</p>;
  return (
    <>
      {entries?.map(([name, folder, modified]) => {
        const child = path ? `${path}/${name}` : name,
          expanded = tree.expanded.includes(child),
          ownIgnored = !ignored && !!ignoredPaths?.has(gitPath(name, folder)),
          childIgnored = ignored || ownIgnored;
        const row = (
          <PathRow
            path={child}
            folder={folder}
            modified={modified}
            commit={commits.get(child)}
            expanded={expanded}
            depth={depth}
            ignored={childIgnored && !isSearched(tree, child)}
            tree={tree}
          />
        );
        const toggles = folder ? moduleToggles(tree.modules, child) : [];
        return (
          <Fragment key={name}>
            {folder && ownIgnored ? (
              <div class="ignored-folder">
                {row}
                <button
                  class="option"
                  tabIndex={-1}
                  aria-label={`Search in ${name}`}
                  title="Git ignores it: search in it anyway"
                  aria-pressed={tree.searched.includes(child)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => tree.toggleSearched(child)}
                >
                  {tree.searched.includes(child) ? searchedIcon : notSearchedIcon}
                </button>
              </div>
            ) : toggles.length > 0 ? (
              <div class="module-folder">
                {row}
                {toggles.map((toggle) => (
                  <ModuleToggle key={toggle.kind} folder={child} {...toggle} />
                ))}
              </div>
            ) : (
              row
            )}
            {expanded && <Folder path={child} depth={depth + 1} tree={tree} ignored={childIgnored} />}
          </Fragment>
        );
      })}
    </>
  );
}

/** Folder name → what it holds, a file name → its match lines (none for a file found by name); a Map keeps the
    results' order. */
type Matched = Map<string, Matched | Result[]>;

export function matchedTree(results: Result[]) {
  const root: Matched = new Map();
  for (const result of results) {
    const parts = result.path.split("/");
    let folder = root;
    for (const name of parts.slice(0, -1)) {
      if (!folder.has(name)) folder.set(name, new Map());
      folder = folder.get(name) as Matched;
    }
    const lines = (folder.get(parts.at(-1)!) as Result[] | undefined) ?? [];
    if (result.line !== undefined) lines.push(result);
    folder.set(parts.at(-1)!, lines);
  }
  return root;
}

export function Matches({ folder, path, depth, tree }: { folder: Matched; path: string; depth: number; tree: Tree }) {
  return (
    <>
      {[...folder].map(([name, children]) => {
        const child = path ? `${path}/${name}` : name;
        return (
          <Fragment key={name}>
            <PathRow path={child} folder={children instanceof Map} expanded depth={depth} tree={tree} />
            {children instanceof Map ? (
              <Matches folder={children} path={child} depth={depth + 1} tree={tree} />
            ) : (
              children.map((result) => (
                <LineRow key={`${result.line}:${result.column}`} result={result} depth={depth + 1} tree={tree} />
              ))
            )}
          </Fragment>
        );
      })}
    </>
  );
}
