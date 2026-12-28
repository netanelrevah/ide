/* Typed wrappers for core/src/ipc/search.rs, same names as the Rust commands. */
import { invoke } from "@tauri-apps/api/core";
import { call, type Event, type Started } from "./runner";

/** The search bar's toggles; each tool takes the ones it can use. */
export type SearchOptions = { matchCase: boolean; wholeWord: boolean; regex: boolean; allModules: boolean };

/** `path`: the project-relative folder to search in; "" for the whole project. */
export type Search = (
  cwd: string,
  query: string,
  options: SearchOptions,
  path: string,
  onEvent: (event: Event) => void,
) => Promise<Started>;

export const searches = {
  call_fd_fzf: (cwd, query, { matchCase, allModules }, path, onEvent) =>
    call("call_fd_fzf", { query, matchCase, allModules, path: path || null })(cwd, onEvent),
  call_rg: (cwd, query, options, path, onEvent) =>
    call("call_rg", { query, ...options, path: path || null })(cwd, onEvent),
  call_ast_grep: (cwd, query, { allModules }, path, onEvent) =>
    call("call_ast_grep", { query, allModules, path: path || null })(cwd, onEvent),
} satisfies Record<string, Search>;
/** The query and options `command` takes to run `pipeline` in folder `path`, its flags in any order; null when it
    doesn't build it. */
export const read_search_command_line = (
  cwd: string,
  command: keyof typeof searches,
  pipeline: string[][],
  path: string,
) =>
  invoke<(SearchOptions & { query: string }) | null>("read_search_command_line", {
    cwd,
    command,
    pipeline,
    path: path || null,
  });
