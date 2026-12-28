import { useEffect, useState } from "preact/hooks";
import { type Commit, lastCommitReader } from "../git/git";
import { call_git_last_commits } from "../ipc/git";
import { kill } from "../ipc/runner";

/** The last commit of each of `entries` (project-relative paths inside `folder`), read from one `git log` that stops
    once they all have one. */
export function useLastCommits(cwd: string, folder: string, entries: string[]) {
  const [commits, setCommits] = useState(new Map<string, Commit>());
  const wanted = entries.join("\n");
  useEffect(() => {
    if (!wanted) {
      return;
    }
    const reader = lastCommitReader(wanted.split("\n"));
    let finished = false;
    const stop = () => {
      if (finished) {
        return;
      }
      finished = true;
      void started.then(({ id }) => kill(id)).catch(() => undefined);
    };
    const started = call_git_last_commits(folder || ".")(cwd, (event) => {
      if (finished || event.kind === "stderr") {
        return;
      }
      if (event.kind === "stdout") {
        reader.read(event.line);
      }
      if (event.kind === "exit") {
        finished = true;
      }
      if (finished || reader.done()) {
        setCommits(new Map(reader.commits));
      }
      if (!finished && reader.done()) {
        stop();
      }
    });
    started.catch(() => {
      finished = true;
    });
    return stop;
  }, [cwd, folder, wanted]);
  return commits;
}
