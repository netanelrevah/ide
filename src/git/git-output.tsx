/* Git outputs: a project's git runs, each its command line and live output, shown in the terminal pane. git() runs and
   logs one. */
import { Component } from "preact";
import { useEffect, useLayoutEffect, useReducer, useRef } from "preact/hooks";
import type { Call, Event } from "../ipc/runner";
import { copyItem, showMenu } from "../menu";
import { forgetOldRuns, RUN_LINES_KEPT, trimRunOutput } from "./git";

/** `argv`: what Rust runs, known once it started. */
type Run = { cwd: string; argv: string[]; events: Event[] };
// The window's runs, all its projects'; each project's git outputs show its own.
const runs: Run[] = [];
const listeners = new Set<() => void>();
const rerenderAll = () => {
  for (const rerender of listeners) {
    rerender();
  }
};

/** Runs a git operation (ipc/git.ts) in `cwd`: resolves to its stdout lines, rejects with its stderr when it fails. */
export function git(cwd: string, start: Call) {
  const run: Run = { cwd, argv: [], events: [] };
  runs.push(run);
  return new Promise<string[]>((resolve, reject) => {
    const linesOf = (kind: Event["kind"]) =>
      run.events.flatMap((event) => ("line" in event && event.kind === kind ? [event.line] : []));
    const push = (event: Event) => {
      if (event.kind !== "exit" && run.events.at(-1)?.kind === "progress") {
        run.events.pop();
      }
      run.events.push(event);
      rerenderAll();
      if (event.kind !== "exit") {
        return;
      }
      if (event.code === 0) {
        resolve(linesOf("stdout"));
      } else {
        reject(new Error(linesOf("stderr").join("\n") || `exit ${event.code ?? "killed"}`));
      }
      trimRunOutput(run.events);
      forgetOldRuns(runs);
    };
    start(cwd, push).then(
      ({ pipeline: [argv = []] }) => {
        run.argv = argv;
        rerenderAll();
      },
      (error) => {
        push({ kind: "stderr", line: String(error) });
        push({ kind: "exit", code: null });
      },
    );
  });
}

function useRerenderOnRuns() {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const listener = () => rerender(0);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
}

const exitOf = (run: Run) => run.events.find((event) => event.kind === "exit");

/* The sidebar row's label: a red dot while the project's last finished run failed. */
export function GitOutputLabel({ cwd }: { cwd: string }) {
  useRerenderOnRuns();
  const last = runs.findLast((run) => run.cwd === cwd && exitOf(run));
  return (
    <>
      git outputs
      {last && exitOf(last)!.code !== 0 && (
        <span class="program-status" data-state="error" role="img" aria-label="Failed" title="The last run failed" />
      )}
    </>
  );
}

/* Shown, it opens at the last run and follows new ones until scrolled up. */
export function GitOutput({ cwd, shown }: { cwd: string; shown: boolean }) {
  useRerenderOnRuns();
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    following.current = true;
  }, [shown]);
  useLayoutEffect(() => {
    if (shown && following.current) {
      box.current!.scrollTop = box.current!.scrollHeight;
    }
  });
  // A block per run: its command line with the exit code (or "running") at the right, its output under it.
  return (
    <div
      class="output"
      ref={box}
      onScroll={({ currentTarget }) => {
        following.current = currentTarget.scrollTop + currentTarget.clientHeight >= currentTarget.scrollHeight - 1;
      }}
    >
      {runs
        .filter((run) => shown && run.cwd === cwd)
        .map((run) => (
          <RunBlock key={run} run={run} argv={run.argv} events={run.events.length} last={run.events.at(-1)} />
        ))}
    </div>
  );
}

type RunBlockProps = { run: Run; argv: string[]; events: number; last?: Event };

/* Drawn again only when its run changed (`argv`, `events`, `last`: a progress line replaces the one before): the
   finished ones, up to a thousand, stay as they are while a new one prints. */
class RunBlock extends Component<RunBlockProps> {
  shouldComponentUpdate({ argv, events, last }: RunBlockProps) {
    return argv !== this.props.argv || events !== this.props.events || last !== this.props.last;
  }
  render({ run }: RunBlockProps) {
    const exit = exitOf(run);
    const command = run.argv.join(" ");
    const lines = run.events.filter((event) => "line" in event).slice(-RUN_LINES_KEPT); // a running one isn't trimmed yet
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: the section only catches the right click
      <section
        class="run"
        onContextMenu={(event) => {
          const selected = getSelection()!.toString();
          showMenu(event, "Run actions", [
            !!selected && copyItem("Copy", selected),
            copyItem("Copy command", command),
            lines.length > 0 && copyItem("Copy output", lines.map(({ line }) => line).join("\n")),
          ]);
        }}
      >
        <header title={command}>
          <b>{command}</b>
          <i class={exit && exit.code !== 0 ? "fail" : ""}>{exit ? `exit ${exit.code ?? "killed"}` : "running"}</i>
        </header>
        {lines.length > 0 && (
          <pre>
            {lines.map(({ kind, line }) => (
              <span class={kind}>{line}</span>
            ))}
          </pre>
        )}
      </section>
    );
  }
}
