/* Typed wrappers for core/src/ipc/modules.rs, same names as the Rust commands, and its `modules-changed`. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type WorkspaceKind = "go" | "python";
/** A workspace's modules, as folders relative to the checkout; `required`: the inactive ones the active ones need. */
export type Workspace = { kind: WorkspaceKind; active: string[]; inactive: string[]; required: string[] };

export const workspaces = (root: string) => invoke<Workspace[]>("workspaces", { root });
/** For the project of `root` and all its worktrees. `modules` null: all, those added later too. */
export const set_active_modules = (root: string, kind: WorkspaceKind, modules: string[] | null) =>
  invoke<void>("set_active_modules", { root, kind, modules });
/** Calls `onChange` on every change of some project's active modules. Gives the function that stops it. */
export const onModulesChanged = (onChange: () => void) => {
  const stopping = listen("modules-changed", onChange);
  return () => void stopping.then((stop) => stop());
};

/** A list in the project's own `file` that can exclude a path. */
export type ExcludeList = { list: "gitignore" | "ignore" | "ty" | "ruff"; file: string; excluded: boolean };
export const excludes = (root: string, path: string) => invoke<ExcludeList[]>("excludes", { root, path });
export const set_excluded = (root: string, path: string, list: ExcludeList["list"], excluded: boolean) =>
  invoke<void>("set_excluded", { root, path, list, excluded });
