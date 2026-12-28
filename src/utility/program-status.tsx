/* A program's status in its shell's tab and its project's (Claude Code's, OSC 7501 via herdr-core): a dot, and a sound
   when it finishes or needs input. The sounds are NotificationSounds.com's "Relax" and "That Was Quick", CC BY 4.0. */
import type { ProgramStatus } from "../ipc/runner";

const finished = new URL("../sounds/finished.mp3", import.meta.url).href;
const needsInput = new URL("../sounds/needs-input.mp3", import.meta.url).href;

/** Sounds a change of state. The first one heard is silent: a reattached shell repeats its last. */
export function playStatusChange(before?: ProgramStatus["state"], after?: ProgramStatus["state"]) {
  if (!before || !after || before === after) {
    return;
  }
  const sound = after === "blocked" ? needsInput : before === "working" && finished;
  // A browser refuses until the page is first clicked.
  if (sound) {
    new Audio(sound).play().catch(() => undefined);
  }
}

const urgency: ProgramStatus["state"][] = ["idle", "working", "done", "error", "blocked"];
const said = { idle: "idle", working: "working", done: "done", error: "failed", blocked: "needs input" };

/** The one asking most of the user: blocked, then error, done, working, idle. */
export const mostUrgent = (statuses: (ProgramStatus | null | undefined)[]) =>
  statuses.reduce<ProgramStatus | null>(
    (most, status) =>
      status && (!most || urgency.indexOf(status.state) > urgency.indexOf(most.state)) ? status : most,
    null,
  );

export function StatusDot({ status }: { status: ProgramStatus | null | undefined }) {
  if (!status) {
    return null;
  }
  const what = `${status.app ?? "Program"}: ${said[status.state]}${status.kind ? ` (${status.kind})` : ""}`;
  return <span class="program-status" data-state={status.state} role="img" aria-label={what} title={what} />;
}
