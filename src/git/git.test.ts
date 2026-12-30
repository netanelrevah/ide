import assert from "node:assert/strict";
import { test } from "node:test";
import type { Event } from "../ipc/runner.ts";
import {
  changeBarLines,
  changedLines,
  changeTree,
  coalesce,
  explainGhError,
  folderStatuses,
  forgetOldRuns,
  lastCommitReader,
  parseBranches,
  parseComparison,
  parseStatus,
  parseWorktrees,
  relativeTime,
  trimRunOutput,
} from "./git.ts";

test("a folder is modified when any changed path is under it, whatever the path's own status", () => {
  const statuses = new Map([
    ["a/b/c.ts", "A"],
    ["a/d.ts", "D"],
    ["e.ts", "U"],
    ["ab/f.ts", "M"],
  ]);
  const paths = ["a", "a/b", "ab", "e.ts", "a/b/c.ts", "x", "a/d.ts/y"];
  const perRow = (folder: string) =>
    [...statuses.keys()].some((changed) => changed.startsWith(`${folder}/`)) ? "M" : undefined;
  const byFolder = folderStatuses(statuses);
  for (const path of paths) {
    assert.equal(byFolder.get(path), perRow(path), path);
  }
  assert.deepEqual([...byFolder.keys()].sort(), ["a", "a/b", "ab"]);
});

test("an entry's last commit is the first one touching it or what it holds", () => {
  const reader = lastCommitReader(["src", "a.txt"]);
  for (const line of [
    "h2\x00Ann\x00200\x00fix: x",
    "",
    "src/b.ts",
    "src/c.ts",
    "h1\x00Bob\x00100\x00add",
    "",
    "a.txt",
  ]) {
    assert.equal(reader.done(), false);
    reader.read(line);
  }
  assert.equal(reader.done(), true);
  assert.deepEqual(reader.commits.get("src"), { hash: "h2", author: "Ann", time: 200000, subject: "fix: x" });
  assert.equal(reader.commits.get("a.txt")?.hash, "h1");
});

test("a time reads as how long ago it was", () => {
  assert.equal(relativeTime(0, 3 * 86400 * 1000), "3 days ago");
  assert.equal(relativeTime(0, 86400 * 1000), "yesterday");
  assert.equal(relativeTime(5000, 5000), "now");
});

test("calls while a run is going make one run more after it", async () => {
  const finishes: (() => void)[] = [];
  const refresh = coalesce(() => new Promise<void>((resolve) => finishes.push(resolve)));
  refresh();
  refresh();
  refresh();
  assert.equal(finishes.length, 1);
  finishes[0]!();
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(finishes.length, 2);
  finishes[1]!();
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(finishes.length, 2);
});

test("a long run keeps its last lines and its exit, a short one is untouched", () => {
  const exit: Event = { kind: "exit", code: 0 };
  const output = (count: number): Event[] => [
    ...Array.from({ length: count }, (_, line): Event => ({ kind: "stdout", line: `${line}` })),
    exit,
  ];
  const long = output(2003);
  trimRunOutput(long);
  assert.deepEqual(long.slice(0, 2), [
    { kind: "stderr", line: "… 3 earlier lines dropped" },
    { kind: "stdout", line: "3" },
  ]);
  assert.equal(long.length, 2002);
  assert.deepEqual(long.at(-1), exit);
  const short = output(2000);
  trimRunOutput(short);
  assert.deepEqual(short, output(2000));
});

test("old runs go beyond the run limit and beyond the total line limit", () => {
  const runsOf = (count: number, lines: number) =>
    Array.from({ length: count }, () => ({ events: Array(lines).fill(0) }));
  const many = runsOf(1002, 1);
  const newest = many.at(-1);
  forgetOldRuns(many);
  assert.equal(many.length, 1000);
  assert.equal(many.at(-1), newest);
  const heavy = runsOf(30, 2000);
  forgetOldRuns(heavy);
  assert.equal(heavy.length, 25);
});

test("changed lines per hunk: modified, added one, deleted", () => {
  const diff = [
    "diff --git a/x b/x",
    "--- a/x",
    "+++ b/x",
    "@@ -3,2 +3,3 @@ fn main",
    "-a",
    "+b",
    "@@ -10 +11 @@",
    "@@ -20,4 +19,0 @@",
  ];
  assert.deepEqual(changedLines(diff), [
    [3, 5],
    [11, 11],
  ]);
});

test("branch bars move along by the local edits, a line changed in both is local", () => {
  const { branch, local } = changeBarLines(
    ["@@ -1 +1 @@", "@@ -5,2 +5,2 @@", "@@ -9 +9 @@"],
    ["@@ -0,0 +1,2 @@", "@@ -6 +8 @@", "@@ -20,3 +21,0 @@"],
  );
  assert.deepEqual(local, [1, 2, 8]);
  assert.deepEqual(branch, [3, 7, 11]);
});

test("splits conflicts, staged and unstaged with their counts", () => {
  const status = [
    "## main...origin/main [ahead 1]",
    "UU src/both.ts",
    "AA src/twice.ts",
    "DU src/gone.ts",
    "MM src/app.tsx",
    "A  src/git.ts",
    " D old.txt",
    "?? notes/new.md",
  ];
  const staged = ["3\t1\tsrc/app.tsx", "20\t0\tsrc/git.ts"];
  const unstaged = ["2\t2\tsrc/app.tsx", "0\t9\told.txt"];
  assert.deepEqual(parseStatus(status, staged, unstaged), {
    branch: "main",
    upstream: { ahead: 1, behind: 0 },
    conflicts: [
      { status: "C", path: "src/both.ts" },
      { status: "C", path: "src/twice.ts" },
      { status: "C", path: "src/gone.ts" },
    ],
    staged: [
      { status: "M", path: "src/app.tsx", added: 3, deleted: 1 },
      { status: "A", path: "src/git.ts", added: 20, deleted: 0 },
    ],
    changes: [
      { status: "M", path: "src/app.tsx", added: 2, deleted: 2 },
      { status: "D", path: "old.txt", added: 0, deleted: 9 },
      { status: "U", path: "notes/new.md" },
    ],
  });
});

