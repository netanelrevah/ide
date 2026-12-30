/* Context (design §Context drawer), the sidebar's pages: Git (the files are in the editing pane's search tree).
   It watches its project (ipc/watcher): git refreshes on open and when git's view changes, the search tree's folders
   list their files when they open and when they change. */
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { ask } from "../ask";
import type { Diff } from "../editor/diff-view";
import {
  type Change,
  coalesce,
  parseBranches,
  parseStashes,
  parseStatus,
  type Stash,
  type Status,
  statusByPath,
} from "../git/git";
import { git } from "../git/git-output";
import { delete_file } from "../ipc/files";
import {
  call_git_branch_list,
  call_git_diff_numstat,
  call_git_init,
  call_git_restore,
  call_git_stash_list,
  call_git_status,
  type GitOperation,
  read_git_operation,
} from "../ipc/git";
import type { Call } from "../ipc/runner";
import { onGitChanged, unwatch, watch } from "../ipc/watcher";
import { useRemembered } from "../remembered";
import type { ContextPage } from "../terminal/terminal-pane";
import { Branches } from "./branches-section";
import { type Against, ComparedFiles, ComparePicker } from "./compared-files";
import { Git } from "./git-section";
import { PullRequests } from "./pull-requests-section";

type Props = {
  cwd: string;
  path: string;
  onOpen: (path: string) => void;
  onDiff: (diff: Diff) => void;
  actions?: ComponentChildren;
};

function describeChange(listName: string, { status, added, deleted }: Change) {
  if (status === "U") {
    return "untracked";
  }
  return added === undefined ? listName : `${listName} +${added} −${deleted}`;
}

/* "staged +24 −10, changed +1 −0", "untracked", "in conflict", or "" when unchanged. */
const describeFileState = ({ conflicts, staged, changes }: Status, path: string) =>
  [
    ...conflicts.filter((change) => change.path === path).map(() => "in conflict"),
    ...staged.filter((change) => change.path === path).map((change) => describeChange("staged", change)),
    ...changes.filter((change) => change.path === path).map((change) => describeChange("changed", change)),
  ].join(", ");

