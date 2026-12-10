/* Typed wrappers for src-tauri/src/ipc/search.rs, same names as the Rust commands. */
import { invoke } from "@tauri-apps/api/core";
import { call, type Event, type Started } from "./runner";

/** The search bar's toggles; each tool takes the ones it can use. */
export type Options = { matchCase: boolean; wholeWord: boolean; regex: boolean };

export type Search = (cwd: string, query: string, options: Options, onEvent: (e: Event) => void) => Promise<Started>;

export const searches = {
  call_fd_fzf: (cwd, query, { matchCase }, onEvent) => call("call_fd_fzf", { query, matchCase })(cwd, onEvent),
  call_rg: (cwd, query, options, onEvent) => call("call_rg", { query, ...options })(cwd, onEvent),
  call_ast_grep: (cwd, query, _, onEvent) => call("call_ast_grep", { query })(cwd, onEvent),
} satisfies Record<string, Search>;
/** The query and options `command` takes to run `pipeline`, its flags in any order; null when it doesn't build it. */
export const read_search_command_line = (command: keyof typeof searches, pipeline: string[][]) =>
  invoke<(Options & { query: string }) | null>("read_search_command_line", { command, pipeline });
