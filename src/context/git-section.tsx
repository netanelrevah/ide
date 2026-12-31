/* The Context drawer's Git section: files in conflict, staged and unstaged, the open one highlighted, each with hover
   buttons that show its diff, move it to the other list or discard its changes; the header's toggle shows them as a folder tree, where
   a folder's button moves all of it. Stashes and the commit box are under them. A string status is git's error, but
   outside a repository it offers `git init` instead. */
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { ask } from "../ask";
import type { Diff } from "../editor/diff-view";
import type { Change, Stash, Status } from "../git/git";
import { call_git_abort, call_git_add, call_git_reset, type GitOperation } from "../ipc/git";
import type { Call } from "../ipc/runner";
import { ChangeList, DiffButton } from "./change-list";
import { CommitBox } from "./commit-box";
import { DirectoryToggle, moveInRows } from "./section";
import { askStash, StashRow } from "./stashes";

const gitIcon = (
  <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
    <circle cx="4" cy="3.5" r="1.8" />
    <circle cx="4" cy="12.5" r="1.8" />
    <circle cx="12" cy="6" r="1.8" />
    <path d="M4 5.3v5.4M12 7.8c0 2.4-3 2.6-6.5 3.6" />
  </svg>
);

export const outputIcon = (
  <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
    <path d="M3 4l4 4-4 4M8.5 12.5H13" />
  </svg>
);

type GitProps = {
  cwd: string;
  status?: Status | string;
  /** A merge, a rebase or the like that stopped midway. */
  operation?: GitOperation | null;
  open: string;
  onOpen: (path: string) => void;
  onDiff: (diff: Diff) => void;
  onInit: () => void;
  /** Resolves to git's error, undefined when it succeeded. */
  onGit: (start: Call) => Promise<string | undefined>;
  onDiscard: (change: Change) => Promise<string | undefined>;
  stashes: Stash[];
  /** As `onGit`, on the stash `hash` at its index now. */
  onStash: (hash: string, start: (index: number) => Call) => Promise<string | undefined>;
  byDirectory?: boolean;
  onByDirectory?: (byDirectory: boolean) => void;
  collapsed?: string[];
  onCollapsed?: (collapsed: string[]) => void;
  actions?: ComponentChildren;
  picker?: ComponentChildren;
  /** Compared with another point than the last commit: the files committed since it, under the lists. */
  compared?: ComponentChildren;
};

// A list's move to another: for one path, or all with null.
const staging = {
  Conflicts: { label: "Mark resolved", sign: "✓", call: call_git_add },
  Staged: { label: "Unstage", sign: "−", call: call_git_reset },
  Changes: { label: "Stage", sign: "+", call: call_git_add },
};

const operationNames = { merge: "Merge", rebase: "Rebase", "cherry-pick": "Cherry-pick", revert: "Revert" };

function StatusError({ error, onInit }: { error: string; onInit: () => void }) {
  if (!error.includes("not a git repository")) {
    return <p class="section-note">{error}</p>;
  }
  return (
    <p class="section-note">
      Not a Git repository.{" "}
      <button class="hint" onClick={onInit}>
        Initialize one…
      </button>
    </p>
  );
}

