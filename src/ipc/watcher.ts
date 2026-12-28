/* Typed wrappers for core/src/ipc/watcher.rs, same names as the Rust commands, and core/src/watcher.rs's
   events. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const watch = (cwd: string) => invoke<void>("watch", { cwd });
export const unwatch = (cwd: string) => invoke<void>("unwatch", { cwd });

const REFRESH_GAP_MS = 1000;

/* `refresh` on `event` when it `concerns` us, and on window focus: notify drops a buffer overflow silently, so focus
   is the backstop. At most one a second, the last call kept: a build or an agent writing all the time would run git
   back to back. Gives the function that stops both. */
const onChange = <Payload>(event: string, concerns: (payload: Payload) => boolean, refresh: () => void) => {
  let last = 0;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const later = () => {
    pending ??= setTimeout(
      () => {
        pending = undefined;
        last = Date.now();
        refresh();
      },
      Math.max(0, last + REFRESH_GAP_MS - Date.now()),
    );
  };
  const stopping = listen<Payload>(event, ({ payload }) => {
    if (concerns(payload)) {
      later();
    }
  });
  addEventListener("focus", later);
  return () => {
    clearTimeout(pending);
    removeEventListener("focus", later);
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
    const affects = (changed: string) => changed === "" || changed === folder || folder.startsWith(`${changed}/`);
    if (payload.cwd === cwd && payload.folders.some(affects)) {
      refresh();
    }
  });
  return () => void stopping.then((stop) => stop());
};

const onFoldersChanged = (cwd: string, concerns: (folder: string) => boolean, refresh: () => void) =>
  onChange<{ cwd: string; folders: string[] | null }>(
    "files-changed",
    (changed) => changed.cwd === cwd && (!changed.folders || changed.folders.some(concerns)),
    refresh,
  );

/** `refresh` when `folder`'s entries (project-relative, "/"-separated, "" for the root) may have changed. */
export const onFilesChanged = (cwd: string, folder: string, refresh: () => void) =>
  onFoldersChanged(cwd, (changed) => changed === folder, refresh);

/** `refresh` when `file` (project-relative, "/"-separated) may have changed: an entry of its folder or of one above it,
    as renaming a folder reports only the folder. */
export const onFileChanged = (cwd: string, file: string, refresh: () => void) =>
  onFoldersChanged(cwd, (changed) => changed === "" || file.startsWith(`${changed}/`), refresh);
