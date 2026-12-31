const shownAgentShell = (from: Element) =>
  from.closest(".panes")?.querySelector<HTMLElement>(".layer[data-agent]:not([hidden])");

export const showsAgentShell = (from: Element) => !!shownAgentShell(from);

export function pasteToAgent(from: Element, text: string) {
  const field = shownAgentShell(from)?.querySelector("textarea");
  if (!field) {
    return false;
  }
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  field.focus();
  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  return true;
}

export type CodeLines = { path: string; first: number; last: number; code: string; revision?: string };

export const describeLines = ({ path, first, last, revision }: CodeLines) =>
  `${path}:${first}${last > first ? `-${last}` : ""}${revision ? ` at ${revision.slice(0, 7)}` : ""}`;

export function quoteCode(lines: CodeLines) {
  const longestRun = Math.max(2, ...(lines.code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  return `${describeLines(lines)}\n${fence}\n${lines.code}\n${fence}\n`;
}
