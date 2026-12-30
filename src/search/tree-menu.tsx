import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import { type ExcludeList, excludes, set_excluded } from "../ipc/modules";
import { open_with, reveal_path } from "../ipc/projects";
import { copyItem, folderLabel, MenuButtons, type MenuItem, nativePath, onDesktop, placeMenu } from "../menu";
import { hostOs } from "../web-tauri";
import type { Selection } from "./tree";

type TreeMenuProps = {
  popover: RefObject<HTMLDivElement | null>;
  cwd: string;
  row?: Selection;
  onOpen: (row: Selection) => void;
  onSearchFolder: (folder: string) => void;
  onHistory: (path: string) => void;
  onTerminal: (folder: string) => void;
  onCreate: (parent: string, folder: boolean) => void;
  onRename: (row: Selection) => void;
  onDelete: (path: string) => void;
  /** The row's own buttons (the eye, the modules'), for the keyboard. */
  toggles: MenuItem[];
};

export function TreeMenu({
  popover,
  cwd,
  row,
  onOpen,
  onSearchFolder,
  onHistory,
  onTerminal,
  onCreate,
  onRename,
  onDelete,
  toggles,
}: TreeMenuProps) {
  const [lists, setLists] = useState<ExcludeList[]>([]);
  useEffect(() => {
    let replaced = false;
    setLists([]);
    if (row && !row.at) {
      void excludes(cwd, row.path).then((read) => replaced || setLists(read));
    }
    return () => {
      replaced = true;
    };
  }, [cwd, row]);
  // Grown by the lists, it may pass the window's end.
  useLayoutEffect(() => {
    if (popover.current!.matches(":popover-open")) {
      placeMenu(popover.current!);
    }
  }, [lists]);
  const items: (MenuItem | "-")[] = [];
  if (row && !row.folder) {
    items.push({ label: "Open", keys: "Enter", action: () => onOpen(row) }, "-");
  }
  if (row?.at) {
    items.push(copyItem("Copy path", `${row.path}:${row.at.line}`));
  } else if (row) {
    const absolute = nativePath(row.path ? `${cwd}/${row.path}` : cwd);
    const folder = row.folder ? row.path : row.path.split("/").slice(0, -1).join("/");
    items.push(
      copyItem("Copy name", row.path.split("/").at(-1)!),
      copyItem("Copy path", row.path),
      copyItem("Copy absolute path", absolute),
      "-",
      { label: "Open terminal here", action: () => onTerminal(folder) },
    );
    if (onDesktop()) {
      items.push({ label: folderLabel(), action: () => reveal_path(absolute) });
    }
    if (row.folder) {
      items.push({ label: "Search in this folder", action: () => onSearchFolder(row.path) });
    } else if (onDesktop()) {
      items.push({ label: hostOs === "macos" ? "Quick Look" : "Open with…", action: () => open_with(cwd, row.path) });
    }
    items.push(
      { label: "File history", action: () => onHistory(row.path) },
      ...toggles,
      "-",
      { label: "New file…", action: () => onCreate(folder, false) },
      { label: "New folder…", action: () => onCreate(folder, true) },
      { label: "Rename…", action: () => onRename(row) },
    );
    if (!row.folder) {
      items.push({ label: "Delete…", danger: true, action: () => onDelete(row.path) });
    }
    // Last: they arrive after the menu shows, and nothing moves under the mouse.
    if (lists.length > 0) {
      items.push("-");
    }
    for (const { list, file, excluded } of lists) {
      const name = { gitignore: file, ignore: file, ty: `ty's excludes (${file})`, ruff: `Ruff's excludes (${file})` };
      const label = `${excluded ? "Remove from" : "Add to"} ${name[list]}`;
      items.push({ label, action: () => set_excluded(cwd, row.path, list, !excluded) });
    }
  }
  return (
    <div class="menu tree-menu" popover="auto" ref={popover} role="menu" aria-label="Row actions">
      <MenuButtons items={items} close={() => popover.current!.hidePopover()} />
    </div>
  );
}
