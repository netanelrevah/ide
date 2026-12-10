/* A program's status in its shell's tab and its project's (Claude Code's, OSC 7501 via herdr-core): a dot. */
import type { ProgramStatus } from "../ipc/runner";

const urgency: ProgramStatus["state"][] = ["idle", "working", "done", "error", "blocked"];
const said = { idle: "idle", working: "working", done: "done", error: "failed", blocked: "needs input" };

/** The one asking most of the user: blocked, then error, done, working, idle. */
export const mostUrgent = (statuses: (ProgramStatus | null | undefined)[]) =>
  statuses.reduce<ProgramStatus | null>(
    (most, s) => (s && (!most || urgency.indexOf(s.state) > urgency.indexOf(most.state)) ? s : most),
    null,
  );

export function StatusDot({ status }: { status: ProgramStatus | null | undefined }) {
  if (!status) return null;
  const what = `${status.app ?? "Program"}: ${said[status.state]}${status.kind ? ` (${status.kind})` : ""}`;
  return <span class="program-status" data-state={status.state} role="img" aria-label={what} title={what} />;
}
