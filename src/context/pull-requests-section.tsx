/* The Context drawer's Pull requests section: GitHub's open ones, through the user's `gh`, the checked-out branch's
   first, in groups each asked for only when open and on screen. One opens to its files, and a file to its diff, from
   the commits themselves: nothing is checked out until its own button does, after asking. */
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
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
  call_gh_branch_pull_request_list,
  call_gh_pull_request_checkout,
  call_gh_pull_request_create,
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
import { useRemembered } from "../remembered";
import { withForwardSlashes } from "../window/topbar";
import { DiffList } from "./change-list";
import { DirectoryToggle, GroupRow, moveInRows, toggleItem, useOnScreen } from "./section";

type Props = {
  cwd: string;
  /** The checked-out branch; undefined when there is none to push. */
  branch?: string;
  /** Resolves to git's error, undefined when it succeeded. */
  onGit: (start: Call) => Promise<string | undefined>;
  onDiff: (diff: Diff) => void;
  onOpenFile: (path: string) => void;
  byDirectory: boolean;
  onByDirectory: (byDirectory: boolean) => void;
};

type Group = PullRequestGroup | "branch";
const groups: { group: Group; label: string }[] = [
  { group: "branch", label: "This branch" },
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

/* A pull request's worktree is a folder beside the project's, as a new worktree is. */
const worktreePath = (cwd: string, { number }: PullRequest) =>
  `${withForwardSlashes(cwd)}-worktrees/pull-request-${number}`;

async function checkOutInWorktree(cwd: string, pull: PullRequest) {
  const { number, headHash } = pull;
  const path = worktreePath(cwd, pull);
  await git(cwd, call_git_fetch_commits([headHash]));
  await git(cwd, call_git_worktree_add_detached(path, headHash));
  await open_checkout(cwd, path);
  await git(path, call_gh_pull_request_checkout(number));
}

type ListProps = Pick<Props, "cwd" | "onDiff" | "onOpenFile" | "byDirectory"> & {
  /** Changes when the user asks for everything again. */
  asked: number;
};
type RowProps = ListProps & { pull: PullRequest; onCheckOut: () => void; onCheckOutInWorktree: () => void };

function PullRequestRow({
  cwd,
  pull,
  onDiff,
  onOpenFile,
  byDirectory,
  asked,
  onCheckOut,
  onCheckOutInWorktree,
}: RowProps) {
  const [expanded, setExpanded] = useState(false);
  const [compared, setCompared] = useState<{ base: string; changes: Change[] }>();
  const [error, setError] = useState<string>();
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
  }, [expanded, pull.baseHash, pull.headHash, asked]);
  const actions = [
    { label: "Check out…", action: onCheckOut },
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
        <div class="row-files">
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
            <DiffList
              name={`#${pull.number}`}
              changes={compared.changes}
              onDiff={(change) => onDiff({ cwd, base: compared.base, head: pull.headHash, change })}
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

type GroupProps = ListProps & {
  group: Group;
  label: string;
  branch?: string;
  expanded: boolean;
  onToggle: () => void;
  filter: string;
  onCreate: () => void;
  onCheckOut: (pull: PullRequest) => void;
  onCheckOutInWorktree: (pull: PullRequest) => void;
};

function PullRequestGroupRows({
  group,
  label,
  branch,
  expanded,
  onToggle,
  filter,
  onCreate,
  onCheckOut,
  onCheckOutInWorktree,
  ...row
}: GroupProps) {
  const [pulls, setPulls] = useState<PullRequest[]>();
  const [error, setError] = useState<string>();
  const { cwd, asked } = row;
  useEffect(() => {
    if (!expanded) {
      return;
    }
    let stale = false;
    git(cwd, group === "branch" ? call_gh_branch_pull_request_list(branch!) : call_gh_pull_request_list(group)).then(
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
      <GroupRow label={label} count={shown?.length} expanded={expanded} filtering={filter !== ""} onToggle={onToggle} />
      {expanded && error && (
        <p class="git-error" role="alert">
          {error}
        </p>
      )}
      {expanded && !error && !shown && <p class="section-note">Asking GitHub…</p>}
      {expanded && !error && shown?.length === 0 && (
        <p class="section-note">
          None{filter && " match"}.{" "}
          {group === "branch" && !filter && (
            <button class="hint" title="Fill it in on GitHub's page" onClick={onCreate}>
              Create one…
            </button>
          )}
        </p>
      )}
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

export function PullRequests({ onGit, branch, onByDirectory, ...props }: Props) {
  const section = useRef<HTMLElement>(null);
  const shown = useRef(false);
  const onScreen = useOnScreen(section);
  shown.current ||= onScreen;
  const [opened, setOpened] = useRemembered<Group[]>("pull-request-groups", ["branch", "review"]);
  const [filter, setFilter] = useState("");
  const [asked, setAsked] = useState(0);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  /* `start` resolves to an error, undefined when it succeeded. */
  const run = async (doing: string, done: string, start: () => Promise<string | undefined>) => {
    setError(undefined);
    setNote(doing);
    const failure = await start();
    setError(failure && explainGhError(failure));
    setNote(failure ? undefined : done);
  };
  const askCheckout = async (
    title: string,
    question: ComponentChildren,
    done: string,
    start: () => Promise<string | undefined>,
  ) => {
    if (await ask(title, question)) {
      run("Checking out…", done, start);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the rows inside are the controls; the section only catches their arrow keys
    <section class="context-section" ref={section} onKeyDown={moveInRows}>
      <h2 class="section-header">
        Pull requests
        <DirectoryToggle pressed={props.byDirectory} onToggle={onByDirectory} />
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
        {groups
          .filter(({ group }) => group !== "branch" || branch)
          .map(({ group, label }) => (
            <PullRequestGroupRows
              key={group === "branch" ? `branch:${branch}` : group}
              {...props}
              group={group}
              label={label}
              branch={branch}
              expanded={shown.current && (filter !== "" || opened.includes(group))}
              onToggle={() => setOpened(toggleItem(opened, group))}
              filter={filter}
              asked={asked}
              onCreate={() =>
                run("Opening GitHub…", "Fill it in on GitHub, then press Refresh.", () =>
                  onGit(call_gh_pull_request_create),
                )
              }
              onCheckOut={(pull) =>
                askCheckout(
                  "Check out the pull request",
                  <>
                    Switch this folder to <code>{pull.head}</code>, #{pull.number}'s branch?
                  </>,
                  `#${pull.number} is checked out.`,
                  () => onGit(call_gh_pull_request_checkout(pull.number)),
                )
              }
              onCheckOutInWorktree={(pull) => {
                const path = worktreePath(props.cwd, pull);
                askCheckout(
                  "New worktree",
                  <>
                    Check #{pull.number} out in <code>{path}</code>?
                  </>,
                  `#${pull.number} is checked out in ${path}: open it from the project's + menu.`,
                  () =>
                    checkOutInWorktree(props.cwd, pull).then(
                      () => undefined,
                      (failure) => (failure instanceof Error ? failure.message : String(failure)),
                    ),
                );
              }}
            />
          ))}
      </div>
    </section>
  );
}
