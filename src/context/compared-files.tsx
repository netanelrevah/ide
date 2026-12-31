/* Changes' "Compare with": the files committed since the branch left another point, under the staged and unstaged ones.
   A file's diff is from there to the file as it is now, uncommitted edits too. */
import { useEffect, useRef, useState } from "preact/hooks";
import { answerYesOnEnter, ask } from "../ask";
import type { Diff } from "../editor/diff-view";
import { type Change, parseComparison } from "../git/git";
import { git } from "../git/git-output";
import { call_gh_pull_request_base, call_git_compare, call_git_compare_base } from "../ipc/git";
import { showMenu } from "../menu";
import { ChangeList, DiffButton, type TreeProps } from "./change-list";
import { useOnScreen } from "./section";

/** What Changes shows since: the last commit (staged and unstaged), or another point (the files committed since too). */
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
    <div class="compare-with">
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
  /** The editor's file, highlighted. */
  open: string;
  onDiff: (diff: Diff) => void;
  onOpenFile: (path: string) => void;
};

type Compared = { against: Against; base: string; changes: Change[]; fellBack: boolean };

export function ComparedFiles({ cwd, against, branch, refreshed, open, onDiff, onOpenFile, ...tree }: Props) {
  const body = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(body);
  // `name`: what git compares with, null for the branch's own start. gh is asked only for a new branch, not on every refresh.
  const [point, setPoint] = useState<{ against: Against; name: string | null }>();
  const [compared, setCompared] = useState<Compared>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stale = false;
    setError(undefined);
    const nameLookup =
      against === "pull-request"
        ? git(cwd, call_gh_pull_request_base).then(
            ([base]) => `origin/${base}`,
            () => null,
          )
        : Promise.resolve(against === "start" ? null : pointName(against));
    nameLookup.then((name) => stale || setPoint({ against, name }));
    return () => {
      stale = true;
    };
  }, [cwd, against, branch]);
  useEffect(() => {
    if (!onScreen || point?.against !== against) {
      return;
    }
    let stale = false;
    const compare = async (name: string | null) => {
      const [base = ""] = await git(cwd, call_git_compare_base(name, null));
      const changes = parseComparison(await git(cwd, call_git_compare(base, null)));
      return { against, base, changes, fellBack: against === "pull-request" && name === null };
    };
    compare(point.name)
      // The pull request's base may not be fetched here.
      .catch((failure) => (against === "pull-request" && point.name ? compare(null) : Promise.reject(failure)))
      .then(
        (result) => {
          if (!stale) {
            setCompared(result);
            setError(undefined);
          }
        },
        (failure: Error) => stale || setError(failure.message),
      );
    return () => {
      stale = true;
    };
  }, [point, refreshed, onScreen]);
  const shown = compared?.against === against ? compared : undefined;
  const showDiff = (change: Change) => shown && onDiff({ cwd, base: shown.base, head: null, change });
  // A deleted file has only its diff to open.
  const openChange = (change: Change) => (change.status === "D" ? showDiff(change) : onOpenFile(change.path));
  return (
    <div ref={body}>
      <div class="git-list-header">
        Committed{shown && ` · ${shown.changes.length}`}
        {shown?.fellBack && " (no pull request base: since the branch start)"}
        {!shown && !error && ": comparing…"}
      </div>
      {error && (
        <p class="git-error" role="alert">
          {error}
        </p>
      )}
      {!error && shown && (
        <ChangeList
          {...tree}
          name="Committed"
          changes={shown.changes}
          open={open}
          onOpen={openChange}
          listActions={(change) => [
            { label: "Open", action: () => openChange(change) },
            { label: "Show the diff", action: () => showDiff(change) },
          ]}
          renderButtons={(path, change) => change && <DiffButton path={path} onDiff={() => showDiff(change)} />}
        />
      )}
    </div>
  );
}
