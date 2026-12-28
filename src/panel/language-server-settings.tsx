/* The Settings page's language servers: per project and language, on / off, the command (an argument a line), the
   environment (KEY=VALUE lines) and the JSON sent as `initializationOptions`. Rust keeps them; the server's restart
   (its status line) applies a change. */
import { useEffect, useState } from "preact/hooks";
import { language_server_settings, set_language_server_settings } from "../ipc/language-servers";
import { project_windows, recent_projects } from "../ipc/projects";

const languages = ["python", "rust", "go"] as const;

function ServerSettings({ project, language }: { project: string; language: (typeof languages)[number] }) {
  const [disabled, setDisabled] = useState(false);
  const [command, setCommand] = useState("");
  const [environment, setEnvironment] = useState("");
  const [options, setOptions] = useState("");
  const [answer, setAnswer] = useState("");
  useEffect(() => {
    language_server_settings(project, language).then(
      (settings) => {
        setDisabled(settings.disabled);
        setCommand(settings.command.join("\n"));
        setEnvironment(
          Object.entries(settings.environment)
            .map(([name, value]) => `${name}=${value}`)
            .join("\n"),
        );
        setOptions(settings.options == null ? "" : JSON.stringify(settings.options, null, 2));
      },
      (error) => setAnswer(String(error)),
    );
  }, [project, language]);
  const save = () => {
    try {
      const pairs = environment
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => {
          const at = line.indexOf("=");
          if (at < 1) {
            throw new Error(`"${line}" is not NAME=value`);
          }
          return [line.slice(0, at), line.slice(at + 1)];
        });
      set_language_server_settings(project, language, {
        disabled,
        command: command.split("\n").filter((argument) => argument.trim()),
        environment: Object.fromEntries(pairs),
        options: options.trim() ? JSON.parse(options) : null,
      }).then(
        () => setAnswer("Saved: restart the server to apply"),
        (error) => setAnswer(String(error)),
      );
    } catch (error) {
      setAnswer(String(error));
    }
  };
  return (
    <fieldset class="language-server-settings">
      <legend>{language}</legend>
      <label class="menu-item">
        <input
          type="checkbox"
          checked={!disabled}
          onChange={({ currentTarget }) => setDisabled(!currentTarget.checked)}
        />
        {language} server on
      </label>
      <label>
        Command, an argument a line
        <textarea rows={2} value={command} onInput={({ currentTarget }) => setCommand(currentTarget.value)} />
      </label>
      <label>
        Environment, NAME=value a line
        <textarea rows={2} value={environment} onInput={({ currentTarget }) => setEnvironment(currentTarget.value)} />
      </label>
      <label>
        Settings (JSON, the server's initializationOptions)
        <textarea rows={4} value={options} onInput={({ currentTarget }) => setOptions(currentTarget.value)} />
      </label>
      <button class="menu-item" onClick={save}>
        Save {language} server settings
      </button>
      {answer && <small role="status">{answer}</small>}
    </fieldset>
  );
}

export function LanguageServerSettings() {
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState("");
  useEffect(() => {
    Promise.all([project_windows(), recent_projects()]).then(([windows, recent]) => {
      // A recents line may hold the projects of a window, tab-separated.
      const all = [...new Set([...Object.values(windows).flat(), ...recent.flatMap((line) => line.split("\t"))])];
      setProjects(all);
      setProject(all[0] ?? "");
    });
  }, []);
  return (
    <>
      <h2>Language servers</h2>
      <select aria-label="Project" value={project} onChange={({ currentTarget }) => setProject(currentTarget.value)}>
        {projects.map((path) => (
          <option key={path}>{path}</option>
        ))}
      </select>
      {project &&
        languages.map((language) => (
          <ServerSettings key={`${project}:${language}`} project={project} language={language} />
        ))}
    </>
  );
}
