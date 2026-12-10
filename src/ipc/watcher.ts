/* Typed wrappers for src-tauri/src/ipc/watcher.rs, same names as the Rust commands, and src-tauri/src/watcher.rs's
   events. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const watch = (cwd: string) => invoke<void>("watch", { cwd });
export const unwatch = (cwd: string) => invoke<void>("unwatch", { cwd });

/* `refresh` on `event` when it `concerns` us, and on window focus: notify drops a buffer overflow silently, so focus
   is the backstop. Gives the function that stops both. */
const onChange = <Payload>(event: string, concerns: (payload: Payload) => boolean, refresh: () => void) => {
  const stopping = listen<Payload>(event, ({ payload }) => {
    if (concerns(payload)) refresh();
  });
  addEventListener("focus", refresh);
  return () => {
    removeEventListener("focus", refresh);
    void stopping.then((stop) => stop());
  };
};

/** `refresh` when git's view of project `cwd` may have changed: a commit, a working-tree change, or window focus. */
export const onGitChanged = (cwd: string, refresh: () => void) =>
  onChange<string>("git-changed", (changed) => changed === cwd, refresh);

/** `refresh` when what git ignores in `folder` may have changed: a `.gitignore` in it or above it, or a repository-wide or
    global rule (""). No focus refresh: `onFilesChanged`'s re-lists the folder already. Gives the function that stops it. */
export const onIgnoreChanged = (cwd: string, folder: string, refresh: () => void) => {
  const stopping = listen<{ cwd: string; folders: string[] }>("ignore-changed", ({ payload }) => {
    if (payload.cwd === cwd && payload.folders.some((f) => f === "" || f === folder || folder.startsWith(`${f}/`)))
      refresh();
  });
  return () => void stopping.then((stop) => stop());
};

/** `refresh` when `folder`'s entries (project-relative, "/"-separated, "" for the root) may have changed. */
export const onFilesChanged = (cwd: string, folder: string, refresh: () => void) =>
  onChange<{ cwd: string; folders: string[] | null }>(
    "files-changed",
    (changed) => changed.cwd === cwd && (!changed.folders || changed.folders.includes(folder)),
    refresh,
  );
