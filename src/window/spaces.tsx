/* The sidebar's Spaces (.plans/done/spaces-sidebar.md): the window's projects, each with the worktrees the user opened
   (herdr's way: git lists more, they wait in the project's "+" menu), and the shown project's shells under their
   checkouts. */
import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { answerYesOnEnter, ask } from "../ask";
import { coalesce, parseWorktrees, type Worktree } from "../git/git";
import { git } from "../git/git-output";
import { call_git_worktree_add, call_git_worktree_list, call_git_worktree_remove } from "../ipc/git";
import { onGitChanged } from "../ipc/watcher";
import { copyItem, pathItems, showMenu } from "../menu";
import { renderBadge, renderIcon, techOf } from "../panel/panel";
import { StatusDot } from "../terminal/program-status";
import type { Shells } from "../terminal/terminal-pane";
import {
  dragProject,
  folderName,
  type MoveProject,
  projectItems,
  type Statuses,
  type Tab,
  withForwardSlashes,
} from "./topbar";

// localStorage, per project, so the opened ones go along when the project moves to another window.
const openedKey = (cwd: string) => `opened-worktrees:${cwd}`;
const readOpened = (cwd: string): string[] => JSON.parse(localStorage.getItem(openedKey(cwd)) ?? "[]");
const worktreeName = (worktree: Worktree) => worktree.branch ?? worktree.head.slice(0, 7);
const branchIcon = renderIcon(
  "M5 2.5v7M5 9.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M11 3a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M11 6c0 3-6 2-6 3.5",
);
const shellIcon = renderIcon("M2.5 4l3.5 4-3.5 4M8 12h5.5");

/* Asks for a new branch until git takes it, git's error under the name; its checkout in a folder beside the project's,
   `<project>-worktrees/<branch>` (git makes the folder). Resolves to its path, undefined on No. */
function createWorktree(cwd: string, refusedBranch = "", refusal = ""): Promise<string | undefined> {
  let branch = refusedBranch;
  return ask(
    "New worktree",
    <>
      A new branch from HEAD, checked out in <code>{folderName(cwd)}-worktrees</code>.
      <input
        type="text"
        aria-label="Branch"
        placeholder="Branch"
        value={branch}
        autofocus
        onInput={(event) => (branch = event.currentTarget.value.trim())}
        onKeyDown={answerYesOnEnter}
      />
      {refusal && <span class="question-error">{refusal}</span>}
    </>,
  ).then((yes) => {
    if (!yes || !branch) {
      return undefined;
    }
    const path = `${withForwardSlashes(cwd)}-worktrees/${branch.replaceAll("/", "-")}`;
    return git(cwd, call_git_worktree_add(path, branch)).then(
      () => path,
      (error: Error) => createWorktree(cwd, branch, error.message),
    );
  });
}

/* Asks, then removes the checkout at `path`; git refuses one with changes, so its error asks again to force it.
   Resolves true once it's gone. */
const removeWorktree = (cwd: string, path: string) =>
  ask(
    "Remove the worktree",
    <>
      Delete <code>{path}</code>? Its branch stays.
    </>,
  ).then(
    (yes) =>
      yes &&
      git(cwd, call_git_worktree_remove(path, false)).then(
        () => true,
        (error: Error) =>
          ask(
            "Remove it anyway",
            <>
              {error.message}
              <br />
              Remove it with its changes, losing them?
            </>,
          ).then(
            (force) =>
              force &&
              git(cwd, call_git_worktree_remove(path, true)).then(
                () => true,
                () => false,
              ),
          ),
      ),
  );

export type Worktrees = ReturnType<typeof useWorktrees>;

/* The window's projects' worktrees, listed once for all the panes' sidebars: per project, git's other checkouts
   (`of(cwd).opened` the user opened, `.closed` the rest). An opened one git stops listing (removed, its folder
   deleted) is forgotten. Re-listed when git's view changes; outside a repository, none. */
