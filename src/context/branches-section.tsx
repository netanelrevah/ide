/* The Context drawer's Branches section: local and remote branches, the latest commit's first, with how far each is from
   its upstream and that commit's age; the filter searches both. A click only selects a row; its buttons, shown on hover
   and while selected, or its menu switch to the branch or delete it (git's refusal, with changes in the way, shows as
   it is). Listed only while the section is on screen, the remote ones only while opened or searched: a monorepo's
   thousands, on every git refresh, slowed the whole window. */
import { useEffect, useRef, useState } from "preact/hooks";
import { answerYesOnEnter, ask } from "../ask";
import { type Branch, relativeTime } from "../git/git";
import {
  call_git_branch_create,
  call_git_branch_delete,
  call_git_fetch,
  call_git_pull,
  call_git_remote_branch_delete,
  call_git_switch,
} from "../ipc/git";
import type { Call } from "../ipc/runner";
import { copyItem, showMenu } from "../menu";
import { ROWS_SHOWN } from "./git-section";
import { useOnScreen } from "./section";

type RunGit = (start: Call) => Promise<string | undefined>;
type Props = {
  list: (remote: boolean) => Promise<Branch[]>;
  /** Changes on every git refresh: the shown lists are listed again. */
  refreshed: number;
  /** Resolves to git's error, undefined when it succeeded. */
  onGit: RunGit;
};

async function createBranch(onGit: RunGit, startBranch: string | null, refusedName = "", refusal = ""): Promise<void> {
  let newName = refusedName;
  const yes = await ask(
    "New branch",
    <>
      From {startBranch ? <code>{startBranch}</code> : "the current commit"}, and switch to it.
      <input
        type="text"
        aria-label="Branch"
        placeholder="Branch"
        value={newName}
        autofocus
        onInput={(event) => (newName = event.currentTarget.value.trim())}
        onKeyDown={answerYesOnEnter}
      />
      {refusal && <span class="question-error">{refusal}</span>}
    </>,
  );
  if (!yes || !newName) {
    return;
  }
  const gitError = await onGit(call_git_branch_create(newName, startBranch));
  if (gitError) {
    await createBranch(onGit, startBranch, newName, gitError);
  }
}

async function deleteBranch(onGit: RunGit, { name, remote }: Branch) {
  if (remote) {
    const yes = await ask(
      "Delete the branch on the remote",
      <>
        Delete <code>{name}</code> on the remote, for everyone?
      </>,
    );
    return yes ? onGit(call_git_remote_branch_delete(name)) : undefined;
  }
  const yes = await ask(
    "Delete the branch",
    <>
      Delete the local branch <code>{name}</code>? The remote's stays.
    </>,
  );
  if (!yes) {
    return undefined;
  }
  const refused = await onGit(call_git_branch_delete(name, false));
  if (!refused?.includes("not fully merged")) {
    return refused;
  }
  const force = await ask(
    "Delete it anyway",
    <>
      <code>{name}</code> isn't merged. Delete it with its commits, losing them?
    </>,
  );
  return force ? onGit(call_git_branch_delete(name, true)) : undefined;
}

export function Branches({ list, refreshed, onGit }: Props) {
  const section = useRef<HTMLElement>(null);
  const onScreen = useOnScreen(section);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [localBranches, setLocalBranches] = useState<Branch[]>([]);
  const [remoteBranches, setRemoteBranches] = useState<Branch[]>([]);
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState(false);
  const showRemote = remoteOpen || filter !== "";
  useEffect(() => {
    if (onScreen) {
      list(false).then(setLocalBranches, () => undefined);
    }
  }, [onScreen, refreshed]);
  useEffect(() => {
    if (onScreen && showRemote) {
      list(true).then(setRemoteBranches, () => undefined);
    }
  }, [onScreen, showRemote, refreshed]);
  const run = (start: Call) => {
    setRunning(true);
    onGit(start)
      .then(setError)
      .finally(() => setRunning(false));
  };
  const matching = (branches: Branch[]) =>
    branches.filter((branch) => branch.name.toLowerCase().includes(filter.toLowerCase()));
  const rows = (branches: Branch[]) => (
    <>
      {branches.slice(0, ROWS_SHOWN).map((branch) => {
        const { name, current, remote, track, time } = branch;
        const switchToIt = () => run(call_git_switch(name, remote));
        const deleteIt = () => deleteBranch(onGit, branch).then(setError);
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click
          <div
            key={name}
            class="git-row"
            onContextMenu={(event) =>
              showMenu(event, "Branch actions", [
                !current && { label: "Switch to it", action: switchToIt },
                { label: "New branch from it…", action: () => createBranch(onGit, name) },
                "-",
                copyItem("Copy name", name),
                "-",
                !current && { label: remote ? "Delete on the remote…" : "Delete…", danger: true, action: deleteIt },
              ])
            }
          >
            <button class="section-row" title={name} aria-current={current}>
              <span class="stash-message">{name}</span>
              {track && (
                <span class="row-meta" title={track}>
                  {track.replace("ahead ", "↑").replace("behind ", "↓").replace(",", "")}
                </span>
              )}
              <span class="row-meta age">{relativeTime(time)}</span>
            </button>
            {!current && (
              <span class="stash-actions">
                <button class="stage worded" aria-label={`Switch to ${name}`} onClick={switchToIt}>
                  Switch
                </button>
                <button
                  class="stage"
                  title={remote ? "Delete on the remote" : "Delete"}
                  aria-label={`Delete ${name}`}
                  onClick={deleteIt}
                >
                  ×
                </button>
              </span>
            )}
          </div>
        );
      })}
      {branches.length > ROWS_SHOWN && <p class="section-note">… {branches.length - ROWS_SHOWN} more: filter them</p>}
    </>
  );
  const [shownLocal, shownRemote] = [matching(localBranches), matching(remoteBranches)];
  return (
    <section class="context-section" ref={section}>
      <h2 class="section-header">
        Branches
        <button disabled={running} title="Get what's new on the remotes" onClick={() => run(call_git_fetch)}>
          Fetch
        </button>
        <button
          disabled={running}
          title="Bring the remote's commits into this branch"
          onClick={() => run(call_git_pull)}
        >
          Pull
        </button>
        <button onClick={() => createBranch(onGit, null)}>New…</button>
      </h2>
      <input
        type="search"
        class="section-filter"
        aria-label="Filter branches"
        placeholder="Filter branches"
        value={filter}
        onInput={(event) => setFilter(event.currentTarget.value)}
      />
      <div class="section-body">
        {error && (
          <p class="git-error" role="alert">
            {error}
          </p>
        )}
        <div class="git-list-header">Local · {shownLocal.length}</div>
        {rows(shownLocal)}
        <button class="section-row" aria-expanded={showRemote} onClick={() => setRemoteOpen(!remoteOpen)}>
          <span class="twisty">{showRemote ? "▾" : "▸"}</span>
          Remote{showRemote && ` · ${shownRemote.length}`}
        </button>
        {showRemote && rows(shownRemote)}
      </div>
    </section>
  );
}
