/* The Context drawer's Git section: staged and unstaged files, the open one highlighted, each with a hover button that
   moves it to the other list; ⋮ shows them as a folder tree (folders first, like Files), where a folder's button moves
   all of it. Stashes under them: a click shows one's diff in git outputs, its hover buttons apply, pop or drop it;
   "Stash" on Changes' label stashes both lists. The commit box at the bottom commits what's staged. A string status
   is git's error, but outside a repository it offers `git init` instead. */
import { Fragment, type ComponentChildren } from "preact";
import { useId, useRef, useState } from "preact/hooks";
import { answerYesOnEnter, ask } from "../ask";
import { changeTree, type Change, type ChangeFolder, type Stash, type Status } from "../git/git";
import {
  call_git_add,
  call_git_commit,
  call_git_reset,
  call_git_stash_apply,
  call_git_stash_drop,
  call_git_stash_pop,
  call_git_stash_push,
  call_git_stash_show,
} from "../ipc/git";
import type { Call } from "../ipc/runner";
import { commandKey } from "../keymap";
import { copyItem, showMenu } from "../menu";
import { indent, toggled } from "./section";

const ROWS_SHOWN = 500; // per list: a lost .gitignore lists tens of thousands, too many rows to render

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

const moreIcon = (
  <svg class="icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    {[3.5, 8, 12.5].map((y) => (
      <circle key={y} cx="8" cy={y} r="1.3" />
    ))}
  </svg>
);

/* Opens on press: the press blurs the editor, which saves, and the list refreshed after it may shift a row under
   the pointer before the click lands. A keyboard click (detail 0) opens too. */
function ChangeRow({
  change,
  open,
  grouped,
  depth,
  onOpen,
}: {
  change: Change;
  open: boolean;
  grouped: boolean;
  depth: number;
  onOpen: () => void;
}) {
  const slash = change.path.lastIndexOf("/");
  return (
    <button
      class="section-row"
      style={indent(depth)}
      aria-current={open}
      onMouseDown={(e) => e.button === 0 && onOpen()}
      onClick={(e) => e.detail === 0 && onOpen()}
    >
      <span class={`git-status ${change.status}`}>{change.status}</span>
      <span>{change.path.slice(slash + 1)}</span>
      <span class="row-secondary">{!grouped && change.path.slice(0, Math.max(slash, 0))}</span>
      {change.added !== undefined && (
        <span class="row-meta">
          <span class="added">+{change.added}</span> <span class="deleted">−{change.deleted}</span>
        </span>
      )}
    </button>
  );
}

type GitProps = {
  status?: Status | string;
  open: string;
  onOpen: (path: string) => void;
  onInit: () => void;
  /** Resolves to git's error, undefined when it succeeded. */
  onGit: (start: Call) => Promise<string | undefined>;
  stashes: Stash[];
  /** As `onGit`, on the stash `hash` at its index now. */
  onStash: (hash: string, start: (index: number) => Call) => Promise<string | undefined>;
  onShowOutputs: () => void;
  byDirectory?: boolean;
  onByDirectory?: (byDirectory: boolean) => void;
  /** Collapsed folders of the tree, as `list:path` ("Staged:src/ui"). */
  collapsed?: string[];
  onCollapsed?: (collapsed: string[]) => void;
  actions?: ComponentChildren;
};

// A list's move to the other list: for one path, or all with null.
const staging = {
  Staged: { label: "Unstage", sign: "−", call: call_git_reset },
  Changes: { label: "Stage", sign: "+", call: call_git_add },
};

// A stash row's hover buttons; drop asks first.
const stashActions = [
  { label: "Apply", sign: "↓", call: call_git_stash_apply },
  { label: "Pop", sign: "⇣", call: call_git_stash_pop },
  { label: "Drop", sign: "×", call: call_git_stash_drop },
];