export function useWorktrees(cwds: string[]) {
  const [listed, setListed] = useState<Record<string, Worktree[]>>({});
  const [opened, setOpened] = useState<Record<string, string[]>>({});
  const setOpenedOf = (cwd: string, paths: string[]) => {
    localStorage.setItem(openedKey(cwd), JSON.stringify(paths));
    setOpened((all) => ({ ...all, [cwd]: paths }));
  };
  useEffect(() => {
    const stops = cwds.map((cwd) => {
      const refresh = coalesce(() =>
        git(cwd, call_git_worktree_list).then(
          (lines) => {
            const worktrees = parseWorktrees(lines);
            setListed((all) => ({ ...all, [cwd]: worktrees }));
            setOpenedOf(
              cwd,
              readOpened(cwd).filter((path) => worktrees.some((worktree) => worktree.path === path)),
            );
          },
          () => setListed((all) => ({ ...all, [cwd]: [] })),
        ),
      );
      refresh();
      return onGitChanged(cwd, refresh);
    });
    return () => {
      for (const stop of stops) {
        stop();
      }
    };
  }, [cwds]);
  return {
    // `running`: checkouts with shells, shown as opened ones; `gone` those of them git no longer lists (removed under
    // a running shell, as Linux allows).
    of: (cwd: string, running: string[] = []) => {
      const main = withForwardSlashes(cwd).toLowerCase();
      const others = (listed[cwd] ?? []).filter((worktree) => worktree.path.toLowerCase() !== main);
      const isOpened = (worktree: Worktree) => [...(opened[cwd] ?? []), ...running].includes(worktree.path);
      const gone = running.filter((path) => path !== cwd && !others.some((worktree) => worktree.path === path));
      const repository = (listed[cwd] ?? []).length > 0;
      const closed = others.filter((worktree) => !isOpened(worktree));
      return { opened: others.filter(isOpened), closed, gone, repository };
    },
    open: (cwd: string, path: string) => setOpenedOf(cwd, [...readOpened(cwd), path]),
    forget: (cwd: string, path: string) =>
      setOpenedOf(
        cwd,
        readOpened(cwd).filter((openedPath) => openedPath !== path),
      ),
  };
}

/* The window's projects, each with its opened worktrees under it; a click switches, a worktree's makes it the editor's
   checkout (the project's row, its folder), the current project's marked. The pane's own project (`shells.cwd`) lists
   every checkout's shells under it: worktrees are parallel work on one repository, so they all show at once, any of
   them a click away; picking a shell makes its checkout the editor's too. A checkout's row, hovered, starts a shell there; the project's branch lists its other worktrees
   to open and "New worktree…"; × on one forgets it (the worktree stays), the bin removes it, neither while it has
   shells. */
