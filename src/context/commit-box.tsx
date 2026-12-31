/* The commit box under Changes: it commits what's staged, or everything when nothing is; its ▾ commits everything or
   amends. Beside it the branch's next step with the remote: Pull while it holds commits the branch doesn't, else Push,
   or Publish for a branch with no upstream; its ▾ force pushes with a lease, after asking. */
import { useState } from "preact/hooks";
import { ask } from "../ask";
import type { Status } from "../git/git";
import { call_git_add, call_git_commit, call_git_pull, call_git_push, type GitOperation } from "../ipc/git";
import type { Call } from "../ipc/runner";
import { commandKey } from "../keymap";
import { showMenu } from "../menu";
import { useRemembered } from "../remembered";

/* Resolves to whether git succeeded. */
type Run = (start: Call) => Promise<boolean>;

function RemoteButtons({ branch, upstream, onRun }: Pick<Status, "branch" | "upstream"> & { onRun: Run }) {
  const [running, setRunning] = useState<string>();
  if (upstream === undefined) {
    return null;
  }
  const start = (label: string, call: Call) => {
    setRunning(label);
    onRun(call).finally(() => setRunning(undefined));
  };
  const { ahead, behind } = upstream ?? { ahead: 0, behind: 0 };
  const push = { label: upstream ? "Push" : "Publish", runningLabel: "Pushing…", call: call_git_push(false) };
  const next = behind > 0 ? { label: "Pull", runningLabel: "Pulling…", call: call_git_pull } : push;
  const askForcePush = () =>
    ask("Force push", <>Force push {branch}, overwriting what the remote holds past what you fetched?</>).then(
      (yes) => yes && start("Pushing…", call_git_push(true)),
    );
  return (
    <>
      <button
        type="button"
        class="push"
        disabled={!!running || (upstream !== null && ahead + behind === 0)}
        title={
          upstream
            ? `${ahead} to push, ${behind} on the remote you don't have (as last fetched)${behind > 0 ? ": pull first" : ""}`
            : `Push ${branch} to the remote for the first time`
        }
        onClick={() => start(next.runningLabel, next.call)}
      >
        {running ?? next.label}
        {behind > 0 && ` ↓${behind}`}
        {ahead > 0 && ` ↑${ahead}`}
      </button>
      {upstream && (
        <button
          type="button"
          class="push"
          aria-label="More push actions"
          aria-haspopup="menu"
          disabled={!!running}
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

type Props = {
  cwd: string;
  status: Status;
  operation?: GitOperation | null;
  /** The last git operation's. */
  error?: string;
  onRun: Run;
  onEdit: () => void;
};

export function CommitBox({ cwd, status, operation, error, onRun, onEdit }: Props) {
  const [message, setMessage] = useRemembered(`commit-message:${cwd}`, "");
  const [committing, setCommitting] = useState(false);
  const { conflicts, staged, changes, upstream } = status;
  const everything = !operation && staged.length === 0;
  const anything = conflicts.length + staged.length + changes.length > 0;
  const explainBlocked = () => {
    if (conflicts.length > 0) {
      return "Resolve the conflicts to commit.";
    }
    if (operation) {
      return "";
    }
    return anything ? !message.trim() && "Write a message to commit." : "Nothing to commit.";
  };
  const blocked = explainBlocked();
  const commit = async (all: boolean, amend: boolean) => {
    setCommitting(true);
    const done =
      (!all || (await onRun(call_git_add(null)))) &&
      (await onRun(call_git_commit(message.trim() ? message : null, amend)));
    setCommitting(false);
    if (done) {
      setMessage("");
    }
  };
  const askAmend = async () => {
    const pushed = upstream?.ahead === 0;
    if (
      !pushed ||
      (await ask(
        "Amend a pushed commit",
        <>The remote has the last commit: only a force push replaces it. Amend it?</>,
      ))
    ) {
      commit(everything, true);
    }
  };
  return (
    <form
      class="commit-box"
      onSubmit={(event) => {
        event.preventDefault();
        commit(everything, false);
      }}
    >
      {error && (
        <p class="git-error" role="alert">
          {error}
        </p>
      )}
      {(anything || operation || message) && (
        <>
          <textarea
            aria-label="Commit message"
            placeholder={operation ? "Commit message (git's own when empty)" : "Commit message"}
            value={message}
            onInput={(event) => {
              setMessage(event.currentTarget.value);
              onEdit();
            }}
            onKeyDown={(event) =>
              commandKey(event) && event.key === "Enter" && event.currentTarget.form!.querySelector("button")!.click()
            }
          />
          {blocked && <span class="commit-hint">{blocked}</span>}
        </>
      )}
      <div class="commit-actions">
        {(anything || operation || message) && (
          <button
            class="commit"
            disabled={!!blocked || committing}
            title={everything ? "Commit every change, the untracked files too" : "Commit the staged changes"}
          >
            {committing && "Committing…"}
            {!committing && (everything ? "Commit all" : "Commit")}
          </button>
        )}
        {anything && !operation && (
          <button
            type="button"
            aria-label="More commit actions"
            aria-haspopup="menu"
            disabled={committing || conflicts.length > 0}
            onClick={(event) =>
              showMenu(event, "Commit actions", [
                !everything &&
                  changes.length > 0 &&
                  !blocked && { label: "Commit all", action: () => commit(true, false) },
                { label: everything ? "Amend the last commit with all" : "Amend the last commit", action: askAmend },
              ])
            }
          >
            ▾
          </button>
        )}
        <RemoteButtons {...status} onRun={onRun} />
      </div>
    </form>
  );
}
