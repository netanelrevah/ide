/* Context (design §Context drawer), as utility tabs: Git (the files are in the editing pane's search tree).
   It watches its project (ipc/watcher): git refreshes on open and when git's view changes, the search tree's folders
   list their files when they open and when they change. */
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { ask } from "../ask";
import { coalesce, parseBranches, parseStashes, parseStatus, type Stash, type Status, statusByPath } from "../git/git";
import { git } from "../git/git-output";
import {
  call_git_branch_list,
  call_git_diff_numstat,
  call_git_init,
  call_git_stash_list,
  call_git_status,
} from "../ipc/git";
import type { Call } from "../ipc/runner";
import { onGitChanged, unwatch, watch } from "../ipc/watcher";
import { useRemembered } from "../remembered";
import type { Page } from "../utility/utility";
import { Branches } from "./branches-section";
import { Git } from "./git-section";

type Props = {
  cwd: string;
  path: string;
  onOpen: (path: string) => void;
  onShowOutputs: () => void;
  actions?: ComponentChildren;
};

/* `path` is the open file (absolute). Gives the pages, each changed path's status letter, for the search tree, and the
   open file's git state, for the status line ("staged +24 −10, changed +1 −0", "untracked"; "" when unchanged). */
export function useContextPages({ cwd, path, onOpen, onShowOutputs, actions }: Props): {
  pages: Page[];
  statuses: Map<string, string>;
  fileGitState: string;
} {
  const [status, setStatus] = useState<Status | string>();
  const [stashes, setStashes] = useState<Stash[]>([]);
  const [refreshed, setRefreshed] = useState(0);
  const [byDirectory, setByDirectory] = useRemembered("git-by-directory", false); // a view choice, the same in every project
  const [collapsed, setCollapsed] = useRemembered<string[]>(`git-collapsed:${cwd}`, []);
  // Status first: outside a repository `git diff` falls back to --no-index and fails with its usage, which could win the race.
  const refresh = useMemo(
    () =>
      coalesce(() =>
        git(cwd, call_git_status)
          .then((status) =>
            Promise.all([
              git(cwd, call_git_diff_numstat(true)),
              git(cwd, call_git_diff_numstat(false)),
              git(cwd, call_git_stash_list),
            ]).then(([staged, unstaged, stashes]) => {
              setStatus(parseStatus(status, staged, unstaged));
              setStashes(parseStashes(stashes));
            }),
          )
          .catch((e: Error) => setStatus(e.message))
          .finally(() => setRefreshed((n) => n + 1)),
      ),
    [cwd],
  );
  const runGit = (start: Call) =>
    git(cwd, start).then(
      () => {
        refresh();
        return undefined;
      },
      (e: Error) => e.message,
    );
  // On the stash's index in a fresh list: one stashed or dropped since the shown list moved it.
  const runOnStash = (hash: string, start: (index: number) => Call) =>
    git(cwd, call_git_stash_list).then(
      (lines) => {
        const index = parseStashes(lines).findIndex((stash) => stash.hash === hash);
        return index < 0 ? "That stash is gone." : runGit(start(index));
      },
      (e: Error) => e.message,
    );
  const init = () =>
    ask(
      "Initialize a Git repository",
      <>
        Run <code>git init</code> in <code>{cwd}</code>?
      </>,
    ).then((yes) => {
      if (yes) runGit(call_git_init).then((error) => error && setStatus(error));
    });
  useEffect(() => {
    refresh();
    watch(cwd);
    const stop = onGitChanged(cwd, refresh);
    return () => {
      stop();
      unwatch(cwd);
    };
  }, [cwd]);
  // A file both staged and changed counts once.
  const staged = new Set(typeof status === "object" ? status.staged.map((c) => c.path) : []);
  const changed =
    typeof status === "object" ? status.staged.length + status.changes.filter((c) => !staged.has(c.path)).length : 0;
  const open = path.slice(cwd.length + 1).replaceAll("\\", "/");
  const openRelative = (p: string) => onOpen(`${cwd}/${p}`);
  const statuses = useMemo(() => (typeof status === "object" ? statusByPath(status) : new Map()), [status]);
  const fileGitState =
    typeof status === "object"
      ? [...status.staged.map((c) => ["staged", c] as const), ...status.changes.map((c) => ["changed", c] as const)]
          .filter(([, change]) => change.path === open)
          .map(([name, { status, added, deleted }]) =>
            status === "U" ? "untracked" : added === undefined ? name : `${name} +${added} −${deleted}`,
          )
          .join(", ")
      : "";
  const pages: Page[] = [
    {
      key: "git",
      name: "git",
      label: changed ? `git ${changed}` : "git",
      hint: typeof status === "object" ? status.branch : "git",
      content: (
        <Git
          status={status}
          open={open}
          actions={actions}
          onOpen={openRelative}
          onInit={init}
          onGit={runGit}
          stashes={stashes}
          onStash={runOnStash}
          onShowOutputs={onShowOutputs}
          byDirectory={byDirectory}
          onByDirectory={setByDirectory}
          collapsed={collapsed}
          onCollapsed={setCollapsed}
        />
      ),
    },
    {
      key: "branches",
      name: "branches",
      label: "branches",
      content: (
        <Branches
          list={(remote) => git(cwd, call_git_branch_list(remote)).then(parseBranches)}
          refreshed={refreshed}
          onGit={runGit}
        />
      ),
    },
  ];
  return { pages, statuses, fileGitState };
}