test("change tree: folders by name, a folder holding only one folder merged into it", () => {
  const change = (path: string) => ({ status: "M", path });
  const [readme, b, a, deep] = ["README.md", "src/b.ts", "src/a.ts", "docs/guide/intro/start.md"].map(change);
  assert.deepEqual(changeTree([readme!, b!, a!, deep!]), {
    name: "",
    path: "",
    folders: [
      { name: "docs/guide/intro", path: "docs/guide/intro", folders: [], changes: [deep] },
      { name: "src", path: "src", folders: [], changes: [b, a] },
    ],
    changes: [readme],
  });
});

test("upstream: ahead / behind, null without one or with it gone, undefined with nothing to push", () => {
  const upstream = (head: string) => parseStatus([head], [], []).upstream;
  assert.deepEqual(upstream("## fix...origin/fix [ahead 1, behind 12]"), { ahead: 1, behind: 12 });
  assert.deepEqual(upstream("## fix...origin/fix [behind 2]"), { ahead: 0, behind: 2 });
  assert.deepEqual(upstream("## fix...origin/fix"), { ahead: 0, behind: 0 });
  assert.equal(upstream("## fix...origin/fix [gone]"), null);
  assert.equal(upstream("## fix"), null);
  assert.equal(upstream("## HEAD (no branch)"), undefined);
  assert.equal(upstream("## No commits yet on main...origin/main [gone]"), undefined);
});

test("a new repository and binary files", () => {
  const { branch, staged } = parseStatus(["## No commits yet on main", "A  icon.png"], ["-\t-\ticon.png"], []);
  assert.equal(branch, "main");
  assert.deepEqual(staged, [{ status: "A", path: "icon.png" }]);
});

test("branches: local and remote with how far they are from their upstream; a remote's HEAD and a detached HEAD left out", () => {
  assert.deepEqual(
    parseBranches([
      "*\trefs/heads/main\tahead 1, behind 2\t1700000000",
      " \trefs/heads/fix/login\t\t1600000000",
      " \trefs/remotes/origin/HEAD\t\t1600000000",
      " \trefs/remotes/origin/main\t\t1600000000",
      "*\t(HEAD detached at 1a2b3c4)\t\t1600000000",
    ]),
    [
      { name: "main", current: true, remote: false, track: "ahead 1, behind 2", time: 1700000000000 },
      { name: "fix/login", current: false, remote: false, track: "", time: 1600000000000 },
      { name: "origin/main", current: false, remote: true, track: "", time: 1600000000000 },
    ],
  );
});

test("a comparison: each file's status with its counts, a quoted path, a binary file without counts", () => {
  assert.deepEqual(
    parseComparison([
      ":100644 100644 1a2b3c4 0000000 M\tsrc/a.ts",
      ':000000 100644 0000000 1a2b3c4 A\t"tab\\there.txt"',
      ":100644 000000 1a2b3c4 0000000 D\ticon.png",
      "3\t1\tsrc/a.ts",
      '2\t0\t"tab\\there.txt"',
      "-\t-\ticon.png",
    ]),
    [
      { status: "M", path: "src/a.ts", added: 3, deleted: 1 },
      { status: "A", path: "tab\there.txt", added: 2, deleted: 0 },
      { status: "D", path: "icon.png" },
    ],
  );
});

test("gh missing, logged out, without a GitHub remote or a pull request says what to do; else its own words", () => {
  assert.match(explainGhError('[["gh","pr","list"]]: program not found'), /install it/);
  assert.match(explainGhError("To get started with GitHub CLI, please run:  gh auth login"), /Not logged in/);
  assert.match(explainGhError("none of the git remotes configured for this repository"), /no remote on GitHub/);
  assert.match(explainGhError('no pull requests found for branch "fix"'), /no pull request/);
  assert.equal(explainGhError("HTTP 502"), "HTTP 502");
});

test("worktrees: the main one, a detached one, a path with a space; bare and prunable ones left out", () => {
  assert.deepEqual(
    parseWorktrees([
      "worktree C:/work/bare.git",
      "bare",
      "",
      "worktree C:/work/alpha",
      "HEAD a1",
      "branch refs/heads/main",
      "",
      "worktree C:/work/alpha fix",
      "HEAD b2",
      "detached",
      "",
      "worktree C:/work/gone",
      "HEAD c3",
      "branch refs/heads/gone",
      "prunable gitdir file points to non-existent location",
      "",
    ]),
    [
      { path: "C:/work/alpha", head: "a1", branch: "main" },
      { path: "C:/work/alpha fix", head: "b2", branch: null },
    ],
  );
});

test("paths git quotes: a space, a tab, a quote, a backslash, a control character", () => {
  const { staged } = parseStatus(
    ["## main", 'A  "my file.ts"', 'A  "a\\tb\\"c\\\\d\\001"'],
    ['1\t0\t"my file.ts"'],
    [],
  );
  assert.deepEqual(staged, [
    { status: "A", path: "my file.ts", added: 1, deleted: 0 },
    { status: "A", path: 'a\tb"c\\d\x01' },
  ]);
});
