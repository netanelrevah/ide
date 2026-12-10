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

/** `git diff --unified=0` lines → the new file's changed lines, 1-based `[first, last]` per hunk. A pure deletion has none. */
export function changedLines(diff: string[]): [first: number, last: number][] {
  return diff.flatMap((line) => {
    const [, start, count = "1"] = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line) ?? [];
    return start && count !== "0" ? [[Number(start), Number(start) + Number(count) - 1]] : [];
  });
}

/** One file in Staged or Changes. `status`: git's letter (M, A, D, T), U for untracked; counts absent for binary or untracked. */
export type Change = { status: string; path: string; added?: number; deleted?: number };
export type Status = { branch: string; staged: Change[]; changes: Change[] };

/** Each changed path's letter, its staged one over its unstaged one ("AM" is A); a rename under its new path. */
export const statusByPath = (status: Status) =>
  new Map([...status.changes, ...status.staged].map((c) => [c.path.split(" -> ").at(-1)!, c.status]));

export type Stash = { hash: string; age: string; message: string };
/** `git stash list --format=%H%x09%cr%x09%gs` lines; the message last, so a tab in it stays. */
export const parseStashes = (lines: string[]): Stash[] =>
  lines.map((line) => {
    const [hash = "", age = "", ...message] = line.split("\t");
    return { hash, age, message: message.join("\t") };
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

/** `status`: `git status --porcelain=v1 --branch --no-renames` lines; `staged` / `unstaged`: `git diff [--cached] --numstat`. */
export function parseStatus(status: string[], staged: string[], unstaged: string[]): Status {
  const [head = "", ...entries] = status;
  const [stagedCounts, unstagedCounts] = [countsByPath(staged), countsByPath(unstaged)];
  const change = (status: string, entry: string, counts: Map<string, object>) => {
    const path = unquotePath(entry.slice(3));
    return { status, path, ...counts.get(path) };
  };
  return {
    branch: head
      .slice(3)
      .replace(/^No commits yet on /, "")
      .split("...")[0]!,
    staged: entries.filter((e) => !" ?".includes(e[0]!)).map((e) => change(e[0]!, e, stagedCounts)),
    changes: entries.filter((e) => e[1] !== " ").map((e) => change(e[0] === "?" ? "U" : e[1]!, e, unstagedCounts)),
  };
}
