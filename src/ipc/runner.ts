/* Typed wrappers for core/src/ipc/runner.rs, same names as the Rust commands. */
import { Channel, invoke } from "@tauri-apps/api/core";

/** Mirrors `runner::Event`; `exit` comes last, `code` is null when killed. */
export type Event = { kind: "stdout" | "stderr" | "progress"; line: string } | { kind: "exit"; code: number | null };

/** Mirrors `runner::Started`: the run id, for `kill`, and the pipeline Rust built and runs. */
export type Started = { id: number; pipeline: string[][] };
/** Starts a run in the project `cwd`, of a command that builds its own pipeline (ipc/search.ts, ipc/git.ts). */
export type Call = (cwd: string, onEvent: (event: Event) => void) => Promise<Started>;
export const call =
  (command: string, args: Record<string, unknown> = {}): Call =>
  (cwd, onEvent) =>
    invoke<Started>(command, { cwd, ...args, events: new Channel<Event[]>((batch) => batch.forEach(onEvent)) });
/** What a program in the terminal (Claude Code) reports of itself. */
export type ProgramStatus = {
  state: "idle" | "working" | "blocked" | "done" | "error";
  kind: "permission" | "question" | "auth" | null;
  app: string | null;
};
/** Raw output, the program's status when it changes (null: cleared), the shell's size when it changes (that of the
    window used last, of any IDE or `hc attach`), `unreachable` once reconnecting gave up, or the exit event (last).
    Output is an ArrayBuffer, or a number array once Tauri fell back from its custom protocol to postMessage for the
    page. */
export type TerminalMessage =
  | ArrayBuffer
  | number[]
  | { kind: "status"; status: ProgramStatus | null }
  | { kind: "size"; cols: number; rows: number }
  | { kind: "unreachable" }
  | Extract<Event, { kind: "exit" }>;
/** Runs the user's shell in herdr-core, in `checkout`: project `cwd`'s folder or one of its worktrees, starting in
    `startIn` (a folder inside it) when given; resolves to its id (`t7`). `shellKey` names it to its agent's MCP
    endpoint, its tasks kept under it. */
export const open_terminal = (
  cwd: string,
  checkout: string,
  startIn: string | null,
  shellKey: string,
  cols: number,
  rows: number,
  onMessage: (message: TerminalMessage) => void,
) => invoke<string>("open_terminal", { cwd, checkout, startIn, shellKey, cols, rows, events: new Channel(onMessage) });
/** A live terminal's output at this size, from here on: its scrollback first. Rejects once it exited. */
export const attach_terminal = (
  id: string,
  cols: number,
  rows: number,
  onMessage: (message: TerminalMessage) => void,
) => invoke<void>("attach_terminal", { id, cols, rows, events: new Channel(onMessage) });
/** After an `unreachable` message: tries to reach herdr-core again, the tabs reattach once it does. */
export const reconnect_terminals = () => invoke<void>("reconnect_terminals");
/** Mirrors `terminals::ProjectTerminal`: a shell to reattach, the checkout it runs in and its key (none on shells from
    before keys). */
export type ProjectTerminal = { id: string; checkout: string; key?: string | null };
/** The project's live shells to reattach, in start order. */
export const project_terminals = (cwd: string) => invoke<ProjectTerminal[]>("project_terminals", { cwd });
/** Mirrors `terminals::Listed`: `window` is the label showing it (null: detached), `started` in Unix milliseconds. */
export type Terminal = { id: string; cwd: string; shell: string; window: string | null; started: number };
/** Every live terminal of herdr-core, in start order. */
export const terminals = () => invoke<Terminal[]>("terminals");
export const programs_on_path = (names: string[]) => invoke<string[]>("programs_on_path", { names });
/** The shell `open_terminal` runs: a path or program name, e.g. `pwsh.exe`, `/bin/zsh`. */
export const default_shell = () => invoke<string>("default_shell");
export const write_terminal = (id: string, data: string) => invoke<void>("write_terminal", { id, data });
/** What xterm answers a program by itself: unlike keys and resizes, it doesn't give the shell this window's size. */
export const write_terminal_reply = (id: string, data: string) => invoke<void>("write_terminal_reply", { id, data });
export const resize_terminal = (id: string, cols: number, rows: number) =>
  invoke<void>("resize_terminal", { id, cols, rows });
/** Mirrors herdr-core's `Display`: colours as `#rrggbb`, the cell as [width, height] pixels. */
export type TerminalDisplay = { fg: string; bg: string; cursor: string; cell: [number, number] };
export const show_terminal_display = (id: string, display: TerminalDisplay) =>
  invoke<void>("show_terminal_display", { id, display });
export const kill_terminal = (id: string) => invoke<void>("kill_terminal", { id });
/** A fresh herdr-core process; the shells keep running and their tabs reattach. */
export const restart_terminal_core = () => invoke<void>("restart_terminal_core");
/** `hc update`, its core restarted on the release; what it answered ("herdr-core 0.4.0 is the latest"). */
export const update_terminal_core = () => invoke<string>("update_terminal_core");
export const kill = (id: number) => invoke<void>("kill", { id });
