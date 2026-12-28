import {
  closeReferencePanel,
  findReferences,
  formatDocument,
  hoverTooltips,
  LSPClient,
  type LSPClientConfig,
  LSPPlugin,
  serverCompletion,
  serverDiagnostics,
  signatureHelp,
} from "@codemirror/lsp-client";
import { type EditorView, keymap } from "@codemirror/view";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  language_server_settings,
  language_server_stderr,
  start_language_server,
  stop_language_server,
  write_language_server,
} from "../ipc/language-servers";
import { useBinding } from "../keymap";
import { pathOf, uriOf } from "./file-uri";

export type ServerState =
  { kind: "starting" | "ready" | "off" } | { kind: "exited"; code: number | null } | { kind: "failed"; error: string };

/** As the protocol's window/showMessage: 1 error, 2 warning, 3 information, above it log lines. */
type ServerMessage = { type: number; message: string };
const informationType = 3;
const informationShownFor = 5_000;

type OnOpen = (path: string, at?: { line: number; column: number }) => void;
type Location = { uri: string; range: { start: { line: number; character: number } } };

const languageByExtension: Record<string, string> = { py: "python", pyi: "python", rs: "rust", go: "go" };
const languageOf = (path: string) => languageByExtension[path.split(".").at(-1)!.toLowerCase()];
const requestTimeout = 10_000;
const initializeTimeout = 120_000;

export class LanguageServer {
  readonly client: LSPClient;
  readonly language: string;
  state: ServerState = { kind: "starting" };
  id?: number;
  /** The active modules changed since it started: it has them once restarted, which is the user's to do. */
  modulesChanged = false;
  receivedMessages: string[] = [];
  messageToShow?: ServerMessage;
  private readonly project: string;
  private readonly checkout: string;
  private readonly onChange: () => void;
  // The client keeps this object, so each start sets the project's `initializationOptions` on it.
  private readonly config: LSPClientConfig;

  constructor(
    project: string,
    checkout: string,
    language: string,
    onChange: () => void,
    displayFile: (uri: string) => Promise<EditorView | null>,
  ) {
    this.project = project;
    this.checkout = checkout;
    this.language = language;
    this.onChange = onChange;
    this.config = {
      rootUri: uriOf(checkout),
      timeout: requestTimeout,
      // Handled here, or the client opens its own box over the editor, which stays until closed.
      notificationHandlers: {
        "window/showMessage": (_, message: ServerMessage) => {
          this.receiveMessage(message);
          return true;
        },
      },
      extensions: [
        serverCompletion(),
        hoverTooltips(),
        signatureHelp(),
        serverDiagnostics(),
        keymap.of([{ key: "Escape", run: closeReferencePanel }]),
      ],
    };
    this.client = new LSPClient(this.config);
    this.client.workspace.displayFile = displayFile;
    this.start();
  }

  private show(state: ServerState) {
    this.state = state;
    this.onChange();
  }

  private receiveMessage(message: ServerMessage) {
    if (message.type > informationType) {
      return;
    }
    this.receivedMessages = [...this.receivedMessages, message.message].slice(-50);
    const isInformation = message.type === informationType;
    // An error or a warning stays until its output is opened: information doesn't cover it.
    if (isInformation && this.messageToShow && this.messageToShow.type < informationType) {
      return;
    }
    this.messageToShow = message;
    this.onChange();
    if (isInformation) {
      setTimeout(() => this.messageToShow === message && this.clearMessageToShow(), informationShownFor);
    }
  }

  clearMessageToShow() {
    this.messageToShow = undefined;
    this.onChange();
  }

  start() {
    this.modulesChanged = false;
    this.receivedMessages = [];
    this.messageToShow = undefined;
    this.show({ kind: "starting" });
    const handlers = new Set<(message: string) => void>();
    let started: number | undefined;
    language_server_settings(this.project, this.language, this.checkout)
      .then(({ disabled, options }) => {
        this.config.initializationOptions = options;
        if (disabled) {
          return undefined;
        }
        return start_language_server(this.project, this.checkout, this.language, (event) => {
          if (event.kind === "message") {
            for (const handler of handlers) {
              handler(event.body);
            }
          } else if (this.id === started) {
            this.show({ kind: "exited", code: event.code });
          }
        });
      })
      .then(
        (id) => {
          if (id === undefined) {
            return this.show({ kind: "off" });
          }
          started = this.id = id;
          // The first `uv run` may install the server: initialize waits longer than other requests. LSPClient keeps its
          // timeout private and reads it when a request is sent, so connect sends initialize under the long one.
          this.client["timeout"] = initializeTimeout;
          const { initializing } = this.client.connect({
            send: (message) => void write_language_server(id, message).catch(() => undefined),
            subscribe: (handler) => handlers.add(handler),
            unsubscribe: (handler) => handlers.delete(handler),
          });
          this.client["timeout"] = requestTimeout;
          initializing.then(
            () => this.id === id && this.state.kind === "starting" && this.show({ kind: "ready" }),
            (error) => this.id === id && this.show({ kind: "failed", error: String(error?.message ?? error) }),
          );
        },
        (error) => this.show({ kind: "failed", error: String(error) }),
      );
  }

