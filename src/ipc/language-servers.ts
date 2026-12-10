import { Channel, invoke } from "@tauri-apps/api/core";

export type LanguageServerEvent = { kind: "message"; body: string } | { kind: "exit"; code: number | null };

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
