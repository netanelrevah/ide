/* Tauri in a browser tab (ide server run): the tab's socket to Rust stands in for Tauri's IPC, as
   tests/ui/mock-tauri.ts's mocks do, so src/ipc/*.ts stays the same. The frames are webapp_server.rs's. In Tauri, or
   with the mock in place, it does nothing. */
import { askText } from "./ask";

type Callback = (data: unknown) => void;
type HostOs = "windows" | "macos" | "linux";
type Frame =
  | { label: string; os: HostOs }
  | { channel: number; message: unknown }
  | { event: string; payload: unknown }
  | { id: number; answer: unknown }
  | { id: number; error: unknown };

/** The page is in a browser tab, not a Tauri window: no minimize, maximize or dragging tabs between windows. */
export const inBrowserTab = !("__TAURI_INTERNALS__" in window);

/** The OS of the machine the projects, shells and programs are on: in a tab the server's, not the browser's. Read it
    once `serverConnection` resolves (in a render or a handler, never at a module's top level). */
export let hostOs: HostOs = readBrowserOs();

function readBrowserOs(): HostOs {
  if (navigator.userAgent.includes("Windows")) {
    return "windows";
  }
  return navigator.userAgent.includes("Mac") ? "macos" : "linux";
}

/** Resolved once the tab knows its label and `hostOs` (the socket's first frame), which the page reads as it renders. */
export const serverConnection = inBrowserTab ? connect() : Promise.resolve();

/** A project window's page: its projects in tab order, so a reload or a bookmark brings them back. The index (`/`) is
    the panel. */
export const projectPage = (projects: string[]) =>
  `/project?${new URLSearchParams(projects.map((project) => ["project", project]))}`;

function connect() {
  // The page's projects go with its socket, for Rust to hold as its window's.
  const socket = new WebSocket(`ws://${location.host}/socket${location.search}`);
  socket.binaryType = "arraybuffer";
  let nextId = 1;
  const callbacks = new Map<number, Callback>();
  // A channel's next index: Tauri's `Channel` delivers its messages in that order.
  const indexes = new Map<number, number>();
  const calls = new Map<number, { resolve: Callback; reject: Callback }>();
  // Events are heard here, not in Rust: the socket gets every event for its tab.
  const listeners = new Map<string, number[]>();
  // The page is unloading (a closed tab, a reload).
  let leaving = false;
  const deliver = (channel: number, message: unknown) => {
    const index = indexes.get(channel) ?? 0;
    indexes.set(channel, index + 1);
    callbacks.get(channel)?.({ index, message });
  };
  const unregisterCallback = (id: number) => {
    callbacks.delete(id);
    indexes.delete(id);
  };
  const unlisten = (event: string, id: number) => {
    listeners.set(event, listeners.get(event)?.filter((handler) => handler !== id) ?? []);
    unregisterCallback(id);
  };
  const internals = {
    transformCallback(callback?: Callback, once = false) {
      const id = nextId++;
      callbacks.set(id, (data) => {
        if (once) {
          unregisterCallback(id);
        }
        callback?.(data);
      });
      return id;
    },
    unregisterCallback,
    async invoke(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
      switch (command) {
        case "plugin:event|listen": {
          const { event, handler } = args as { event: string; handler: number };
          listeners.set(event, [...(listeners.get(event) ?? []), handler]);
          return handler;
        }
        case "plugin:event|unlisten":
          return unlisten(args.event as string, args.eventId as number);
        // The tab is its window; the rest (minimize, maximize) has no meaning in a tab.
        case "plugin:window|set_title":
          document.title = args.value as string;
          return;
        case "plugin:window|close":
          return window.close();
        // What onCloseRequested does after its handler: the page is going already, by a reload too, never close it.
        case "plugin:window|destroy":
          return leaving || window.close();
        case "plugin:window|is_maximized":
          return false;
      }
      if (command.startsWith("plugin:window|")) {
        return;
      }
      // Rust's native dialogs need a window: a tab types the path (askText), Cancel as the dialog's.
      if (command === "pick_file") {
        return askText("File to open", args.root as string);
      }
      if (command === "pick_project") {
        const path = await askText("Folder to open");
        return path ? internals.invoke("open_project", { path, newWindow: false }) : undefined;
      }
      // The updater is the desktop app's: the server is never updated in place.
      if (command === "pending_update") {
        return null;
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        calls.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, command, arguments: args }));
      });
    },
  };
  const hear = (event: string, payload?: unknown) => {
    for (const id of listeners.get(event) ?? []) {
      callbacks.get(id)?.({ event, payload, id });
    }
  };
  // A closing tab is a window's close request: the page saves its editors (onCloseRequested).
  // Only the saves sent before the page goes reach Rust.
  addEventListener("pagehide", () => {
    leaving = true;
    hear("tauri://close-requested");
  });
  socket.addEventListener("close", () => {
    for (const call of calls.values()) {
      call.reject("The IDE server stopped");
    }
    waitForServer();
  });
  return new Promise<void>((resolve, reject) => {
    socket.addEventListener("error", reject);
    socket.addEventListener("message", ({ data }) => {
      if (data instanceof ArrayBuffer) {
        return deliver(new DataView(data).getUint32(0), data.slice(4));
      }
      const frame: Frame = JSON.parse(data);
      if ("label" in frame) {
        const { label } = frame;
        hostOs = frame.os;
        const metadata = { currentWindow: { label }, currentWebview: { windowLabel: label, label } };
        Object.assign(window, {
          __TAURI_INTERNALS__: { ...internals, metadata },
          __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: unlisten },
        });
        return resolve();
      }
      if ("channel" in frame) {
        return deliver(frame.channel, frame.message);
      }
      // Rust's new window: only the tab that asked for it may open a tab.
      if ("event" in frame && frame.event === "open-page") {
        return void open(projectPage(frame.payload as string[]));
      }
      if ("event" in frame) {
        return hear(frame.event, frame.payload);
      }
      const call = calls.get(frame.id)!;
      calls.delete(frame.id);
      if ("error" in frame) {
        call.reject(frame.error);
      } else {
        call.resolve(frame.answer);
      }
    });
  });
}

/* The server stopped: the page can't save or run anything, so a modal says so until the server answers again, then
   the page reloads, its projects in its URL. */
function waitForServer() {
  const notice = document.createElement("dialog");
  notice.innerHTML = `<div class="question"><h2>The IDE server stopped</h2>
    <p>This tab reloads, with its projects, once <code>ide server run</code> runs again.</p></div>`;
  notice.addEventListener("cancel", (event) => event.preventDefault());
  document.body.append(notice);
  notice.showModal();
  const poll = setInterval(async () => {
    const answer = await fetch("/", { method: "HEAD", cache: "no-store" }).catch(() => undefined);
    if (!answer?.ok) {
      return;
    }
    clearInterval(poll);
    location.reload();
  }, 1000);
}
