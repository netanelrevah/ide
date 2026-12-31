/* Changes' stashes: one opens to its files; its hover buttons and its menu apply, pop or drop it. A file opens in the
   editor, its button shows its diff; one the stash adds or deletes, likely not on the disk, opens its diff. */
import { useEffect, useState } from "preact/hooks";
import { answerYesOnEnter, ask } from "../ask";
import type { Diff } from "../editor/diff-view";
import { parseComparison, type Stash } from "../git/git";
import { git } from "../git/git-output";
import {
  call_git_compare,
  call_git_parents,
  call_git_stash_apply,
  call_git_stash_drop,
  call_git_stash_pop,
  call_git_stash_push,
} from "../ipc/git";
import type { Call } from "../ipc/runner";
import { copyItem, showMenu } from "../menu";
import { DiffList, type TreeProps } from "./change-list";

const stashActions = [
  { label: "Apply", hint: "Bring the changes back and keep the stash", call: call_git_stash_apply },
  { label: "Pop", hint: "Bring the changes back and drop the stash", call: call_git_stash_pop },
  { label: "Drop…", hint: "Delete the stash, losing its changes", danger: true, call: call_git_stash_drop },
];

/* Asks for the stash's message (none: git's own) and whether untracked files go too; undefined on No. */
export function askStash() {
  let message = "";
  let untracked = false;
  return ask(
    "Stash the changes",
    <>
      <input
        type="text"
        aria-label="Stash message"
        placeholder="Message (optional)"
        autofocus
        onInput={(event) => (message = event.currentTarget.value)}
        onKeyDown={answerYesOnEnter}
      />
      <label>
        <input type="checkbox" onChange={(event) => (untracked = event.currentTarget.checked)} /> Include untracked
        files
      </label>
    </>,
  ).then((yes) => (yes ? call_git_stash_push(message.trim() || null, untracked) : undefined));
}

/* The untracked files are a commit of their own with no parent: they're new since git's empty tree. */
async function readStashDiffs(cwd: string, hash: string): Promise<Diff[]> {
  const compare = async (base: string, head: string) =>
    parseComparison(await git(cwd, call_git_compare(base, head))).map((change) => ({ cwd, base, head, change }));
  const [parent = "", , untracked] = await git(cwd, call_git_parents(hash));
  const tracked = await compare(parent, hash);
  return untracked ? [...tracked, ...(await compare("4b825dc642cb6eb9a060e54bf8d69288fbee4904", untracked))] : tracked;
}

type Props = TreeProps & {
  cwd: string;
  stash: Stash;
  onStash: (hash: string, start: (index: number) => Call) => Promise<unknown>;
  onDiff: (diff: Diff) => void;
  onOpenFile: (path: string) => void;
};

export function StashRow({ cwd, stash: { hash, message, age }, onStash, onDiff, onOpenFile, ...tree }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [diffs, setDiffs] = useState<Diff[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (expanded) {
      setError(undefined);
      readStashDiffs(cwd, hash).then(setDiffs, (failure: Error) => setError(failure.message));
    }
  }, [expanded]);
  const actions = stashActions.map(({ call, ...action }) => ({
    ...action,
    action: async () => {
      if (!action.danger || (await ask("Drop the stash", <>Drop “{message}”? Its changes are lost.</>))) {
        onStash(hash, call);
      }
    },
  }));
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click */}
      <div
        class="git-row"
        onContextMenu={(event) =>
          showMenu(event, "Stash actions", [...actions, "-", copyItem("Copy message", message)])
        }
      >
        <button class="section-row" title={message} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <span class="twisty">{expanded ? "▾" : "▸"}</span>
          <span class="row-name">{message}</span>
          <span class="row-meta age">{age}</span>
        </button>
        <span class="row-actions">
          {actions.map(({ label, hint, danger, action }) => (
            <button
              key={label}
              class={danger ? "stage worded danger" : "stage worded"}
              title={hint}
              aria-label={`${label} ${message}`}
              onClick={action}
            >
              {label}
            </button>
          ))}
        </span>
      </div>
      {expanded && (
        <div class="row-files">
          {error && (
            <p class="git-error" role="alert">
              {error}
            </p>
          )}
          {!error && !diffs && <p class="section-note">Getting its files…</p>}
          {!error && diffs && (
            <DiffList
              {...tree}
              name={hash}
              changes={diffs.map((diff) => diff.change)}
              onDiff={(change) => onDiff(diffs.find((diff) => diff.change === change)!)}
              onOpenFile={onOpenFile}
              opensFile={({ status }) => status !== "A" && status !== "D"}
            />
          )}
        </div>
      )}
    </>
  );
}
