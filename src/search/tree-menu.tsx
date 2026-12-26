import type { RefObject } from "preact";
import { open_with, reveal_path } from "../ipc/projects";
import { hostOs, tab } from "../web-tauri";
import type { Selection } from "./tree";

type TreeMenuProps = {
  popover: RefObject<HTMLDivElement | null>;
  cwd: string;
  row?: Selection;
  onSearchFolder: (folder: string) => void;
  onHistory: (path: string) => void;
  onTerminal: (folder: string) => void;
  onDelete: (path: string) => void;
};

type Item = [label: string, action: () => unknown];

const copy = (text: string) => navigator.clipboard.writeText(text);

export function TreeMenu({ popover, cwd, row, onSearchFolder, onHistory, onTerminal, onDelete }: TreeMenuProps) {
  const absolute = (path: string) => {
    const joined = path ? `${cwd}/${path}` : cwd;
    return hostOs === "windows" ? joined.replaceAll("/", "\\") : joined;
  };
  const item = (label: string, action: () => unknown): Item => [label, action];
  const items: (Item | "-")[] = [];
  if (row?.at) items.push(item("Copy path", () => copy(`${row.path}:${row.at!.line}`)));
  else if (row) {
    const mac = hostOs === "macos";
    // Rust does these two on its own desktop: a tab's is the server's, and on Linux they do nothing.
    const onDesktop = !tab && hostOs !== "linux";
    const folder = row.folder ? row.path : row.path.split("/").slice(0, -1).join("/");
    items.push(
      item("Copy name", () => copy(row.path.split("/").at(-1)!)),
      item("Copy path", () => copy(row.path)),
      item("Copy absolute path", () => copy(absolute(row.path))),
      "-",
      item("Open terminal here", () => onTerminal(folder)),
    );
    if (onDesktop) items.push(item(mac ? "Show in Finder" : "Show in Explorer", () => reveal_path(absolute(row.path))));
    if (row.folder) items.push(item("Search in this folder", () => onSearchFolder(row.path)));
    else if (onDesktop) items.push(item(mac ? "Quick Look" : "Open with…", () => open_with(cwd, row.path)));
    items.push(item("File history", () => onHistory(row.path)));
    if (!row.folder)
      items.push(
        "-",
        item("Delete…", () => onDelete(row.path)),
      );
  }
  return (
    <div class="menu tree-menu" popover="auto" ref={popover} role="menu" aria-label="Row actions">
      {items.map((item, index) =>
        item === "-" ? (
          <hr key={index} />
        ) : (
          <button
            key={item[0]}
            class="menu-item"
            role="menuitem"
            onClick={() => {
              popover.current!.hidePopover();
              void item[1]();
            }}
          >
            {item[0]}
          </button>
        ),
      )}
    </div>
  );
}
