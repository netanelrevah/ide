/* Git outputs: a project's git runs, each its command line and live output, shown as a utility pane tab. git() runs
   and logs one. */
import { useEffect, useLayoutEffect, useReducer, useRef } from "preact/hooks";
import { forgetOldRuns, RUN_LINES_KEPT, trimRunOutput } from "./git";
import type { Call, Event } from "../ipc/runner";

/** `argv`: what Rust runs, known once it started. */
type Run = { cwd: string; argv: string[]; events: Event[] };
// The window's runs, all its projects'; each project's tab shows its own.
const runs: Run[] = [];
const listeners = new Set<() => void>();
const rerenderAll = () => {
  for (const rerender of listeners) rerender();
};

/** Runs a git operation (ipc/git.ts) in `cwd`: resolves to its stdout lines, rejects with its stderr when it fails. */
export function git(cwd: string, start: Call) {
  const r: Run = { cwd, argv: [], events: [] };
  runs.push(r);
  return new Promise<string[]>((resolve, reject) => {
    const lines = (kind: Event["kind"]) => r.events.flatMap((e) => ("line" in e && e.kind === kind ? [e.line] : []));
    const push = (e: Event) => {
      if (e.kind !== "exit" && r.events.at(-1)?.kind === "progress") r.events.pop();
      r.events.push(e);
      rerenderAll();
      if (e.kind !== "exit") return;
      if (e.code === 0) resolve(lines("stdout"));
      else reject(new Error(lines("stderr").join("\n") || `exit ${e.code ?? "killed"}`));
      trimRunOutput(r.events);
      forgetOldRuns(runs);
    };
    start(cwd, push).then(
      ({ pipeline: [argv = []] }) => {
        r.argv = argv;
        rerenderAll();
      },
      (err) => {
        push({ kind: "stderr", line: String(err) });
        push({ kind: "exit", code: null });
      },
    );
  });
}

function useRerenderOnRuns() {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const listener = () => rerender(0);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
}

const exitOf = (r: Run) => r.events.find((e) => e.kind === "exit");

/* The tab's label: a red dot while the project's last finished run failed. */
export function GitOutputLabel({ cwd }: { cwd: string }) {
  useRerenderOnRuns();
  const last = runs.findLast((r) => r.cwd === cwd && exitOf(r));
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
    if (shown && following.current) box.current!.scrollTop = box.current!.scrollHeight;
  });
  // A block per run: its command line with the exit code (or "running") at the right, its output under it.
  return (
    <div
      class="output"
      ref={box}
      onScroll={({ currentTarget: o }) => {
        following.current = o.scrollTop + o.clientHeight >= o.scrollHeight - 1;
      }}
    >
      {runs
        .filter((r) => shown && r.cwd === cwd)
        .map((r) => {
          const exit = exitOf(r);
          const lines = r.events.filter((e) => "line" in e).slice(-RUN_LINES_KEPT); // a running one isn't trimmed yet
          return (
            <section class="run">
              <header title={r.argv.join(" ")}>
                <b>{r.argv.join(" ")}</b>
                <i class={exit && exit.code !== 0 ? "fail" : ""}>
                  {exit ? `exit ${exit.code ?? "killed"}` : "running"}
                </i>
              </header>
              {lines.length > 0 && (
                <pre>
                  {lines.map((e) => (
                    <span class={e.kind}>{e.line}</span>
                  ))}
                </pre>
              )}
            </section>
          );
        })}
    </div>
  );
}
