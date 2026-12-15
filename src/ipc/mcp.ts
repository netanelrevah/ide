/* src-tauri/src/mcp_server.rs's `mcp-request` event (an agent's tool call the editor answers) and the
   src-tauri/src/ipc/mcp.rs commands: the one that answers it, the tools' registration with Claude Code. */
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** Claude Code has the editor tools (`claude mcp get netanelrevah-ide`). */
export const agent_registered = () => invoke<boolean>("agent_registered");
/** Registers them for the user, every project: fails with what `claude` said. */
export const register_agent = () => invoke<void>("register_agent");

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
