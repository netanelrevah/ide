/* A list of changed files, flat or as a folder tree (folders first, like Files): Changes' lists and the files that
   differ between two points. What a click, the menus and the hover buttons do is the caller's. */
import { type ComponentChildren, Fragment } from "preact";
import { useState } from "preact/hooks";
import { type Change, type ChangeFolder, changeTree } from "../git/git";
import { copyItem, type MenuItems, showMenu } from "../menu";
import { indentRow, toggleItem } from "./section";

export const ROWS_SHOWN = 500; // per list: a lost .gitignore lists tens of thousands, too many rows to render

export type TreeProps = {
  byDirectory: boolean;
  /** Collapsed folders of the tree, as `list:path` ("Staged:src/ui"). */
  collapsed: string[];
  onCollapsed: (collapsed: string[]) => void;
};
type Props = TreeProps & {
  name: string;
  changes: Change[];
  open?: string;
  onOpen: (change: Change) => void;
  listActions: (change: Change) => MenuItems;
  listFolderActions?: (path: string) => MenuItems;
  /** On hover, over the counts; no `change` for a folder. */
  renderButtons?: (path: string, change?: Change) => ComponentChildren;
};

/* Opens on press: the press blurs the editor, which saves, and the list refreshed after it may shift a row under
   the pointer before the click lands. A keyboard click (detail 0) opens too. */
function ChangeRow({
  change,
  open,
  grouped,
  depth,
  onOpen,
}: {
  change: Change;
  open: boolean;
  grouped: boolean;
  depth: number;
  onOpen: () => void;
}) {
  const slash = change.path.lastIndexOf("/");
  return (
    <button
      class="section-row"
      style={indentRow(depth)}
      title={change.path}
      aria-current={open}
      onMouseDown={(event) => event.button === 0 && onOpen()}
      onClick={(event) => event.detail === 0 && onOpen()}
    >
      <span class={`git-status ${change.status}`}>{change.status}</span>
      <span class="change-name">{change.path.slice(slash + 1)}</span>
      <span class="row-secondary">{!grouped && change.path.slice(0, Math.max(slash, 0))}</span>
      {change.added !== undefined && (
        <span class="row-meta">
          <span class="added">+{change.added}</span> <span class="deleted">−{change.deleted}</span>
        </span>
      )}
    </button>
  );
}

export function ChangeList({
  name,
  changes,
  open,
  onOpen,
  listActions,
  listFolderActions,
  renderButtons,
  byDirectory,
  collapsed,
  onCollapsed,
}: Props) {
  const [limit, setLimit] = useState(ROWS_SHOWN);
  const [filter, setFilter] = useState("");
  const filterable = changes.length > ROWS_SHOWN;
  const matching = filterable
    ? changes.filter((change) => change.path.toLowerCase().includes(filter.toLowerCase()))
    : changes;
  const shown = matching.slice(0, limit);
  const renderChange = (change: Change, depth = 0) => (
    // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click
    <div
      key={change.path}
      class="git-row"
      onContextMenu={(event) =>
        showMenu(event, "Change actions", [
          ...listActions(change),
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
        onOpen={() => onOpen(change)}
      />
      {renderButtons && <span class="row-actions">{renderButtons(change.path, change)}</span>}
    </div>
  );
  const renderFolder = (parent: ChangeFolder, depth: number): ComponentChildren => (
    <>
      {parent.folders.map((folder) => {
        const key = `${name}:${folder.path}`;
        const expanded = !collapsed.includes(key);
        return (
          <Fragment key={folder.path}>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click */}
            <div
              class="git-row"
              onContextMenu={(event) =>
                showMenu(event, "Folder actions", [
                  ...(listFolderActions?.(folder.path) ?? []),
                  copyItem("Copy path", folder.path),
                ])
              }
            >
              <button
                class="section-row"
                style={indentRow(depth)}
                aria-expanded={expanded}
                onClick={() => onCollapsed(toggleItem(collapsed, key))}
              >
                <span class="twisty">{expanded ? "▾" : "▸"}</span>
                {folder.name}
              </button>
              {renderButtons && <span class="row-actions">{renderButtons(folder.path)}</span>}
            </div>
            {expanded && renderFolder(folder, depth + 1)}
          </Fragment>
        );
      })}
      {parent.changes.map((change) => renderChange(change, depth))}
    </>
  );
  const left = matching.length - shown.length;
  return (
    <>
      {filterable && (
        <input
          type="search"
          class="section-filter"
          aria-label={`Filter ${name.toLowerCase()} files`}
          placeholder="Filter by path"
          value={filter}
          onInput={(event) => setFilter(event.currentTarget.value)}
        />
      )}
      {byDirectory ? renderFolder(changeTree(shown), 0) : shown.map((change) => renderChange(change))}
      {left > 0 && (
        <p class="section-note">
          <button class="hint" onClick={() => setLimit(limit + ROWS_SHOWN)}>
            Show {Math.min(left, ROWS_SHOWN)} more
          </button>{" "}
          of {left}
        </p>
      )}
    </>
  );
}

export function DiffButton({ path, onDiff }: { path: string; onDiff: () => void }) {
  return (
    <button class="stage" title="Show the diff" aria-label={`Show the diff of ${path}`} onClick={onDiff}>
      ±
    </button>
  );
}

type DiffListProps = TreeProps & {
  name: string;
  changes: Change[];
  onDiff: (change: Change) => void;
  onOpenFile: (path: string) => void;
  /** The files a click opens, a button showing their diff; without it a click shows the diff. */
  opensFile?: (change: Change) => boolean;
};

/* Files that differ between two commits. */
export function DiffList({ onDiff, onOpenFile, opensFile, ...list }: DiffListProps) {
  const [open, setOpen] = useState<string>();
  const showDiff = (change: Change) => {
    setOpen(change.path);
    onDiff(change);
  };
  const openFile = (change: Change) => {
    setOpen(change.path);
    onOpenFile(change.path);
  };
  return (
    <ChangeList
      {...list}
      open={open}
      onOpen={(change) => (opensFile?.(change) ? openFile(change) : showDiff(change))}
      listActions={(change) => [
        { label: "Show the diff", action: () => showDiff(change) },
        { label: "Open the file", action: () => openFile(change) },
      ]}
      renderButtons={
        opensFile && ((path, change) => change && <DiffButton path={path} onDiff={() => showDiff(change)} />)
      }
    />
  );
}
