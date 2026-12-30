/* Changes' "Compare with": every file that differs between the worktree and where the branch left another point, its
   commits and its uncommitted edits together. A file opens its diff from there. */
import { useEffect, useRef, useState } from "preact/hooks";
import { answerYesOnEnter, ask } from "../ask";
import type { Diff } from "../editor/diff-view";
import { type Change, explainGhError, parseComparison } from "../git/git";
import { git } from "../git/git-output";
import { call_gh_pull_request_base, call_git_compare, call_git_compare_base } from "../ipc/git";
import { showMenu } from "../menu";
import { DiffList, type TreeProps } from "./change-list";
import { useOnScreen } from "./section";

/** What Changes shows since: the last commit (staged and unstaged), or any other point (every file since it). */
export type Against = "commit" | "start" | "pull-request" | `branch:${string}`;
const pointNames: Record<string, string> = {
  commit: "Last commit",
  start: "Branch start",
  "pull-request": "Pull request base",
};
const pointName = (against: Against) => pointNames[against] ?? against.slice("branch:".length);

async function askBranch(list: () => Promise<string[]>) {
  let branch = "";
  const names = await list().catch(() => []);
  const yes = await ask(
    "Compare with a branch",
    <>
      <input
        type="text"
        aria-label="Branch"
        placeholder="Branch"
        list="branches-to-compare"
        autofocus
        onInput={(event) => (branch = event.currentTarget.value.trim())}
        onKeyDown={answerYesOnEnter}
      />
      <datalist id="branches-to-compare">
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>,
  );
  return yes ? branch : "";
}

type PickerProps = {
  against: Against;
  onAgainst: (against: Against) => void;
  /** The branch last compared with, offered again; "" when none. */
  lastBranch: string;
  listBranches: () => Promise<string[]>;
};

export function ComparePicker({ against, onAgainst, lastBranch, listBranches }: PickerProps) {
  const points: Against[] = ["commit", "start", "pull-request"];
  if (lastBranch) {
    points.push(`branch:${lastBranch}`);
  }
  return (
    <div class={against === "commit" ? "compare-with" : "compare-with comparing"}>
      Compare with
      <button
        aria-haspopup="menu"
        onClick={(event) =>
          showMenu(event, "Compare with", [
            ...points.map((point) => ({
              label: `${point === against ? "✓ " : ""}${pointName(point)}`,
              action: () => onAgainst(point),
            })),
            "-",
            {
              label: "Another branch…",
              action: () => askBranch(listBranches).then((branch) => branch && onAgainst(`branch:${branch}`)),
            },
          ])
        }
      >
        {pointName(against)} ▾
      </button>
      {against !== "commit" && (
        <button title="Show what's staged and not, and the commit box" onClick={() => onAgainst("commit")}>
          Back to committing
        </button>
      )}
    </div>
  );
}

type Props = TreeProps & {
  cwd: string;
  against: Against;
  /** The checked-out branch: its pull request is asked for again when it changes. */
  branch: string;
  /** Changes on every git refresh: compared again. */
  refreshed: number;
  untracked: Change[];
  onDiff: (diff: Diff) => void;
  onOpenFile: (path: string) => void;
};

export function ComparedFiles({ cwd, against, branch, refreshed, untracked, onDiff, onOpenFile, ...tree }: Props) {
  const body = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(body);
  // `name`: what git compares with, null for the branch's own start. gh is asked only for a new branch, not on every refresh.
  const [point, setPoint] = useState<{ against: Against; name: string | null }>();
  const [compared, setCompared] = useState<{ against: Against; base: string; changes: Change[] }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stale = false;
    setError(undefined);
    const nameLookup =
      against === "pull-request"
        ? git(cwd, call_gh_pull_request_base).then(([base]) => `origin/${base}`)
        : Promise.resolve(against === "start" ? null : pointName(against));
    nameLookup.then(
      (name) => stale || setPoint({ against, name }),
      (failure: Error) => stale || setError(explainGhError(failure.message)),
    );
    return () => {
      stale = true;
    };
  }, [cwd, against, branch]);
  useEffect(() => {
    if (!onScreen || point?.against !== against) {
      return;
    }
    let stale = false;
    git(cwd, call_git_compare_base(point.name, null))
      .then(([base = ""]) =>
        git(cwd, call_git_compare(base, null)).then((lines) => {
          if (stale) {
            return;
          }
          setCompared({ against, base, changes: parseComparison(lines) });
          setError(undefined);
        }),
      )
      .catch((failure: Error) => stale || setError(failure.message));
    return () => {
      stale = true;
    };
  }, [point, refreshed, onScreen]);
  const shown = compared?.against === against ? compared : undefined;
  const changes = shown && [...shown.changes, ...untracked];
  return (
    <div class="section-body" ref={body}>
      {error ? (
        <p class="git-error" role="alert">
          {error}
        </p>
      ) : (
        <div class="git-list-header">{changes ? `Changed files · ${changes.length}` : "Comparing…"}</div>
      )}
      {!error && changes && (
        <DiffList
          {...tree}
          name="Compared"
          changes={changes}
          onDiff={(change) => onDiff({ cwd, base: shown.base, head: null, change })}
          onOpenFile={onOpenFile}
        />
      )}
    </div>
  );
}
