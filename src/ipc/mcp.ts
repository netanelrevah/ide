/* core/src/mcp_server.rs's `mcp-request` event (an agent's tool call the editor answers) and the
   core/src/ipc/mcp.rs commands: the one that answers it, the open file for Claude Code, the tools' registration with
   it. */
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** Claude Code has the editor tools (`claude mcp get netanelrevah-ide`). */
export const agent_registered = () => invoke<boolean>("agent_registered");
/** Registers them for the user, every project: fails with what `claude` said. */
export const register_agent = () => invoke<void>("register_agent");

/** Lines and columns from 1. */
type Position = { line: number; column: number };

/** Tells the Claude Codes in `project`'s shells its open file and selection, for each prompt; null: none is open. */
export const share_open_file = (
  project: string,
  openFile: { path: string; selected_text: string; start: Position; end: Position } | null,
) => invoke<void>("share_open_file", { project, openFile });

type AgentRequest = { id: number; project: string; tool: string; arguments: Record<string, unknown> };

/** Answers project `project`'s agent tool calls with what `answer` gives; what it throws is the tool's error. Gives the
    function that stops it. */
export const onAgentRequest = (
  project: string,
  answer: (tool: string, args: Record<string, unknown>) => unknown | Promise<unknown>,
) => {
  const stopping = getCurrentWindow().listen<AgentRequest>("mcp-request", ({ payload }) => {
    if (payload.project !== project) return;
    const reply = (result: unknown, error: string | null) => invoke("answer_mcp", { id: payload.id, result, error });
    Promise.resolve()
      .then(() => answer(payload.tool, payload.arguments ?? {}))
      .then(
        (result) => reply(result ?? null, null),
        (error) => reply(null, String(error)),
      );
  });
  return () => void stopping.then((stop) => stop());
};