export function ProjectList({
  tabs,
  statuses,
  current,
  worktrees,
  shells,
  checkouts,
  onCheckout,
  onMove,
  onClose,
}: {
  tabs: Tab[];
  statuses: Statuses;
  current: string;
  worktrees: Worktrees;
  shells: Shells;
  checkouts: Record<string, string>;
  onCheckout: (cwd: string, checkout: string) => void;
  onMove: MoveProject;
  onClose?: (cwd: string) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [menuFor, setMenuFor] = useState("");
  const worktreesOf = (cwd: string) => worktrees.of(cwd, cwd === shells.cwd ? shells.checkouts : []);
  // A checkout's row gives the keys to its editor (the search bar without a file): after the paint, past app.tsx's
  // effect putting them back where they were in a project switched to.
  const pickCheckout = (cwd: string, checkout: string) => {
    onCheckout(cwd, checkout);
    requestAnimationFrame(() =>
      setTimeout(() =>
        document.querySelector<HTMLElement>(".panes:not([inert]) .editing :is(.cm-content, input)")?.focus(),
      ),
    );
  };
  const newWorktree = (cwd: string) => createWorktree(cwd).then((path) => path && worktrees.open(cwd, path));
  const remove = async (cwd: string, path: string) => {
    if (!(await removeWorktree(cwd, path))) {
      return;
    }
    worktrees.forget(cwd, path);
    if (checkouts[cwd] === path) {
      onCheckout(cwd, cwd);
    }
  };
  const newShell = (checkout: string, label: string) => (
    <button
      class="sidebar-add"
      aria-label={`New shell in ${label}`}
      title="New shell"
      onClick={() => shells.add(checkout)}
    >
      {shellIcon}
    </button>
  );
  return (
    <section class="sidebar-section" aria-label="Projects">
      {tabs.map(({ cwd, project }) => {
        const { opened, gone, repository } = worktreesOf(cwd);
        const rows = [
          ...opened.map((worktree) => ({ path: worktree.path, label: worktreeName(worktree), gone: false })),
          ...gone.map((path) => ({ path, label: folderName(path), gone: true })),
        ];
        const own = cwd === shells.cwd;
        const marked = (checkout: string) => (cwd === current && checkouts[cwd] === checkout ? "page" : undefined);
        return (
          <Fragment key={cwd}>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click */}
            <div
              class={cwd === menuFor ? "sidebar-project-row menu-open" : "sidebar-project-row"}
              onContextMenu={(event) =>
                showMenu(
                  event,
                  `${folderName(cwd)} actions`,
                  projectItems(cwd, onMove, onClose && (() => onClose(cwd))).then((items) => [
                    own && { label: "New shell", action: () => shells.add(cwd) },
                    repository && { label: "New worktree…", action: () => newWorktree(cwd) },
                    "-",
                    ...items,
                  ]),
                )
              }
            >
              <button
                class="sidebar-row sidebar-project"
                aria-current={marked(cwd)}
                onClick={() => pickCheckout(cwd, cwd)}
                onPointerDown={(event) => dragProject(event, cwd, onMove)}
              >
                <span class="badge">{renderBadge(techOf(project))}</span>
                <span class="name">{folderName(cwd)}</span>
                <StatusDot status={statuses[cwd]} />
              </button>
              {own && newShell(cwd, folderName(cwd))}
              {repository && (
                <button
                  class="sidebar-add"
                  aria-label={`Open a worktree of ${folderName(cwd)}`}
                  title="Open or create a worktree"
                  onClick={() => {
                    setMenuFor(cwd);
                    menu.current!.showPopover();
                  }}
                >
                  {branchIcon}
                </button>
              )}
            </div>
            {own && <div class="sidebar-checkout">{shells.of(cwd, folderName(cwd), () => onCheckout(cwd, cwd))}</div>}
            {rows.map((row) => (
              <Fragment key={row.path}>
                {/* biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside are the controls; the div only catches the right click */}
                <div
                  class="sidebar-worktree-row"
                  onContextMenu={(event) => {
                    const idle = !shells.checkouts.includes(row.path);
                    showMenu(event, `${row.label} actions`, [
                      own && !row.gone && { label: "New shell", action: () => shells.add(row.path) },
                      "-",
                      !row.gone && copyItem("Copy branch", row.label),
                      ...(row.gone ? [copyItem("Copy path", row.path)] : pathItems(row.path)),
                      "-",
                      idle && { label: "Close", action: () => worktrees.forget(cwd, row.path) },
                      idle && { label: "Remove…", danger: true, action: () => remove(cwd, row.path) },
                    ]);
                  }}
                >
                  <button
                    class="sidebar-row sidebar-worktree"
                    title={row.gone ? `${row.path}: git no longer lists it` : row.path}
                    aria-current={marked(row.path)}
                    aria-disabled={row.gone || undefined}
                    onClick={() => !row.gone && pickCheckout(cwd, row.path)}
                  >
                    {row.gone ? (
                      <span role="img" aria-label="Gone">
                        {renderIcon("M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13M3.4 3.4l9.2 9.2")}
                      </span>
                    ) : (
                      branchIcon
                    )}
                    <span class="name">{row.label}</span>
                  </button>
                  {own && !row.gone && newShell(row.path, row.label)}
                  {!shells.checkouts.includes(row.path) && (
                    <>
                      <button
                        class="sidebar-close"
                        aria-label={`Remove ${row.label}`}
                        title="Remove the worktree (git worktree remove)"
                        onClick={() => remove(cwd, row.path)}
                      >
                        {renderIcon("M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5")}
                      </button>
                      <button
                        class="sidebar-close"
                        aria-label={`Close ${row.label}`}
                        title="Close (the worktree stays)"
                        onClick={() => worktrees.forget(cwd, row.path)}
                      >
                        ×
                      </button>
                    </>
                  )}
                </div>
                {own && (
                  <div class="sidebar-checkout">{shells.of(row.path, row.label, () => onCheckout(cwd, row.path))}</div>
                )}
              </Fragment>
            ))}
          </Fragment>
        );
      })}
      <div
        class="menu worktree-menu"
        popover="auto"
        ref={menu}
        role="menu"
        aria-label="Worktrees"
        onToggle={(event) => event.newState === "closed" && setMenuFor("")}
      >
        {worktreesOf(menuFor).closed.map((worktree) => (
          <button
            key={worktree.path}
            class="menu-item"
            role="menuitem"
            title={worktree.path}
            onClick={() => {
              menu.current!.hidePopover();
              worktrees.open(menuFor, worktree.path);
            }}
          >
            {worktreeName(worktree)}
          </button>
        ))}
        <button
          class="menu-item"
          role="menuitem"
          onClick={() => {
            const cwd = menuFor;
            menu.current!.hidePopover();
            newWorktree(cwd);
          }}
        >
          New worktree…
        </button>
      </div>
    </section>
  );
}
