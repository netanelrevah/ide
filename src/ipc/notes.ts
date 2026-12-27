/* Typed wrappers for core/src/ipc/notes.rs, same names as the Rust commands, and notes.rs's `notes-changed`. A
   list is `snippets`, `bookmarks` or `tasks/<shell key>`. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Mirrors `notes::Item`: its id and its list's fields: a snippet's text and title, a bookmark's target and title, a
    task's text and state. */
export type Note = { id: string; [field: string]: string };
/** Mirrors `notes::Edit`. */
export type NoteEdit =
  | { operation: "add"; fields: Record<string, string>; index?: number }
  | { operation: "update"; id: string; fields: Record<string, string> }
  | { operation: "move"; id: string; index: number }
  | { operation: "remove"; id: string };

export const read_notes = (project: string, list: string) => invoke<Note[]>("read_notes", { project, list });
/** Resolves to the list after the edit; rejects when its item is gone. */
export const edit_notes = (project: string, list: string, edit: NoteEdit) =>
  invoke<Note[]>("edit_notes", { project, list, edit });
export const forget_notes = (project: string, list: string) => invoke<void>("forget_notes", { project, list });
/** In the default browser; http(s) only. */
export const open_url = (url: string) => invoke<void>("open_url", { url });

/** Calls `onChange` once it hears project `project`'s list `list`, then on every change, the user's or an agent's: a
    list read before that would miss a change in between. Gives the function that stops it. */
export const onNotesChanged = (project: string, list: string, onChange: () => void) => {
  let stopped = false;
  const hear = () => {
    if (!stopped) onChange();
  };
  const stopping = listen<{ project: string; list: string }>("notes-changed", ({ payload }) => {
    if (payload.project === project && payload.list === list) hear();
  });
  void stopping.then(hear);
  return () => {
    stopped = true;
    void stopping.then((stop) => stop());
  };
};
