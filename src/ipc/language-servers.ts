import { Channel, invoke } from "@tauri-apps/api/core";

export type LanguageServerEvent = { kind: "message"; body: string } | { kind: "exit"; code: number | null };

/** A project's settings for one language's server (Rust fills the defaults in); a change takes effect on its restart.
    `options` goes to the server as `initializationOptions`, unchanged. */
export type LanguageServerSettings = {
  disabled: boolean;
  command: string[];
  environment: Record<string, string>;
  options: unknown;
};
/** With `checkout`, its server's: `options` also leave its inactive modules out. */
export const language_server_settings = (project: string, language: string, checkout?: string) =>
  invoke<LanguageServerSettings>("language_server_settings", { project, language, checkout });
export const set_language_server_settings = (project: string, language: string, settings: LanguageServerSettings) =>
  invoke<void>("set_language_server_settings", { project, language, settings });
export const start_language_server = (
  cwd: string,
  checkout: string,
  language: string,
  onEvent: (event: LanguageServerEvent) => void,
) => invoke<number>("start_language_server", { cwd, checkout, language, events: new Channel(onEvent) });
export const write_language_server = (id: number, message: string) =>
  invoke<void>("write_language_server", { id, message });
export const language_server_stderr = (id: number) => invoke<string[]>("language_server_stderr", { id });
export const stop_language_server = (id: number) => invoke<void>("stop_language_server", { id });