  stop() {
    if (this.id !== undefined) {
      stop_language_server(this.id);
    }
    this.id = undefined;
    this.client.disconnect();
  }

  restart() {
    this.stop();
    this.start();
  }

  markModulesChanged() {
    this.modulesChanged = true;
    this.onChange();
  }

  stderr() {
    return this.id === undefined ? Promise.resolve([]) : language_server_stderr(this.id);
  }
}

export function useLanguageServers(project: string, checkout: string, onOpen: OnOpen) {
  const [, setChanges] = useState(0);
  const servers = useRef(new Map<string, LanguageServer>());
  const latestOnOpen = useRef(onOpen);
  latestOnOpen.current = onOpen;
  const displaying = useRef<{ uri: string; show: (view: EditorView) => void }>(undefined);
  useEffect(
    () => () => {
      for (const server of servers.current.values()) {
        server.stop();
      }
    },
    [],
  );
  const displayFile = (uri: string) =>
    new Promise<EditorView | null>((show) => {
      displaying.current = { uri, show };
      latestOnOpen.current(pathOf(uri));
    });
  const serverFor = (path: string) => {
    const language = languageOf(path);
    if (!language) {
      return undefined;
    }
    const server =
      servers.current.get(language) ??
      new LanguageServer(project, checkout, language, () => setChanges((changes) => changes + 1), displayFile);
    servers.current.set(language, server);
    return server;
  };
  const extensionFor = (path: string) => {
    const server = serverFor(path);
    return server ? server.client.plugin(uriOf(path), server.language) : [];
  };
  const viewShown = (path: string, view: EditorView) => {
    if (displaying.current?.uri !== uriOf(path)) {
      return;
    }
    displaying.current.show(view);
    displaying.current = undefined;
  };
  const markModulesChanged = (language: string) => servers.current.get(language)?.markModulesChanged();
  return { serverFor, extensionFor, viewShown, markModulesChanged };
}

export function useLanguageServerKeys(
  active: boolean,
  latest: { current: { view?: EditorView; file?: { path: string }; onOpen: OnOpen } },
) {
  const run = (command: (view: EditorView) => boolean) => () => {
    const { view } = latest.current;
    if (view) {
      command(view);
    }
  };
  const goToDefinition = (view: EditorView) => {
    const plugin = LSPPlugin.get(view);
    if (!plugin) {
      return false;
    }
    plugin.client.sync();
    const textDocument = { uri: plugin.uri };
    const position = plugin.toPosition(view.state.selection.main.head);
    plugin.client
      .request<object, Location | Location[] | null>("textDocument/definition", { textDocument, position })
      .then(
        (found) => {
          const location = [found ?? []].flat()[0];
          if (!location) {
            return;
          }
          const { file, onOpen } = latest.current;
          const { line, character } = location.range.start;
          const path = location.uri === plugin.uri && file ? file.path : pathOf(location.uri);
          onOpen(path, { line: line + 1, column: character + 1 });
        },
        (error) => plugin.reportError("Go to definition failed", error),
      );
    return true;
  };
  useBinding(active, { keys: "F12", where: "editing", name: "Go to definition", action: run(goToDefinition) });
  useBinding(active, { keys: "Shift+F12", where: "editing", name: "Find usages", action: run(findReferences) });
  useBinding(active, {
    keys: "Alt+Shift+KeyF",
    where: "editing",
    name: "Format the file",
    action: run(formatDocument),
  });
}

const describeState = (state: ServerState) => {
  switch (state.kind) {
    case "exited":
      return `exited ${state.code ?? "(killed)"}`;
    case "failed":
      return state.error;
    default:
      return state.kind;
  }
};

export function LanguageServerStatus({ server }: { server: LanguageServer }) {
  const popover = useRef<HTMLDivElement>(null);
  const isRunning = server.state.kind === "starting" || server.state.kind === "ready";
  const [lines, setLines] = useState<string[]>([]);
  const toggle = () =>
    server.stderr().then((stderr) => {
      setLines([...server.receivedMessages, ...stderr]);
      popover.current!.togglePopover();
      server.clearMessageToShow();
    });
  const message = isRunning ? server.messageToShow : undefined;
  return (
    <>
      <button
        class={`language-server ${server.state.kind} ${["", "error", "warning"][message?.type ?? 0] ?? ""}`}
        onClick={toggle}
        title={`${message ? `${message.message}\n` : ""}The ${server.language} language server finds problems, completions and definitions in this project. Click for its output.`}
      >
        {server.language} server: {message?.message ?? describeState(server.state)}
      </button>
      {isRunning && server.modulesChanged && <span role="status">active modules changed</span>}
      {(!isRunning || server.modulesChanged) && (
        <button class="language-server-restart" onClick={() => server.restart()}>
          {isRunning ? "Restart now" : "Restart"}
        </button>
      )}
      <div class="menu language-server-output" popover="auto" ref={popover} role="dialog" aria-label="Language server">
        <pre>{lines.join("\n") || "No output."}</pre>
        <button
          class="menu-item"
          onClick={() => {
            popover.current!.hidePopover();
            server.restart();
          }}
        >
          Restart
        </button>
      </div>
    </>
  );
}
