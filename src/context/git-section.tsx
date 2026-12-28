/* The Context drawer's Git section: staged and unstaged files, the open one highlighted, each with a hover button that
   moves it to the other list; ⋮ shows them as a folder tree (folders first, like Files), where a folder's button moves
   all of it. Stashes under them: a click shows one's diff in git outputs, its hover buttons apply, pop or drop it;
   "Stash" on Changes' label stashes both lists. The commit box at the bottom commits what's staged; beside Commit, Push
   counts the commits it sends (Publish for a branch with no upstream) and its ▾ force pushes with a lease, after
   asking. A string status is git's error, but outside a repository it offers `git init` instead. */
import { type ComponentChildren, Fragment } from "preact";
import { useId, useRef, useState } from "preact/hooks";
import { answerYesOnEnter, ask } from "../ask";
import { type Change, type ChangeFolder, changeTree, type Stash, type Status } from "../git/git";
import {
  call_git_add,
  call_git_commit,
  call_git_push,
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
import { indentRow, toggleItem } from "./section";

export const ROWS_SHOWN = 500; // per list: a lost .gitignore lists tens of thousands, too many rows to render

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
export function ChangeRow({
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
      style={indentRow(depth)}
      aria-current={open}
      onMouseDown={(event) => event.button === 0 && onOpen()}
      onClick={(event) => event.detail === 0 && onOpen()}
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
  picker?: ComponentChildren;
  /** Compared with another point than the last commit: its files, in place of the lists and the commit box. */
  compared?: ComponentChildren;
};

type PushCallback = (force: boolean) => Promise<unknown>;

// A list's move to the other list: for one path, or all with null.
const staging = {
  Staged: { label: "Unstage", sign: "−", call: call_git_reset },
  Changes: { label: "Stage", sign: "+", call: call_git_add },
};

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

function PushButtons({ branch, upstream, onPush }: Pick<Status, "branch" | "upstream"> & { onPush: PushCallback }) {
  const [pushing, setPushing] = useState(false);
  if (upstream === undefined) {
    return null;
  }
  const push = (force: boolean) => {
    setPushing(true);
    onPush(force).finally(() => setPushing(false));
  };
  const askForcePush = () =>
    ask("Force push", <>Force push {branch}, overwriting what the remote holds past what you fetched?</>).then(
      (yes) => yes && push(true),
    );
  const { ahead, behind } = upstream ?? { ahead: 0, behind: 0 };
  const idleLabel = upstream ? "Push" : "Publish";
  return (
    <>
      <button
        type="button"
        class="push"
        disabled={pushing || (upstream !== null && ahead === 0)}
        title={
          upstream
            ? `${ahead} to push, ${behind} on the remote you don't have (as last fetched)`
            : `Push ${branch} to the remote for the first time`
        }
        onClick={() => push(false)}
      >
        {pushing ? "Pushing…" : idleLabel}
        {ahead > 0 && ` ↑${ahead}`}
        {behind > 0 && ` ↓${behind}`}
      </button>
      {upstream && (
        <button
          type="button"
          class="push"
          aria-label="More push actions"
          aria-haspopup="menu"
          disabled={pushing}
          onClick={(event) =>
            showMenu(event, "Push actions", [{ label: "Force push…", danger: true, action: askForcePush }])
          }
        >
          ▾
        </button>
      )}
    </>
  );
}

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
  picker,
  compared,
}: GitProps) {
  const menu = useRef<HTMLDivElement>(null);
  const anchor = `--git-more-${useId()}`;
  const [message, setMessage] = useState("");
  // The last git operation's error, over the commit box until the next one or an edit of the message.
  const [error, setError] = useState<string>();
  const report = (result: Promise<string | undefined>) =>
    result.then((gitError) => {
      setError(gitError);
      return !gitError;
    });
  const run = (start: Call) => report(onGit(start));
  const showStash = (hash: string) => {
    report(onStash(hash, call_git_stash_show));
    onShowOutputs();
  };
  const runOnStash = async (stash: Stash, { label, call }: (typeof stashActions)[number]) => {
    if (label !== "Drop" || (await ask("Drop the stash", <>Drop “{stash.message}”?</>))) {
      report(onStash(stash.hash, call));
    }
  };
  const anyChange = typeof status === "object" && status.staged.length + status.changes.length > 0;
  const renderList = (label: keyof typeof staging, changes: Change[]) => {
    const { label: move, sign, call } = staging[label];
    const shown = changes.slice(0, ROWS_SHOWN);
    const renderMoveButton = (path: string, name: string) => (
      <button class="stage" title={move} aria-label={`${move} ${name}`} onClick={() => run(call(path))}>
        {sign}
      </button>
    );
    const renderChange = (change: Change, depth = 0) => (
      // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click
      <div
        key={change.path}
        class="git-row"
        onContextMenu={(event) =>
          showMenu(event, "Change actions", [
            { label: "Open", action: () => onOpen(change.path) },
            { label: move, action: () => run(call(change.path)) },
            "-",
            copyItem("Copy name", change.path.split("/").at(-1)!),
            copyItem("Copy path", change.path),
          ])
        }
      >
        <ChangeRow
          change={change}
          open={change.path === open}
          grouped={byDirectory}
          depth={depth}
          onOpen={() => onOpen(change.path)}
        />
        {renderMoveButton(change.path, change.path)}
      </div>
    );
    const renderFolder = (parent: ChangeFolder, depth: number): ComponentChildren => (
      <>
        {parent.folders.map((folder) => {
          const key = `${label}:${folder.path}`;
          const expanded = !collapsed.includes(key);
          return (
            <Fragment key={folder.path}>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click */}
              <div
                class="git-row"
                onContextMenu={(event) =>
                  showMenu(event, "Folder actions", [
                    { label: `${move} all in it`, action: () => run(call(folder.path)) },
                    copyItem("Copy path", folder.path),
                  ])
                }
              >
                <button
                  class="section-row"
                  style={indentRow(depth)}
                  aria-expanded={expanded}
                  onClick={() => onCollapsed?.(toggleItem(collapsed, key))}
                >
                  <span class="twisty">{expanded ? "▾" : "▸"}</span>
                  {folder.name}
                </button>
                {renderMoveButton(folder.path, `${folder.path}/`)}
              </div>
              {expanded && renderFolder(folder, depth + 1)}
            </Fragment>
          );
        })}
        {parent.changes.map((change) => renderChange(change, depth))}
      </>
    );
    return (
      <>
        <div class="git-list-header">
          {label} · {changes.length}
          {label === "Changes" && anyChange && (
            <button
              class="stage worded"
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
        {byDirectory ? renderFolder(changeTree(shown), 0) : shown.map((change) => renderChange(change))}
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
      {typeof status === "object" && picker}
      {compared}
      <div class="section-body" hidden={!!compared}>
        {typeof status === "string" && <StatusError error={status} onInit={onInit} />}
        {typeof status === "object" && (
          <>
            {renderList("Staged", status.staged)}
            {renderList("Changes", status.changes)}
            {stashes.length > 0 && <div class="git-list-header">Stashes · {stashes.length}</div>}
            {stashes.map((stash) => (
              // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click
              <div
                key={stash.hash}
                class="git-row"
                onContextMenu={(event) =>
                  showMenu(event, "Stash actions", [
                    { label: "Show the diff", action: () => showStash(stash.hash) },
                    ...stashActions.map((action) => ({
                      label: action.label === "Drop" ? "Drop…" : action.label,
                      danger: action.label === "Drop",
                      action: () => runOnStash(stash, action),
                    })),
                    "-",
                    copyItem("Copy message", stash.message),
                  ])
                }
              >
                <button class="section-row" title={stash.message} onClick={() => showStash(stash.hash)}>
                  <span class="stash-message">{stash.message}</span>
                  <span class="row-meta">{stash.age}</span>
                </button>
                <span class="stash-actions">
                  {stashActions.map((action) => (
                    <button
                      key={action.label}
                      class="stage"
                      title={action.label}
                      aria-label={`${action.label} ${stash.message}`}
                      onClick={() => runOnStash(stash, action)}
                    >
                      {action.sign}
                    </button>
                  ))}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
      {typeof status === "object" && !compared && (
        <form
          class="commit-box"
          onSubmit={(event) => {
            event.preventDefault();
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
            onInput={(event) => {
              setMessage(event.currentTarget.value);
              setError(undefined);
            }}
            onKeyDown={(event) =>
              commandKey(event) && event.key === "Enter" && event.currentTarget.form!.querySelector("button")!.click()
            }
          />
          <div class="commit-actions">
            <button class="commit" disabled={!status.staged.length || !message.trim()}>
              Commit
            </button>
            <PushButtons {...status} onPush={(force) => run(call_git_push(force))} />
          </div>
        </form>
      )}
    </section>
  );
}