export function Git({
  cwd,
  status,
  operation,
  open,
  onOpen,
  onDiff,
  onInit,
  onGit,
  onDiscard,
  stashes,
  onStash,
  byDirectory = false,
  onByDirectory,
  collapsed = [],
  onCollapsed = () => undefined,
  actions,
  picker,
  compared,
}: GitProps) {
  // The last git operation's error, over the commit box until the next one or an edit of the message.
  const [error, setError] = useState<string>();
  const report = (result: Promise<string | undefined>) =>
    result.then((gitError) => {
      setError(gitError);
      return !gitError;
    });
  const run = (start: Call) => report(onGit(start));
  const discard = async (change: Change) => {
    const untracked = change.status === "U";
    const yes = await ask(
      untracked ? "Delete the file" : "Discard the changes",
      untracked ? (
        <>
          Delete <code>{change.path}</code>? It's untracked: nothing can bring it back.
        </>
      ) : (
        <>
          Discard the unstaged changes in <code>{change.path}</code>? Nothing can bring them back.
        </>
      ),
    );
    if (yes) {
      report(onDiscard(change));
    }
  };
  const abort = async (stopped: GitOperation) => {
    const name = operationNames[stopped].toLowerCase();
    if (await ask(`Abort the ${name}`, <>Go back to before the {name}? What you resolved in it is lost.</>)) {
      run(call_git_abort(stopped));
    }
  };
  const tree = { byDirectory, collapsed, onCollapsed };
  const showDiff = (change: Change) => onDiff({ cwd, base: null, head: null, change });
  // A deleted file has only its diff to open.
  const openChange = (change: Change) => (change.status === "D" ? showDiff(change) : onOpen(change.path));
  const renderList = (label: keyof typeof staging, changes: Change[]) => {
    const { label: move, sign, call } = staging[label];
    // A path ending with / is a repository inside this one: no diff, and discarding it would take its own history too.
    const isRepository = (change: Change) => change.path.endsWith("/");
    const discardable = (change: Change) => label === "Changes" && !isRepository(change);
    return (
      <>
        <div class="git-list-header">
          {label} · {changes.length}
          {label === "Changes" && (
            <button
              class="stage worded"
              title="Stash the staged and unstaged changes"
              onClick={() => askStash().then((start) => start && run(start))}
            >
              Stash…
            </button>
          )}
          {label !== "Conflicts" && changes.length > 0 && (
            <button class="stage" title={`${move} all`} aria-label={`${move} all`} onClick={() => run(call(null))}>
              {sign}
            </button>
          )}
        </div>
        <ChangeList
          {...tree}
          name={label}
          changes={changes}
          open={open}
          onOpen={openChange}
          listActions={(change) => [
            { label: "Open", action: () => openChange(change) },
            !isRepository(change) && { label: "Show the diff", action: () => showDiff(change) },
            { label: move, action: () => run(call(change.path)) },
            discardable(change) && {
              label: change.status === "U" ? "Delete…" : "Discard changes…",
              danger: true,
              action: () => discard(change),
            },
          ]}
          listFolderActions={(path) => [{ label: `${move} all in it`, action: () => run(call(path)) }]}
          renderButtons={(path, change) => (
            <>
              {change && !isRepository(change) && <DiffButton path={path} onDiff={() => showDiff(change)} />}
              {change && discardable(change) && (
                <button
                  class="stage"
                  title={change.status === "U" ? "Delete the file" : "Discard the changes"}
                  aria-label={`Discard ${path}`}
                  onClick={() => discard(change)}
                >
                  ↶
                </button>
              )}
              <button
                class="stage"
                title={move}
                aria-label={`${move} ${change ? path : `${path}/`}`}
                onClick={() => run(call(path))}
              >
                {sign}
              </button>
            </>
          )}
        />
      </>
    );
  };
  const renderChanges = ({ conflicts, staged, changes }: Status) =>
    conflicts.length + staged.length + changes.length === 0 ? (
      <p class="section-note">No changes.</p>
    ) : (
      <>
        {conflicts.length > 0 && renderList("Conflicts", conflicts)}
        {renderList("Staged", staged)}
        {renderList("Changes", changes)}
      </>
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the rows inside are the controls; the section only catches their arrow keys
    <section class="context-section" onKeyDown={moveInRows}>
      <h2 class="section-header">
        {gitIcon}Git{typeof status === "object" && <span class="detail">{status.branch}</span>}
        {actions}
        {onByDirectory && <DirectoryToggle pressed={byDirectory} onToggle={onByDirectory} />}
      </h2>
      {operation && (
        <div class="git-operation">
          <span>
            {operationNames[operation]} in progress
            {operation === "rebase" && ": continue it in a terminal"}
          </span>
          <button onClick={() => abort(operation)}>Abort…</button>
        </div>
      )}
      {typeof status === "object" && picker}
      <div class="section-body">
        {typeof status === "string" && <StatusError error={status} onInit={onInit} />}
        {typeof status === "object" && (
          <>
            {renderChanges(status)}
            {compared}
            {stashes.length > 0 && <div class="git-list-header">Stashes · {stashes.length}</div>}
            {stashes.map((stash) => (
              <StashRow
                key={stash.hash}
                {...tree}
                cwd={cwd}
                stash={stash}
                onStash={(hash, start) => report(onStash(hash, start))}
                onDiff={onDiff}
                onOpenFile={onOpen}
              />
            ))}
          </>
        )}
      </div>
      {typeof status === "object" && (
        <CommitBox
          cwd={cwd}
          status={status}
          operation={operation}
          error={error}
          onRun={run}
          onEdit={() => setError(undefined)}
        />
      )}
    </section>
  );
}
