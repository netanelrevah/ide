/* The tray panel's Settings page: the update lane, the config.toml updates folder (read-only), the editor tools'
   registration with Claude Code, the language servers' settings per project, the third-party notices. */
import { useEffect, useState } from "preact/hooks";
import { agent_registered, register_agent } from "../ipc/mcp";
import { type Lane, lanes, set_update_lane, update_folder, update_lane } from "../ipc/updater";
import { LanguageServerSettings } from "./language-server-settings";

const agentRegistered = "Claude Code has the editor tools",
  addingAgent = "Adding the editor tools…";

export function Settings({ onBack }: { onBack: () => void }) {
  const [lane, setLane] = useState<Lane>("stable");
  const [updateFolder, setUpdateFolder] = useState<string | null>(null);
  // Unregistered (none, a new install): the button adds the tools; registered, it says so.
  const [agent, setAgent] = useState<string>();
  const [notices, setNotices] = useState<string>();
  // npm run build writes them: a dev server answers with something else.
  const readNotices = () =>
    notices ??
    fetch("/third-party-notices.txt")
      .then((answer) =>
        answer.headers.get("content-type")?.startsWith("text/plain") ? answer.text() : "Only in a built app.",
      )
      .then(setNotices);
  useEffect(() => {
    update_lane().then((saved) => setLane(saved ?? "stable"));
    update_folder().then((folder) => setUpdateFolder(folder ?? null));
    agent_registered().then((registered) => registered && setAgent(agentRegistered));
  }, []);
  const registerAgent = () => {
    setAgent(addingAgent);
    register_agent().then(
      () => setAgent(agentRegistered),
      (error) => setAgent(String(error)),
    );
  };
  return (
    <section class="settings-page" aria-label="Settings">
      <button class="menu-item" onClick={onBack}>
        Back
      </button>
      <h2>Updates</h2>
      {lanes.map((choice) => (
        <label key={choice} class="menu-item">
          <input
            type="radio"
            name="update-lane"
            checked={lane === choice}
            onChange={() => {
              setLane(choice);
              set_update_lane(choice);
            }}
          />
          {choice[0]!.toUpperCase() + choice.slice(1)} updates
        </label>
      ))}
      <p title="[updates] folder in ~/.config/ide/config.toml: the newer of it and the lane wins">
        Update folder: <code>{updateFolder ?? "none"}</code>
      </p>
      <h2>Claude Code</h2>
      <button
        class="menu-item"
        disabled={agent === agentRegistered || agent === addingAgent}
        title={agent}
        onClick={registerAgent}
      >
        {agent ?? "Add the editor tools to Claude Code"}
      </button>
      <p>
        A Claude Code in the IDE's shells knows your open file and selection. To see its edits in the terminal when it
        asks to make them, set "Diff tool" to "terminal" in its <code>/config</code>.
      </p>
      <LanguageServerSettings />
      <h2>About</h2>
      <details class="notices" onToggle={readNotices}>
        <summary class="menu-item">Third-party notices</summary>
        <pre>{notices}</pre>
      </details>
    </section>
  );
}
