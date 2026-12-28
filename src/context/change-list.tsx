/* Files that differ between two points, each opening its diff, as a list or a folder tree (folders first, like Files). */
import { type ComponentChildren, Fragment } from "preact";
import { type Change, type ChangeFolder, changeTree } from "../git/git";
import { copyItem, showMenu } from "../menu";
import { ChangeRow, ROWS_SHOWN } from "./git-section";
import { indentRow, toggleItem } from "./section";

type Props = {
  changes: Change[];
  open?: string;
  onDiff: (change: Change) => void;
  onOpenFile: (path: string) => void;
  byDirectory: boolean;
  /** Collapsed folders of the tree, as `Compared:path`. */
  collapsed: string[];
  onCollapsed: (collapsed: string[]) => void;
};

export function ChangeList({ changes, open, onDiff, onOpenFile, byDirectory, collapsed, onCollapsed }: Props) {
  const shown = changes.slice(0, ROWS_SHOWN);
  const renderChange = (change: Change, depth = 0) => (
    // biome-ignore lint/a11y/noStaticElementInteractions: the button inside is the control; the div only catches the right click
    <div
      key={change.path}
      class="git-row"
      onContextMenu={(event) =>
        showMenu(event, "Change actions", [
          { label: "Show the diff", action: () => onDiff(change) },
          { label: "Open the file", action: () => onOpenFile(change.path) },
          "-",
          copyItem("Copy name", change.path.split("/").at(-1)!),
          copyItem("Copy path", change.path),
        ])
      }
    >
      <ChangeRow
        change={change}
        open={change.path === open}
        grouped={byDirectory}
        depth={depth}
        onOpen={() => onDiff(change)}
      />
    </div>
  );
  const renderFolder = (parent: ChangeFolder, depth: number): ComponentChildren => (
    <>
      {parent.folders.map((folder) => {
        const key = `Compared:${folder.path}`;
        const expanded = !collapsed.includes(key);
        return (
          <Fragment key={folder.path}>
            <button
              class="section-row"
              style={indentRow(depth)}
              aria-expanded={expanded}
              onClick={() => onCollapsed(toggleItem(collapsed, key))}
            >
              <span class="twisty">{expanded ? "▾" : "▸"}</span>
              {folder.name}
            </button>
            {expanded && renderFolder(folder, depth + 1)}
          </Fragment>
        );
      })}
      {parent.changes.map((change) => renderChange(change, depth))}
    </>
  );
  return (
    <>
      {byDirectory ? renderFolder(changeTree(shown), 0) : shown.map((change) => renderChange(change))}
      {changes.length > shown.length && <p class="section-note">… {changes.length - shown.length} more</p>}
    </>
  );
}
