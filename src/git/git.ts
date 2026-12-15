/* Git's machine output → what the Context drawer and the editor's change bars show. Pure, so `npm test` runs it in Node. */
import type { Event } from "../ipc/runner";

export const RUN_LINES_KEPT = 2000;
const RUNS_KEPT = 1000;
const ALL_RUNS_LINES_KEPT = 50_000;

/** `run` one at a time: calls while it runs make a single run more after it, however many came. */
export function coalesce(run: () => Promise<unknown>) {
  let state: "idle" | "running" | "again" = "idle";
  const call = () => {
    if (state !== "idle") {
      state = "again";
      return;
    }
    state = "running";
    void run().finally(() => {
      const again = state === "again";
      state = "idle";
      if (again) call();
    });
  };
  return call;
}

/** A finished run's events (the exit is last) → its last lines, led by a line saying how many went. */
export function trimRunOutput(events: Event[]) {
  const dropped = events.length - 1 - RUN_LINES_KEPT;
  if (dropped > 0) events.splice(0, dropped, { kind: "stderr", line: `… ${dropped} earlier lines dropped` });
}

/** Drops the oldest runs beyond the run and total line limits. */
export function forgetOldRuns(runs: { events: unknown[] }[]) {
  let kept = 0;
  let lines = 0;
  for (const run of runs.toReversed()) {
    lines += run.events.length;
    if (kept === RUNS_KEPT || lines > ALL_RUNS_LINES_KEPT) break;
    kept++;
  }
  runs.splice(0, runs.length - kept);
}

type Hunk = { oldStart: number; oldCount: number; newStart: number; newCount: number };
const readHunks = (diff: string[]): Hunk[] =>
  diff.flatMap((line) => {
    const [, oldStart, oldCount = "1", newStart, newCount = "1"] =
      /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line) ?? [];
    return oldStart && newStart
      ? [
          {
            oldStart: Number(oldStart),
            oldCount: Number(oldCount),
            newStart: Number(newStart),
            newCount: Number(newCount),
          },
        ]
      : [];
  });

/** `git diff --unified=0` lines → the new file's changed lines, 1-based `[first, last]` per hunk. A pure deletion has none. */
export function changedLines(diff: string[]): [first: number, last: number][] {
  return readHunks(diff).flatMap(({ newStart, newCount }) => (newCount ? [[newStart, newStart + newCount - 1]] : []));
}

/** The change bars' lines in the worktree: `local`, the uncommitted diff's; `branch`, the branch diff's (numbered in
    HEAD) moved along by the local edits, a line changed in both only in `local`. */
export function changeBarLines(branchDiff: string[], localDiff: string[]) {
  const expand = (ranges: [number, number][]) =>
    ranges.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i));
  const hunks = readHunks(localDiff);
  const branch = expand(changedLines(branchDiff)).flatMap((line) => {
    let shift = 0;
    for (const { oldStart, oldCount, newCount } of hunks) {
      const last = oldStart + Math.max(oldCount, 1) - 1;
      if (oldCount && oldStart <= line && line <= last) return [];
      if (last < line) shift += newCount - oldCount;
    }
    return [line + shift];
  });
  return { branch, local: expand(changedLines(localDiff)) };
}

/** One file in Staged or Changes. `status`: git's letter (M, A, D, T), U for untracked; counts absent for binary or untracked. */
export type Change = { status: string; path: string; added?: number; deleted?: number };
/** The lists hold at most what Rust sent; `total` counts every entry: in each list, and the files in either. */
export type Status = {
  branch: string;
  staged: Change[];
  changes: Change[];
  total: { staged: number; changes: number; files: number };
};

/** Each changed path's letter, its staged one over its unstaged one ("AM" is A); a rename under its new path. */
export const statusByPath = (status: Status) =>
  new Map([...status.changes, ...status.staged].map((c) => [c.path.split(" -> ").at(-1)!, c.status]));

export type Commit = { hash: string; author: string; time: number; subject: string };
/** Reads `git log --format=%H%x00%an%x00%at%x00%s --name-only` lines, newest first: the first commit touching an entry
    (a path, or a folder holding it) is its last. `done` once every entry has one. */
export function lastCommitReader(entries: string[]) {
  const commits = new Map<string, Commit>();
  let current: Commit | undefined;
  return {
    commits,
    done: () => commits.size === entries.length,
    read(line: string) {
      if (line.includes("\0")) {
        const [hash = "", author = "", seconds = "", ...subject] = line.split("\0");
        current = { hash, author, time: Number(seconds) * 1000, subject: subject.join("\0") };
        return;
      }
      for (const entry of entries)
        if (current && !commits.has(entry) && (line === entry || line.startsWith(`${entry}/`)))
          commits.set(entry, current);
    },
  };
}

const timeUnits: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31536000],
  ["month", 2592000],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];
/** "3 days ago", "yesterday", "now". */
export function relativeTime(time: number, now = Date.now()) {
  const seconds = Math.round((time - now) / 1000);
  const [unit, size] = timeUnits.find(([, size]) => Math.abs(seconds) >= size) ?? timeUnits.at(-1)!;
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(Math.trunc(seconds / size), unit);
}

