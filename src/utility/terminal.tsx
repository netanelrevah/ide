/* Terminal: xterm.js on a herdr-core shell; it outlives the view. */
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  attach_terminal,
  open_terminal,
  type ProgramStatus,
  reconnect_terminals,
  resize_terminal,
  type TerminalMessage,
  write_terminal,
} from "../ipc/runner";
import { mac } from "../keymap";

/* An xterm in `host`, 80 columns (views.md), rows fitted to it, drawn with tokens.css and the host's font: xterm draws
   its own text, so it reads them. Columns are fixed: the fit addon would take 14px off them for the overlay scrollbar,
   which gets a gutter of its own (project.css `.terminal`).
   Bold is 500, the heaviest bundled weight (700 would be faked, smearing the glyphs). */
const ansiColours = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

export function openXterm(host: HTMLElement) {
  const style = getComputedStyle(host);
  const token = (name: string) => style.getPropertyValue(name);
  const fontSize = Number.parseFloat(style.fontSize),
    fontFamily = token("--font-mono");
  // xterm's lineHeight scales its glyph box (the font's ascent + descent, in device pixels) and floors the row, not
  // the font size: this ratio makes the row the host's CSS line height, the editor's.
  const measure = new OffscreenCanvas(1, 1).getContext("2d")!;
  measure.font = `${fontSize}px ${fontFamily}`;
  const metrics = measure.measureText("W");
  const glyphBox = Math.ceil((metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) * devicePixelRatio);
  const term = new XTerm({
    fontFamily,
    fontSize,
    lineHeight: (Number.parseFloat(style.lineHeight) * devicePixelRatio + 0.5) / glyphBox,
    fontWeightBold: "500",
    // The editor's caret; a program can still ask for another shape (DECSCUSR).
    cursorStyle: "bar",
    cursorWidth: 2,
    // Under a program reading the mouse (Claude Code), a Mac's ⌥ drag selects, as Shift does elsewhere.
    macOptionClickForcesSelection: true,
    theme: {
      background: token("--bg-editor"),
      foreground: token("--text"),
      cursor: token("--set-state"),
      selectionBackground: token("--bg-selection"),
      scrollbarSliderBackground: token("--border-control"),
      scrollbarSliderHoverBackground: token("--neutral-marker"),
      ...Object.fromEntries(
        ansiColours.flatMap((colour) => [
          [colour, token(`--ansi-${colour}`)],
          [`bright${colour[0]?.toUpperCase()}${colour.slice(1)}`, token(`--ansi-bright-${colour}`)],
        ]),
      ),
    },
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(host);
  // Shift+Enter sends ESC CR (Alt+Enter), Claude Code's newline: xterm sends a plain CR for it.
  // Ctrl+V (and Ctrl+Shift+V) is the browser's paste, which xterm handles, not a ^V for the shell.
  // Ctrl+C copies a selection and clears it, else it's ^C; Ctrl+Shift+C only copies (Windows Terminal's keys).
  // A Mac's Ctrl is the shell's: ⌘C and ⌘V copy and paste there, as the browser's own.
  term.attachCustomKeyEventHandler((event) => {
    const ctrl = !mac && event.ctrlKey && !event.altKey;
    if (ctrl && event.code === "KeyC" && (event.shiftKey || term.hasSelection())) {
      if (event.type === "keydown" && term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection());
        term.clearSelection();
      }
      return false;
    }
    if (event.key !== "Enter" || !event.shiftKey || event.ctrlKey || event.altKey)
      return !(ctrl && event.code === "KeyV");
    if (event.type === "keydown") term.input("\x1b\r");
    return false;
  });
  // A clipboard without text (an image) sends Alt+V instead: Claude Code reads the image itself on it (Windows).
  // xterm would also send an empty bracketed paste (ESC[200~ ESC[201~), which a prompt reads as stray keys.
  host.addEventListener(
    "paste",
    (event) => {
      if (event.clipboardData?.getData("text")) return;
      event.stopPropagation();
      term.input("\x1bv");
    },
    true,
  );
  // The last written row (or the cursor's), in the buffer.
  const lastWrittenRow = () => {
    const buffer = term.buffer.active;
    for (let y = buffer.length - 1; y > buffer.baseY + buffer.cursorY; y--)
      if (buffer.getLine(y)?.translateToString(true)) return y;
    return buffer.baseY + buffer.cursorY;
  };
  // Output sits at the bottom, the blank rows over it, until it fills the view; only drawn there, the shell's rows
  // stay as they are (a full-screen program's buffer isn't moved).
  term.onRender(() => {
    const buffer = term.buffer.active,
      screen = host.querySelector<HTMLElement>(".xterm-screen")!;
    const blank = buffer.type === "normal" && buffer.baseY === 0 ? term.rows - 1 - lastWrittenRow() : 0;
    screen.style.transform = blank > 0 ? `translateY(${(blank * screen.clientHeight) / term.rows}px)` : "";
  });
  // The rows under the output are blank space, not text: a selection stops at the last written row.
  term.onSelectionChange(() => {
    const range = term.getSelectionPosition(),
      last = lastWrittenRow();
    if (!range || range.end.y <= last) return;
    if (range.start.y > last) term.clearSelection();
    else term.select(range.start.x, range.start.y, (last - range.start.y + 1) * term.cols - range.start.x);
  });
  // A hidden one (a restored shell's tab) proposes NaN rows, which xterm throws on.
  const fit = () => term.resize(80, fitAddon.proposeDimensions()?.rows || term.rows);
  fit();
  return { term, fit };
}

type TerminalProps = {
  cwd: string;
  /** Where a new shell runs: `cwd` or one of its worktrees. */
  checkout: string;
  /** A folder inside `checkout` a new shell starts in. */
  startIn?: string;
  attach?: string;
  onId?: (id: string) => void;
  onStatus?: (status: ProgramStatus | null) => void;
  onTitle?: (title: string) => void;
  /** Its shell exited (or was killed): the tab goes. */
  onExit?: () => void;
  focusOnOpen?: boolean;
};

/* `attach`: a live shell's id (from before a webview reload) to show again, its scrollback first; a new shell when
   it is gone or missing. `onId` hears the shell's id, `onStatus` its program's status (none once it exits), `onTitle`
   the title its program set (herdr-core repaints it on attach). `focusOnOpen`: one the user opened takes the keys; a
   reattached one leaves them where they are. */
export function Terminal({
  cwd,
  checkout,
  startIn,
  attach,
  onId,
  onStatus,
  onTitle,
  onExit,
  focusOnOpen,
}: TerminalProps) {
  const host = useRef<HTMLDivElement>(null);
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    const { term, fit } = openXterm(host.current!);
    if (focusOnOpen) term.focus();
    if (onTitle) term.onTitleChange(onTitle);
    const print = (m: TerminalMessage) => {
      if (!("kind" in m)) return term.write(new Uint8Array(m));
      setStopped(m.kind === "unreachable");
      if (m.kind === "unreachable") return;
      onStatus?.(m.kind === "status" ? m.status : null);
      if (m.kind === "exit") onExit?.();
    };
    const open = () => open_terminal(cwd, checkout, startIn ?? null, term.cols, term.rows, print);
    const id =
      attach === undefined ? open() : attach_terminal(attach, term.cols, term.rows, print).then(() => attach, open);
    id.then(onId, (e) => term.write(String(e)));
    // xterm answers ConPTY's startup cursor query before the id is back, so input waits on it.
    term.onData((data) => id.then((i) => write_terminal(i, data)));
    term.onResize(({ cols, rows }) => id.then((i) => resize_terminal(i, cols, rows)));
    // A full-screen program redraws on every resize: the size goes once a drag (of the window, or a pane) ends.
    let settling: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(settling);
      settling = setTimeout(fit, 200);
    });
    observer.observe(host.current!);
    return () => {
      clearTimeout(settling);
      observer.disconnect();
      term.dispose();
    };
  }, [cwd]);
  return (
    <>
      <div class="terminal" ref={host} />
      {stopped && (
        <ReconnectBar
          onReconnect={() => {
            setStopped(false);
            reconnect_terminals();
          }}
        />
      )}
    </>
  );
}

/* herdr-core stayed unreachable until reconnecting gave up; Reconnect starts it again. */
export function ReconnectBar({ onReconnect }: { onReconnect: () => void }) {
  return (
    <div class="reconnect">
      herdr-core unreachable: stopped trying
      <button class="hint" onClick={onReconnect}>
        Reconnect
      </button>
    </div>
  );
}
