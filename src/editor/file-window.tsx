/* `ide desktop open-file`'s window: one file's editor and its status line, no project around it. */
import type { EditorView } from "@codemirror/view";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "preact/hooks";
import { read_file, write_file } from "../ipc/files";
import { type WindowFile, window_file } from "../ipc/projects";
import { unwatch, watch } from "../ipc/watcher";
import { KeymapHelp, useBinding } from "../keymap";
import { type Caret, Editor, Header, loadLanguage, StatusLine, useSaveOnWindowClose } from "./editor";

/* Asked again when `ide desktop open-file` names the file again, for its new place. */
function useWindowFile() {
  const [file, setFile] = useState<WindowFile>();
  useEffect(() => {
    const ask = () => window_file().then((answer) => answer && setFile(answer));
    const listening = getCurrentWindow().listen("window-file-changed", ask);
    void listening.then(ask);
    return () => void listening.then((stopListening) => stopListening());
  }, []);
  return file;
}

export function FileWindow() {
  const file = useWindowFile();
  const [text, setText] = useState<string>();
  const [error, setError] = useState("");
  const [view, setView] = useState<EditorView>();
  const [caret, setCaret] = useState<Caret>();
  useSaveOnWindowClose();
  useBinding(true, {
    keys: "Ctrl+F4",
    mac: "Ctrl+KeyW",
    where: "anywhere",
    name: "Close the window",
    action: () => void getCurrentWindow().close(),
  });
  useEffect(() => {
    if (!file) {
      return;
    }
    Promise.all([read_file(file.folder, file.path), loadLanguage(file.path)?.catch(() => undefined)]).then(
      ([read]) => setText(read),
      (failure) => setError(String(failure)),
    );
    // A folder outside git may be the home folder, too much to watch: there the window's focus reloads the file.
    if (!file.inRepository) {
      return;
    }
    void watch(file.folder);
    return () => void unwatch(file.folder);
  }, [file?.path]);
  if (!file) {
    return null;
  }
  const save = (edited: string, expected: string | null) =>
    write_file(file.folder, file.path, edited, expected).then(
      () => setError(""),
      (failure) => {
        setError(String(failure));
        return Promise.reject(failure);
      },
    );
  return (
    <main class="editing file-window">
      <KeymapHelp />
      <div class="layer">
        <Header cwd={file.folder} path={file.path} error={error} />
        {text !== undefined && (
          <div class="editor-frame">
            <Editor
              cwd={file.folder}
              doc={text}
              path={file.path}
              goTo={file.place ?? undefined}
              onSave={save}
              onCaret={setCaret}
              onGone={() => setError("The file is gone from the disk")}
              onDiskTextLoaded={() => setError("")}
              onView={setView}
            />
          </div>
        )}
        {view && <StatusLine view={view} path={file.path} caret={caret} gitState="" />}
      </div>
    </main>
  );
}
