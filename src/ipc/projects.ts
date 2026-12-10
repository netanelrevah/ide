/* Typed wrappers for src-tauri/src/ipc/projects.rs, same names as the Rust commands. */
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
export const reveal_project = (path: string) => invoke<void>("reveal_project", { path });
/** This project window's projects, in tab order. */
export const window_projects = () => invoke<string[]>("window_projects");
/** A closed tab: this window no longer holds the project. */
export const close_project = (path: string) => invoke<void>("close_project", { path });

/** Mirrors `project::Project`; manifests and configs are root-relative with `/`. */
export type Project = {
  kind: "Tauri app" | "Rust crate" | "Go service" | "Python CLI";
  manifests: string[];
  configs: string[];
};
/** null: no manifest this IDE knows. */
export const detect_project = (path: string) => invoke<Project | null>("detect_project", { path });
