/* Typed wrappers for core/src/ipc/projects.rs (the pickers and the cursor's window: desktop/src/commands.rs),
   same names as the Rust commands. */
import { invoke } from "@tauri-apps/api/core";

export const pick_project = () => invoke<void>("pick_project");
/** `newWindow`: a window of its own even when called from a project window. */
export const open_project = (path: string, newWindow = false) => invoke<void>("open_project", { path, newWindow });
/** Project window label → its projects in tab order. */
export const project_windows = () => invoke<Record<string, string[]>>("project_windows");
/** The project window on top under the cursor, where a dragged tab drops. */
export const project_window_at_cursor = () => invoke<string | null>("project_window_at_cursor");
/** To window `to` (a label), or a new window; its shells go along. */
export const move_project = (path: string, to?: string) => invoke<void>("move_project", { path, to });
export const quit = () => invoke<void>("quit");
export const recent_projects = () => invoke<string[]>("recent_projects");
export const forget_project = (path: string) => invoke<void>("forget_project", { path });
/** Explorer (Finder) with `path` selected. */
export const reveal_path = (path: string) => invoke<void>("reveal_path", { path });
/** The system's "Open with" dialog on `path` (Quick Look on a Mac); refused outside the project `root`. */
export const open_with = (root: string, path: string) => invoke<void>("open_with", { root, path });
/** This project window's projects, in tab order. */
export const window_projects = () => invoke<string[]>("window_projects");
export type FileToOpen = { pathInProject: string; place: { line: number; column: number } | null };
export const take_file_to_open = (path: string) => invoke<FileToOpen | null>("take_file_to_open", { path });
/** A closed tab: this window no longer holds the project. */
export const close_project = (path: string) => invoke<void>("close_project", { path });

/** Mirrors `project::Project`; manifests and configs are root-relative with `/`. */
export type Project = {
  kind: "Tauri app" | "Rust crate" | "Go service" | "Go workspace" | "Python CLI";
  manifests: string[];
  configs: string[];
};
/** null: no manifest this IDE knows. */
export const detect_project = (path: string) => invoke<Project | null>("detect_project", { path });
