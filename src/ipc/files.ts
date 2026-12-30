/* Typed wrappers for core/src/ipc/files.rs (pick_file: desktop/src/commands.rs), same names as the Rust commands. */
import { invoke } from "@tauri-apps/api/core";

/** Native picker starting in `root`; null when cancelled. */
export const pick_file = (root: string) => invoke<string | null>("pick_file", { root });
/** Refused when `path` lies outside `root`. */
export const read_file = (root: string, path: string) => invoke<string>("read_file", { root, path });
/** Removes the file for good; refused for a folder or a path outside `root`. */
export const delete_file = (root: string, path: string) => invoke<void>("delete_file", { root, path });
/** An empty file or folder in an existing one; refused when something is there. */
export const create_path = (root: string, path: string, folder: boolean) =>
  invoke<void>("create_path", { root, path, folder });
/** Refused when `to` exists. */
export const rename_path = (root: string, from: string, to: string) => invoke<void>("rename_path", { root, from, to });
/** Of `paths`, the ones that aren't files inside `root`. */
export const missing_files = (root: string, paths: string[]) => invoke<string[]>("missing_files", { root, paths });
/** `modified`: Unix milliseconds. */
export type DirEntry = [name: string, folder: boolean, modified: number];
/** A folder's entries: folders first, each by name; `path` "" is `root` itself. */
export const list_dir = (root: string, path: string) => invoke<DirEntry[]>("list_dir", { root, path });
/** The git-ignored folders the search looks into anyway (the project's `.ignore`), project-relative. */
export const searched_folders = (root: string) => invoke<string[]>("searched_folders", { root });
export const set_searched = (root: string, folder: string, searched: boolean) =>
  invoke<void>("set_searched", { root, folder, searched });
/** Overwrites an existing file; refused outside `root`, and, given `expected`, when the file no longer holds it. */
export const write_file = (root: string, path: string, text: string, expected: string | null) =>
  invoke<void>("write_file", { root, path, text, expected });
