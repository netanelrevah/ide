/* The Context drawer's Branches section: local and remote branches with how far each is from its upstream; a click
   switches to one (git's refusal, with changes in the way, shows as it is). Push pushes the checked-out branch, Force
   push does it with a lease, after asking. */
import { useState } from "preact/hooks";
import { ask } from "../ask";
import type { Branch } from "../git/git";
import { call_git_push, call_git_switch } from "../ipc/git";
import type { Call } from "../ipc/runner";

type Props = {
  branches: Branch[];
  /** Resolves to git's error, undefined when it succeeded. */
  onGit: (start: Call) => Promise<string | undefined>;
};

export function Branches({ branches, onGit }: Props) {
  const [error, setError] = useState<string>();
  const run = (start: Call) => onGit(start).then(setError);
  const forcePush = () =>
    ask(
      "Force push",
      <>Force push the checked-out branch, overwriting what the remote holds past what you fetched?</>,
    ).then((yes) => {
      if (yes) run(call_git_push(true));
    });
  const list = (label: string, remote: boolean) => {
    const shown = branches.filter((branch) => branch.remote === remote);
    return (
      <>
        <div class="git-list-header">
          {label} · {shown.length}
        </div>
        {shown.map(({ name, current, track }) => (
          <button
            key={name}
            class="section-row"
            title={name}
            aria-current={current}
            onClick={() => {
              if (!current) run(call_git_switch(name, remote));
            }}
          >
            <span class="stash-message">{name}</span>
            <span class="row-meta">{track}</span>
          </button>
        ))}
      </>
    );
  };
  return (
    <section class="context-section">
      <h2 class="section-header">
        Branches
        <button onClick={() => run(call_git_push(false))}>Push</button>
        <button onClick={forcePush}>Force push</button>
      </h2>
      <div class="section-body">
        {error && (
          <p class="git-error" role="alert">
            {error}
          </p>
        )}
        {list("Local", false)}
        {list("Remote", true)}
      </div>
    </section>
  );
}
