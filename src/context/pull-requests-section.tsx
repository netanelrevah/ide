/* The Context drawer's Pull requests section: GitHub's open ones, through the user's `gh`, in groups each asked for only
   when opened. One opens to its files, and a file to its diff, from the commits themselves: nothing is checked out
   until its own button does. */
import { useEffect, useState } from "preact/hooks";
import { ask } from "../ask";
import type { Diff } from "../editor/diff-view";
import {
  type Change,
  explainGhError,
  type PullRequest,
  parseComparison,
  parsePullRequests,
  relativeTime,
} from "../git/git";
import { git } from "../git/git-output";
import {
  call_gh_pull_request_checkout,
  call_gh_pull_request_list,
  call_git_compare,
  call_git_compare_base,
  call_git_fetch_commits,
  call_git_worktree_add_detached,
  open_checkout,
  type PullRequestGroup,
} from "../ipc/git";
import { open_url } from "../ipc/notes";
import type { Call } from "../ipc/runner";
import { copyItem, showMenu } from "../menu";
import { withForwardSlashes } from "../window/topbar";
import { ChangeList } from "./change-list";

type Props = {
  cwd: string;
  /** Resolves to git's error, undefined when it succeeded. */
  onGit: (start: Call) => Promise<string | undefined>;
  onDiff: (diff: Diff) => void;
  onOpenFile: (path: string) => void;
  byDirectory: boolean;
};

const groups: { group: PullRequestGroup; label: string }[] = [
  { group: "review", label: "Waiting for my review" },
  { group: "assigned", label: "Assigned to me" },
  { group: "mine", label: "Created by me" },
  { group: "all", label: "All open" },
];

const reviews: Record<string, string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes requested",
  REVIEW_REQUIRED: "needs review",
};

const matches = ({ number, title, author, head }: PullRequest, filter: string) =>
  `#${number} ${title} ${author} ${head}`.toLowerCase().includes(filter.toLowerCase());

/* The files a pull request changes, as GitHub counts them: from where its branch left the base. */
async function compareCommits(cwd: string, { baseHash, headHash }: PullRequest) {
  await git(cwd, call_git_fetch_commits([baseHash, headHash]));
  const [base = ""] = await git(cwd, call_git_compare_base(baseHash, headHash));
  return { base, changes: parseComparison(await git(cwd, call_git_compare(base, headHash))) };
}

/* Asks, then checks the pull request out in a folder beside the project's, as a new worktree is. Resolves to what to
   tell the user. */
async function checkOutInWorktree(cwd: string, { number, headHash }: PullRequest) {
  const path = `${withForwardSlashes(cwd)}-worktrees/pull-request-${number}`;
  const yes = await ask(
    "New worktree",
    <>
      Check #{number} out in <code>{path}</code>?
    </>,
  );
  if (!yes) {
    return undefined;
  }
  await git(cwd, call_git_fetch_commits([headHash]));
  await git(cwd, call_git_worktree_add_detached(path, headHash));
  await open_checkout(cwd, path);
  await git(path, call_gh_pull_request_checkout(number));
  return `#${number} is checked out in ${path}: open it from the project's + menu.`;
}

type RowProps = Omit<Props, "onGit"> & { pull: PullRequest; onCheckOut: () => void; onCheckOutInWorktree: () => void };

function PullRequestRow({ cwd, pull, onDiff, onOpenFile, byDirectory, onCheckOut, onCheckOutInWorktree }: RowProps) {
  const [expanded, setExpanded] = useState(false);
  const [compared, setCompared] = useState<{ base: string; changes: Change[] }>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => {
    if (!expanded) {
      return;
    }
    let stale = false;
    setError(undefined);
    compareCommits(cwd, pull).then(
      (comparison) => stale || setCompared(comparison),
      (failure: Error) => stale || setError(failure.message),
    );
    return () => {
      stale = true;
    };
  }, [expanded, pull.baseHash, pull.headHash]);
  const actions = [
    { label: "Check out", action: onCheckOut },
    { label: "In a worktree…", action: onCheckOutInWorktree },
    { label: "Open on GitHub", action: () => open_url(pull.url) },
  ];
  return (
    <>
      <button
        class="section-row pull-request"
        aria-expanded={expanded}
        title={pull.title}
        onClick={() => setExpanded(!expanded)}
        onContextMenu={(event) =>
          showMenu(event, "Pull request actions", [
            ...actions,
            "-",
            copyItem("Copy link", pull.url),
            copyItem("Copy branch name", pull.head),
          ])
        }
      >
        <span class="twisty">{expanded ? "▾" : "▸"}</span>
        <span class="pull-request-text">
          <span class="pull-request-title">{pull.title}</span>
          <span class="pull-request-detail">
            #{pull.number} · {pull.author} · {relativeTime(Date.parse(pull.updated))}
            {pull.draft && " · draft"}
            {pull.checks && (
              <>
                {" · "}
                <span class={`checks-${pull.checks}`}>checks {pull.checks}</span>
              </>
            )}
            {reviews[pull.review] && ` · ${reviews[pull.review]}`}
          </span>
        </span>
      </button>
      {expanded && (
        <div class="pull-request-files">
          <div class="pull-request-actions">
            {actions.map(({ label, action }) => (
              <button key={label} onClick={action}>
                {label}
              </button>
            ))}
          </div>
          {error ? (
            <p class="git-error" role="alert">
              {error}
            </p>
          ) : (
            <div class="git-list-header">
              {compared ? `Into ${pull.base} · files: ${compared.changes.length}` : "Getting its files…"}
            </div>
          )}
          {!error && compared && (
            <ChangeList
              changes={compared.changes}
              open={open}
              onDiff={(change) => {
                setOpen(change.path);
                onDiff({ cwd, base: compared.base, head: pull.headHash, change });
              }}
              onOpenFile={onOpenFile}
              byDirectory={byDirectory}
              collapsed={collapsed}
              onCollapsed={setCollapsed}
            />
          )}
        </div>
      )}
    </>
  );
}