export type Stash = { hash: string; age: string; message: string };
/** `git stash list --format=%H%x09%cr%x09%gs` lines; the message last, so a tab in it stays. */
export const parseStashes = (lines: string[]): Stash[] =>
  lines.map((line) => {
    const [hash = "", age = "", ...message] = line.split("\t");
    return { hash, age, message: message.join("\t") };
  });

/** `track`: "ahead 1, behind 2", "gone" or "" (none or in step). */
export type Branch = { name: string; current: boolean; remote: boolean; track: string };
/** `git branch --all --format=%(HEAD)%09%(refname)%09%(upstream:track,nobracket)` lines; a remote's HEAD and a detached HEAD are left out. */
export const parseBranches = (lines: string[]): Branch[] =>
  lines.flatMap((line) => {
    const [head = "", ref = "", track = ""] = line.split("\t");
    const [, kind, name = ""] = /^refs\/(heads|remotes)\/(.*)/.exec(ref) ?? [];
    return kind && !name.endsWith("/HEAD") ? [{ name, current: head === "*", remote: kind === "remotes", track }] : [];
  });

/** `branch`: without `refs/heads/`, null when detached. */
export type Worktree = { path: string; head: string; branch: string | null };
/** `git worktree list --porcelain` lines: `worktree <path>` opens each, `HEAD <hash>` and `branch <ref>` follow. A bare
    one (no checkout) or a prunable one (its folder gone) is left out: neither can be opened. */
export function parseWorktrees(lines: string[]): Worktree[] {
  const worktrees: Worktree[] = [];
  for (const line of lines) {
    const [key = "", value = ""] = line.split(/ (.*)/);
    switch (key) {
      case "worktree":
        worktrees.push({ path: value, head: "", branch: null });
        break;
      case "HEAD":
        worktrees.at(-1)!.head = value;
        break;
      case "branch":
        worktrees.at(-1)!.branch = value.replace(/^refs\/heads\//, "");
        break;
      case "bare":
      case "prunable":
        worktrees.pop();
    }
  }
  return worktrees;
}

/** A folder of changes: `name` is its path below its parent; a folder holding only one folder merges into it ("src/ui"). */
export type ChangeFolder = { name: string; path: string; folders: ChangeFolder[]; changes: Change[] };

/** Changes → their folder tree, from the root (`name` and `path` ""): folders by name, files in git's order. */
export function changeTree(changes: Change[], path = "", name = ""): ChangeFolder {
  const prefix = path && `${path}/`;
  const below = (change: Change) => change.path.slice(prefix.length);
  const names = [
    ...new Set(
      changes
        .map(below)
        .filter((rest) => rest.includes("/"))
        .map((rest) => rest.split("/")[0]!),
    ),
  ];
  const folders = names.sort().map((child) =>
    changeTree(
      changes.filter((change) => below(change).startsWith(`${child}/`)),
      prefix + child,
      child,
    ),
  );
  const own = changes.filter((change) => !below(change).includes("/"));
  return name && own.length === 0 && folders.length === 1
    ? { ...folders[0]!, name: `${name}/${folders[0]!.name}` }
    : { name, path, folders, changes: own };
}

const escapes: Record<string, string> = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r" };
/** A path as git writes it: in C quotes when it holds a space, a quote, a backslash or a control character. */
const unquotePath = (path: string) =>
  path.startsWith('"')
    ? path
        .slice(1, -1)
        .replace(/\\([0-7]{3}|.)/g, (_, c: string) =>
          c.length === 3 ? String.fromCharCode(Number.parseInt(c, 8)) : (escapes[c] ?? c),
        )
    : path;

/** `git diff --numstat` lines (`added<TAB>deleted<TAB>path`, `-` for binary) by path. */
function countsByPath(numstat: string[]) {
  return new Map(
    numstat.map((line) => {
      const [added, deleted, path] = line.split("\t");
      return [unquotePath(path!), added === "-" ? {} : { added: Number(added), deleted: Number(deleted) }];
    }),
  );
}

/** `status`: `git status --porcelain=v1 --branch --no-renames` lines, the entries cut off at a limit by Rust (git.rs
    `cap_status`) with a last line of what it saw; `staged` / `unstaged`: `git diff [--cached] --numstat`. */
export function parseStatus(status: string[], staged: string[], unstaged: string[]): Status {
  const [head = "", ...lines] = status;
  const seen = /^## (\d+) staged, (\d+) changes, (\d+) files$/.exec(lines.at(-1) ?? "");
  const entries = seen ? lines.slice(0, -1) : lines;
  const [stagedCounts, unstagedCounts] = [countsByPath(staged), countsByPath(unstaged)];
  const change = (status: string, entry: string, counts: Map<string, object>) => {
    const path = unquotePath(entry.slice(3));
    return { status, path, ...counts.get(path) };
  };
  const result = {
    branch: head
      .slice(3)
      .replace(/^No commits yet on /, "")
      .split("...")[0]!,
    staged: entries.filter((e) => !" ?".includes(e[0]!)).map((e) => change(e[0]!, e, stagedCounts)),
    changes: entries.filter((e) => e[1] !== " ").map((e) => change(e[0] === "?" ? "U" : e[1]!, e, unstagedCounts)),
  };
  const total = seen
    ? { staged: Number(seen[1]), changes: Number(seen[2]), files: Number(seen[3]) }
    : { staged: result.staged.length, changes: result.changes.length, files: entries.length };
  return { ...result, total };
}