/* `path` is the open file (absolute). `statuses`: each changed path's status letter, for the search tree. */
export function useContextPages({ cwd, path, onOpen, onDiff, actions }: Props): {
  pages: ContextPage[];
  statuses: Map<string, string>;
  fileGitState: string;
} {
  const [status, setStatus] = useState<Status | string>();
  const [operation, setOperation] = useState<GitOperation | null>();
  const [stashes, setStashes] = useState<Stash[]>([]);
  const [refreshed, setRefreshed] = useState(0);
  const [byDirectory, setByDirectory] = useRemembered("git-by-directory", false); // a view choice, the same in every project
  const [collapsed, setCollapsed] = useRemembered<string[]>(`git-collapsed:${cwd}`, []);
  const [against, setAgainst] = useRemembered<Against>(`git-against:${cwd}`, "commit");
  const [lastBranch, setLastBranch] = useRemembered(`git-compared-branch:${cwd}`, "");
  // Status first: outside a repository `git diff` falls back to --no-index and fails with its usage, which could win the race.
  const refresh = useMemo(
    () =>
      coalesce(() =>
        git(cwd, call_git_status)
          .then((statusLines) =>
            Promise.all([
              git(cwd, call_git_diff_numstat(true)),
              git(cwd, call_git_diff_numstat(false)),
              git(cwd, call_git_stash_list),
              read_git_operation(cwd),
            ]).then(([stagedLines, unstagedLines, stashLines, stopped]) => {
              setStatus(parseStatus(statusLines, stagedLines, unstagedLines));
              setStashes(parseStashes(stashLines));
              setOperation(stopped);
            }),
          )
          .catch((failure: Error) => {
            setStatus(failure.message);
            setOperation(null);
          })
          .finally(() => setRefreshed((count) => count + 1)),
      ),
    [cwd],
  );
  const runGit = (start: Call) =>
    git(cwd, start).then(
      () => {
        refresh();
        return undefined;
      },
      (failure: Error) => failure.message,
    );
  const discard = (change: Change) =>
    change.status === "U"
      ? delete_file(cwd, change.path).then(
          () => {
            refresh();
            return undefined;
          },
          (failure) => String(failure),
        )
      : runGit(call_git_restore(change.path));
  // On the stash's index in a fresh list: one stashed or dropped since the shown list moved it.
  const runOnStash = (hash: string, start: (index: number) => Call) =>
    git(cwd, call_git_stash_list).then(
      (lines) => {
        const index = parseStashes(lines).findIndex((stash) => stash.hash === hash);
        return index < 0 ? "That stash is gone." : runGit(start(index));
      },
      (failure: Error) => failure.message,
    );
  const init = () =>
    ask(
      "Initialize a Git repository",
      <>
        Run <code>git init</code> in <code>{cwd}</code>?
      </>,
    ).then((yes) => {
      if (yes) {
        runGit(call_git_init).then((error) => error && setStatus(error));
      }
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
  const statuses = useMemo(() => (typeof status === "object" ? statusByPath(status) : new Map()), [status]);
  const changedFilesCount = statuses.size;
  const open = path.slice(cwd.length + 1).replaceAll("\\", "/");
  const openRelative = (relativePath: string) => onOpen(`${cwd}/${relativePath}`);
  const fileGitState = typeof status === "object" ? describeFileState(status, open) : "";
  const listBranches = (remote: boolean) => git(cwd, call_git_branch_list(remote)).then(parseBranches);
  const pages: ContextPage[] = [
    {
      key: "git",
      name: "Changes",
      label: (
        <>
          Changes
          {changedFilesCount > 0 && <span class="tab-count">{changedFilesCount}</span>}
        </>
      ),
      hint:
        typeof status === "object"
          ? `${changedFilesCount || "No"} changed file${changedFilesCount === 1 ? "" : "s"} on ${status.branch}`
          : "Changes",
      content: (
        <Git
          cwd={cwd}
          status={status}
          operation={operation}
          open={open}
          actions={actions}
          onOpen={openRelative}
          onDiff={onDiff}
          onInit={init}
          onGit={runGit}
          onDiscard={discard}
          stashes={stashes}
          onStash={runOnStash}
          byDirectory={byDirectory}
          onByDirectory={setByDirectory}
          collapsed={collapsed}
          onCollapsed={setCollapsed}
          picker={
            <ComparePicker
              against={against}
              onAgainst={(next) => {
                setAgainst(next);
                if (next.startsWith("branch:")) {
                  setLastBranch(next.slice("branch:".length));
                }
              }}
              lastBranch={lastBranch}
              listBranches={() =>
                Promise.all([listBranches(false), listBranches(true)]).then((lists) =>
                  lists.flat().map((branch) => branch.name),
                )
              }
            />
          }
          compared={
            against !== "commit" &&
            typeof status === "object" && (
              <ComparedFiles
                cwd={cwd}
                against={against}
                branch={status.branch}
                refreshed={refreshed}
                untracked={status.changes.filter((change) => change.status === "U")}
                onDiff={onDiff}
                onOpenFile={openRelative}
                byDirectory={byDirectory}
                collapsed={collapsed}
                onCollapsed={setCollapsed}
              />
            )
          }
        />
      ),
    },
    {
      key: "branches",
      name: "Branches",
      label: "Branches",
      content: <Branches list={listBranches} refreshed={refreshed} onGit={runGit} />,
    },
    {
      key: "pulls",
      name: "Pull requests",
      label: "Pull requests",
      content: (
        <PullRequests
          cwd={cwd}
          branch={typeof status === "object" && status.upstream !== undefined ? status.branch : undefined}
          onGit={runGit}
          onDiff={onDiff}
          onOpenFile={openRelative}
          byDirectory={byDirectory}
          onByDirectory={setByDirectory}
        />
      ),
    },
  ];
  return { pages, statuses, fileGitState };
}
