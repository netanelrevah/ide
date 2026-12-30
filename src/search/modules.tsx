/* The checkout's workspace modules in the file tree: each one's toggle, and a line per workspace above the tree. A
   project and its worktrees share the active ones. An inactive module is left out of the searches at once, and of its
   language server at the server's next start. */
import { useEffect, useRef, useState } from "preact/hooks";
import {
  onModulesChanged,
  workspaces as readWorkspaces,
  set_active_modules,
  type Workspace,
  type WorkspaceKind,
} from "../ipc/modules";
import { onFileChanged } from "../ipc/watcher";
import { TechIcon } from "../shell-icon";
import "./modules.css";

const kindNames: Record<WorkspaceKind, string> = { go: "Go", python: "Python" };
const manifests = ["go.work", "pyproject.toml"];

/* What a kind's server was given: nothing while every module is active, as it reads the workspace itself. */
const givenModules = (workspaces: Workspace[], kind: WorkspaceKind) => {
  const workspace = workspaces.find((each) => each.kind === kind);
  return workspace?.inactive.length ? JSON.stringify([workspace.active, workspace.inactive]) : "";
};

/** The workspaces, kept up to date, and what sets a kind's active modules (null: all). `onChanged`: a running server of
    this language still has the modules from before. */
export function useWorkspaces(cwd: string, onChanged: (language: WorkspaceKind) => void) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const latest = useRef<Workspace[]>(undefined);
  const reads = useRef(0);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const show = (next: Workspace[]) => {
    const before = latest.current;
    if (JSON.stringify(before) === JSON.stringify(next)) {
      return;
    }
    latest.current = next;
    setWorkspaces(next);
    if (!before) {
      return;
    }
    for (const kind of ["go", "python"] as const) {
      if (givenModules(before, kind) !== givenModules(next, kind)) {
        onChanged(kind);
      }
    }
  };
  // After the toggles still being written, which it would show undone.
  const read = async () => {
    const turn = ++reads.current;
    await writes.current.catch(() => undefined);
    const next = await readWorkspaces(cwd);
    if (turn === reads.current) {
      show(next);
    }
  };
  useEffect(() => {
    void read();
    const stops = manifests.map((file) => onFileChanged(cwd, file, () => void read()));
    stops.push(onModulesChanged(() => void read()));
    return () => {
      for (const stop of stops) {
        stop();
      }
    };
  }, []);
  // Shown before Rust answers, so a quick second toggle starts from the first; an answer from before it is dropped.
  const setActive = (kind: WorkspaceKind, modules: string[] | null) => {
    reads.current++;
    show(
      latest.current!.map((workspace) => {
        if (workspace.kind !== kind) {
          return workspace;
        }
        const all = [...workspace.active, ...workspace.inactive].sort();
        const isActive = (module: string) => !modules || modules.includes(module);
        return {
          kind,
          active: all.filter(isActive),
          inactive: all.filter((module) => !isActive(module)),
          required: workspace.required.filter((module) => !isActive(module)),
        };
      }),
    );
    writes.current = writes.current.catch(() => undefined).then(() => set_active_modules(cwd, kind, modules));
    void writes.current.finally(read);
  };
  return { workspaces, setActive };
}

export type Modules = ReturnType<typeof useWorkspaces>;

/** The workspaces `folder` is a module of, and what switches it in each. */
export const moduleToggles = ({ workspaces, setActive }: Modules, folder: string) =>
  workspaces.flatMap(({ kind, active, inactive }) => {
    const isActive = active.includes(folder);
    if (!isActive && !inactive.includes(folder)) {
      return [];
    }
    const toggle = () => setActive(kind, isActive ? active.filter((other) => other !== folder) : [...active, folder]);
    return [{ kind, name: kindNames[kind], isActive, toggle }];
  });

/** `folder` is no active module, holds none and is in none; in nested modules the nearest one counts. */
export function isOutsideModules({ workspaces }: Modules, folder: string) {
  const active = workspaces.flatMap((workspace) => workspace.active);
  const around = [...active, ...workspaces.flatMap(({ inactive }) => inactive)]
    .filter((module) => `${folder}/`.startsWith(`${module}/`))
    .sort((a, b) => b.length - a.length);
  return !active.includes(around[0]!) && !active.some((module) => module.startsWith(`${folder}/`));
}

/** "3/40" for a folder with modules inside, once some module is inactive. */
export function countInside({ workspaces }: Modules, folder: string) {
  if (!workspaces.some(({ inactive }) => inactive.length)) {
    return undefined;
  }
  const count = (modules: string[]) => modules.filter((module) => module.startsWith(`${folder}/`)).length;
  const active = count(workspaces.flatMap((workspace) => workspace.active));
  const all = active + count(workspaces.flatMap((workspace) => workspace.inactive));
  return all ? `${active}/${all}` : undefined;
}

const keepFocus = (event: MouseEvent) => event.preventDefault();

export function ModuleToggle({
  folder,
  kind,
  name,
  isActive,
  toggle,
}: ReturnType<typeof moduleToggles>[number] & { folder: string }) {
  return (
    <button
      class="module-toggle"
      tabIndex={-1}
      aria-label={`${name} module ${folder}`}
      title={
        isActive
          ? `Active ${name} module. Click to leave it out of searches and the language server`
          : `Inactive ${name} module, left out of searches and the language server. Click to activate it`
      }
      aria-pressed={isActive}
      onMouseDown={keepFocus}
      onClick={toggle}
    >
      <TechIcon name={kind} />
    </button>
  );
}

export function WorkspaceLines({ workspaces, setActive }: Modules) {
  return (
    <>
      {workspaces.map(({ kind, active, inactive, required }) => {
        const action = (label: string, modules: string[] | null, disabled = false) => (
          <button tabIndex={-1} disabled={disabled} onMouseDown={keepFocus} onClick={() => setActive(kind, modules)}>
            {label}
          </button>
        );
        return (
          <fieldset key={kind} class="workspace-line" aria-label={`${kindNames[kind]} modules`}>
            <TechIcon name={kind} />
            <span>
              {active.length}/{active.length + inactive.length} active
            </span>
            {action("Activate all", null, inactive.length === 0)}
            {action("Deactivate all", [], active.length === 0)}
            {required.length > 0 && action(`Add the ${required.length} they require`, [...active, ...required])}
          </fieldset>
        );
      })}
    </>
  );
}