type GroupProps = Omit<Props, "onGit"> & {
  group: PullRequestGroup;
  label: string;
  filter: string;
  /** Changes when the user asks to list them again. */
  asked: number;
  onCheckOut: (pull: PullRequest) => void;
  onCheckOutInWorktree: (pull: PullRequest) => void;
};

function PullRequestGroupRows({ group, label, filter, asked, onCheckOut, onCheckOutInWorktree, ...row }: GroupProps) {
  const [expanded, setExpanded] = useState(false);
  const [pulls, setPulls] = useState<PullRequest[]>();
  const [error, setError] = useState<string>();
  const { cwd } = row;
  useEffect(() => {
    if (!expanded) {
      return;
    }
    let stale = false;
    git(cwd, call_gh_pull_request_list(group)).then(
      (lines) => {
        if (stale) {
          return;
        }
        setPulls(parsePullRequests(lines));
        setError(undefined);
      },
      (failure: Error) => stale || setError(explainGhError(failure.message)),
    );
    return () => {
      stale = true;
    };
  }, [expanded, cwd, asked]);
  const shown = pulls?.filter((pull) => matches(pull, filter));
  return (
    <>
      <button class="section-row" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span class="twisty">{expanded ? "▾" : "▸"}</span>
        {label}
        {expanded && shown && ` · ${shown.length}`}
      </button>
      {expanded && error && (
        <p class="git-error" role="alert">
          {error}
        </p>
      )}
      {expanded && !error && !shown && <p class="section-note">Asking GitHub…</p>}
      {expanded && !error && shown?.length === 0 && <p class="section-note">None{filter && " match"}.</p>}
      {expanded &&
        !error &&
        shown?.map((pull) => (
          <PullRequestRow
            key={pull.number}
            {...row}
            pull={pull}
            onCheckOut={() => onCheckOut(pull)}
            onCheckOutInWorktree={() => onCheckOutInWorktree(pull)}
          />
        ))}
    </>
  );
}

export function PullRequests({ onGit, ...props }: Props) {
  const [filter, setFilter] = useState("");
  const [asked, setAsked] = useState(0);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const reportCheckout = (checkout: Promise<{ error?: string; note?: string }>) => {
    setError(undefined);
    setNote("Checking out…");
    checkout.then((outcome) => {
      setError(outcome.error && explainGhError(outcome.error));
      setNote(outcome.note);
    });
  };
  return (
    <section class="context-section">
      <h2 class="section-header">
        Pull requests
        <button title="Ask GitHub again" onClick={() => setAsked(asked + 1)}>
          Refresh
        </button>
      </h2>
      <input
        type="search"
        class="section-filter"
        aria-label="Filter pull requests"
        placeholder="Filter by title, number, author or branch"
        value={filter}
        onInput={(event) => setFilter(event.currentTarget.value)}
      />
      <div class="section-body">
        {error && (
          <p class="git-error" role="alert">
            {error}
          </p>
        )}
        {note && <p class="section-note">{note}</p>}
        {groups.map((group) => (
          <PullRequestGroupRows
            key={group.group}
            {...props}
            {...group}
            filter={filter}
            asked={asked}
            onCheckOut={(pull) =>
              reportCheckout(
                onGit(call_gh_pull_request_checkout(pull.number)).then((gitError) => ({ error: gitError })),
              )
            }
            onCheckOutInWorktree={(pull) =>
              reportCheckout(
                checkOutInWorktree(props.cwd, pull).then(
                  (message) => ({ note: message }),
                  (failure) => ({ error: failure instanceof Error ? failure.message : String(failure) }),
                ),
              )
            }
          />
        ))}
      </div>
    </section>
  );
}
