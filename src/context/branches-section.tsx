/* The Context drawer's Branches section: local and remote branches with how far each is from its upstream; a click
   switches to one (git's refusal, with changes in the way, shows as it is). Push pushes the checked-out branch, Force
   push does it with a lease, after asking. Listed only while the section is on screen, the remote ones only while
   opened: a monorepo's thousands, on every git refresh, slowed the whole window. */
import { useEffect, useRef, useState } from "preact/hooks";
import { ask } from "../ask";
import type { Branch } from "../git/git";
import { call_git_push, call_git_switch } from "../ipc/git";
import type { Call } from "../ipc/runner";
import { copyItem, showMenu } from "../menu";

type Props = {
  list: (remote: boolean) => Promise<Branch[]>;
  /** Changes on every git refresh: the shown lists are listed again. */
  refreshed: number;
  /** Resolves to git's error, undefined when it succeeded. */
  onGit: (start: Call) => Promise<string | undefined>;
};

export function Branches({ list, refreshed, onGit }: Props) {
  const section = useRef<HTMLElement>(null);
  const [onScreen, setOnScreen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [local, setLocal] = useState<Branch[]>([]);
  const [remote, setRemote] = useState<Branch[]>([]);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)!.isIntersecting));
    observer.observe(section.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (onScreen) list(false).then(setLocal, () => undefined);
  }, [onScreen, refreshed]);
  useEffect(() => {
    if (onScreen && remoteOpen) list(true).then(setRemote, () => undefined);
  }, [onScreen, remoteOpen, refreshed]);
  const [error, setError] = useState<string>();
  const run = (start: Call) => onGit(start).then(setError);
  const forcePush = () =>
    ask(
      "Force push",
      <>Force push the checked-out branch, overwriting what the remote holds past what you fetched?</>,
    ).then((yes) => {
      if (yes) run(call_git_push(true));
    });
  const rows = (branches: Branch[]) =>
    branches.map(({ name, current, remote, track }) => (
      <button
        key={name}
        class="section-row"
        title={name}
        aria-current={current}
        onClick={() => {
          if (!current) run(call_git_switch(name, remote));
        }}
        onContextMenu={(e) =>
          showMenu(e, "Branch actions", [
            !current && { label: "Switch to it", action: () => run(call_git_switch(name, remote)) },
            current && { label: "Push", action: () => run(call_git_push(false)) },
            current && { label: "Force push…", danger: true, action: forcePush },
            "-",
            copyItem("Copy name", name),
          ])
        }
      >
        <span class="stash-message">{name}</span>
        <span class="row-meta">{track}</span>
      </button>
    ));
  return (
    <section class="context-section" ref={section}>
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
        <div class="git-list-header">Local · {local.length}</div>
        {rows(local)}
        <button class="section-row" aria-expanded={remoteOpen} onClick={() => setRemoteOpen(!remoteOpen)}>
          <span class="twisty">{remoteOpen ? "▾" : "▸"}</span>
          Remote{remoteOpen && ` · ${remote.length}`}
        </button>
        {remoteOpen && rows(remote)}
      </div>
    </section>
  );
}
