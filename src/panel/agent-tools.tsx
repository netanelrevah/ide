import { useEffect, useState } from "preact/hooks";
import { type Agent, agent_registered, register_agent } from "../ipc/mcp";

const adding = "Adding the editor tools…";

export function AgentTools({ agent, name }: { agent: Agent; name: string }) {
  const registered = `${name} has the editor tools`;
  const [outcome, setOutcome] = useState<string>();
  useEffect(() => {
    agent_registered(agent).then((found) => found && setOutcome(registered));
  }, []);
  const register = () => {
    setOutcome(adding);
    register_agent(agent).then(
      () => setOutcome(registered),
      (error) => setOutcome(String(error)),
    );
  };
  return (
    <button
      class="menu-item"
      disabled={outcome === registered || outcome === adding}
      title={outcome}
      onClick={register}
    >
      {outcome ?? `Add the editor tools to ${name}`}
    </button>
  );
}