/* Asks for the stash's message (none: git's own) and whether untracked files go too; undefined on No. */
function askStash() {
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
        onInput={(e) => (message = e.currentTarget.value)}
        onKeyDown={answerYesOnEnter}
      />
      <label>
        <input type="checkbox" onChange={(e) => (untracked = e.currentTarget.checked)} /> Include untracked files
      </label>
    </>,
  ).then((yes) => (yes ? call_git_stash_push(message.trim() || null, untracked) : undefined));
}

export function Git({
  status,
  open,
  onOpen,
  onInit,
  onGit,
  stashes,
  onStash,
  onShowOutputs,
  byDirectory = false,
  onByDirectory,
  collapsed = [],
  onCollapsed,
  actions,
}: GitProps) {
  const menu = useRef<HTMLDivElement>(null);
  const anchor = `--git-more-${useId()}`;
  const [message, setMessage] = useState("");
  // The last git operation's error, over the commit box until the next one or an edit of the message.
  const [error, setError] = useState<string>();
  const report = (result: Promise<string | undefined>) =>
    result.then((e) => {
      setError(e);
      return !e;
    });
  const run = (start: Call) => report(onGit(start));
  const showStash = (hash: string) => {
    report(onStash(hash, call_git_stash_show));
    onShowOutputs();
  };
  const runOnStash = async (hash: string, message: string, { label, call }: (typeof stashActions)[number]) => {
    if (label !== "Drop" || (await ask("Drop the stash", <>Drop “{message}”?</>))) report(onStash(hash, call));
  };
  const anyChange = typeof status === "object" && status.staged.length + status.changes.length > 0;
  const list = (label: keyof typeof staging, changes: Change[]) => {
    const { label: move, sign, call } = staging[label];
    const shown = changes.slice(0, ROWS_SHOWN);
    const stage = (path: string, name: string) => (
      <button class="stage" title={move} aria-label={`${move} ${name}`} onClick={() => run(call(path))}>
        {sign}
      </button>
    );
    const row = (c: Change, depth = 0) => (
      // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click
      <div
        key={c.path}
        class="git-row"
        onContextMenu={(e) =>
          showMenu(e, "Change actions", [
            { label: "Open", action: () => onOpen(c.path) },
            { label: move, action: () => run(call(c.path)) },
            "-",
            copyItem("Copy name", c.path.split("/").at(-1)!),
            copyItem("Copy path", c.path),
          ])
        }
      >
        <ChangeRow
          change={c}
          open={c.path === open}
          grouped={byDirectory}
          depth={depth}
          onOpen={() => onOpen(c.path)}
        />
        {stage(c.path, c.path)}
      </div>
    );
    const contents = ({ folders, changes }: ChangeFolder, depth: number): ComponentChildren => (
      <>
        {folders.map((folder) => {
          const key = `${label}:${folder.path}`;
          const expanded = !collapsed.includes(key);
          return (
            <Fragment key={folder.path}>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click */}
              <div
                class="git-row"
                onContextMenu={(e) =>
                  showMenu(e, "Folder actions", [
                    { label: `${move} all in it`, action: () => run(call(folder.path)) },
                    copyItem("Copy path", folder.path),
                  ])
                }
              >
                <button
                  class="section-row"
                  style={indent(depth)}
                  aria-expanded={expanded}
                  onClick={() => onCollapsed?.(toggled(collapsed, key))}
                >
                  <span class="twisty">{expanded ? "▾" : "▸"}</span>
                  {folder.name}
                </button>
                {stage(folder.path, `${folder.path}/`)}
              </div>
              {expanded && contents(folder, depth + 1)}
            </Fragment>
          );
        })}
        {changes.map((c) => row(c, depth))}
      </>
    );
    return (
      <>
        <div class="git-list-header">
          {label} · {changes.length}
          {label === "Changes" && anyChange && (
            <button
              class="stage stash"
              title="Stash the staged and unstaged changes"
              onClick={() => askStash().then((start) => start && run(start))}
            >
              Stash
            </button>
          )}
          {changes.length > 0 && (
            <button class="stage" title={`${move} all`} aria-label={`${move} all`} onClick={() => run(call(null))}>
              {sign}
            </button>
          )}
        </div>
        {byDirectory ? contents(changeTree(shown), 0) : shown.map((c) => row(c))}
        {changes.length > shown.length && <p class="section-note">… {changes.length - shown.length} more</p>}
      </>
    );
  };
  return (
    <section class="context-section">
      <h2 class="section-header">
        {gitIcon}Git{typeof status === "object" && <span class="detail">{status.branch}</span>}
        {actions}
        {onByDirectory && (
          <button
            aria-label="Git view options"
            aria-haspopup="menu"
            style={{ "anchor-name": anchor }}
            onClick={() => menu.current?.togglePopover()}
          >
            {moreIcon}
          </button>
        )}
      </h2>
      {onByDirectory && (
        <div
          class="menu git-menu"
          popover="auto"
          ref={menu}
          role="menu"
          aria-label="Git view options"
          style={{ "position-anchor": anchor }}
        >
          <button
            class="menu-item"
            role="menuitemcheckbox"
            aria-checked={byDirectory}
            onClick={() => {
              menu.current?.hidePopover();
              onByDirectory(!byDirectory);
            }}
          >
            <span class="check">{byDirectory && "✓"}</span>Group by directory
          </button>
        </div>
      )}
      <div class="section-body">
        {typeof status === "string" ? (
          status.includes("not a git repository") ? (
            <p class="section-note">
              Not a Git repository.{" "}
              <button class="hint" onClick={onInit}>
                Initialize one…
              </button>
            </p>
          ) : (
            <p class="section-note">{status}</p>
          )
        ) : (
          status && (
            <>
              {list("Staged", status.staged)}
              {list("Changes", status.changes)}
              {stashes.length > 0 && <div class="git-list-header">Stashes · {stashes.length}</div>}
              {stashes.map(({ hash, age, message }) => (
                // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click
                <div
                  key={hash}
                  class="git-row"
                  onContextMenu={(e) =>
                    showMenu(e, "Stash actions", [
                      { label: "Show the diff", action: () => showStash(hash) },
                      ...stashActions.map((action) => ({
                        label: action.label === "Drop" ? "Drop…" : action.label,
                        danger: action.label === "Drop",
                        action: () => runOnStash(hash, message, action),
                      })),
                      "-",
                      copyItem("Copy message", message),
                    ])
                  }
                >
                  <button class="section-row" title={message} onClick={() => showStash(hash)}>
                    <span class="stash-message">{message}</span>
                    <span class="row-meta">{age}</span>
                  </button>
                  <span class="stash-actions">
                    {stashActions.map((action) => (
                      <button
                        key={action.label}
                        class="stage"
                        title={action.label}
                        aria-label={`${action.label} ${message}`}
                        onClick={() => runOnStash(hash, message, action)}
                      >
                        {action.sign}
                      </button>
                    ))}
                  </span>
                </div>
              ))}
            </>
          )
        )}
      </div>
      {typeof status === "object" && (
        <form
          class="commit-box"
          onSubmit={(e) => {
            e.preventDefault();
            run(call_git_commit(message)).then((done) => done && setMessage(""));
          }}
        >
          {error && (
            <p class="git-error" role="alert">
              {error}
            </p>
          )}
          <textarea
            aria-label="Commit message"
            placeholder="Commit message"
            value={message}
            onInput={(e) => {
              setMessage(e.currentTarget.value);
              setError(undefined);
            }}
            onKeyDown={(e) =>
              commandKey(e) && e.key === "Enter" && e.currentTarget.form!.querySelector("button")!.click()
            }
          />
          <button class="commit" disabled={!status.staged.length || !message.trim()}>
            Commit
          </button>
        </form>
      )}
    </section>
  );
}
