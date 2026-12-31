/* Terminal: xterm.js on a herdr-core shell; it outlives the view. */
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type IMarker, Terminal as XTerm } from "@xterm/xterm";
import { useEffect, useRef, useState } from "preact/hooks";
import { copyText } from "../clipboard";
import { open_url } from "../ipc/notes";
import {
  attach_terminal,
  open_terminal,
  type ProgramStatus,
  reconnect_terminals,
  resize_terminal,
  show_terminal_display,
  type TerminalDisplay,
  type TerminalMessage,
  write_terminal,
  write_terminal_reply,
} from "../ipc/runner";
import { isMac } from "../keymap";
import { readClipboard, showMenu } from "../menu";
import { hostOs, inBrowserTab } from "../web-tauri";
import { playStatusChange } from "./program-status";

/* An xterm in `host`, 80 columns (views.md), rows fitted to it, drawn with tokens.css and the host's font: xterm draws
   its own text, so it reads them. Columns are fixed: the fit addon would take 14px off them for the overlay scrollbar,
   which gets a gutter of its own (project.css `.terminal`).
   Bold is 500, the heaviest bundled weight (700 would be faked, smearing the glyphs). */
const ansiColours = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

/* The host's font, read again on every fit: FHD's 12 px (project.css) follows the screen, so a shell opened on another
   one would keep 13 px past its card's 80 columns. */
function readHostFont(host: HTMLElement) {
  const style = getComputedStyle(host);
  const fontSize = Number.parseFloat(style.fontSize),
    fontFamily = style.getPropertyValue("--font-mono");
  // xterm's lineHeight scales its glyph box (the font's ascent + descent, in device pixels) and floors the row, not
  // the font size: this ratio makes the row the host's CSS line height, the editor's.
  const measure = new OffscreenCanvas(1, 1).getContext("2d")!;
  measure.font = `${fontSize}px ${fontFamily}`;
  const metrics = measure.measureText("W");
  const glyphBox = Math.ceil((metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) * devicePixelRatio);
  const lineHeight = (Number.parseFloat(style.lineHeight) * devicePixelRatio + 0.5) / glyphBox;
  return { fontFamily, fontSize, lineHeight };
}

export function openXterm(host: HTMLElement) {
  const style = getComputedStyle(host);
  const token = (name: string) => style.getPropertyValue(name);
  const term = new XTerm({
    ...readHostFont(host),
    fontWeightBold: "500",
    // The editor's caret; a program can still ask for another shape (DECSCUSR).
    cursorStyle: "bar",
    cursorWidth: 2,
    // Under a program reading the mouse (Claude Code), a Mac's ⌥ drag selects, as Shift does elsewhere.
    macOptionClickForcesSelection: true,
    // The commands' pass and fail marks (recordCommands), under the scrollbar; they and `unicode` are proposed APIs.
    allowProposedApi: true,
    overviewRuler: { width: 14 },
    // A program's link (OSC 8, as Claude Code prints them): in the default browser once. xterm's own opens a blank
    // popup first, which a Tauri window hands to the browser as well.
    // A program reading the mouse gets the click too, and opens the link itself; Shift (a Mac's ⌥) keeps it from the
    // program. A tab always opens it: the program's browser would be on the server's machine.
    linkHandler: {
      activate: (event, uri) => {
        if (inBrowserTab) {
          open(uri);
        } else if (term.modes.mouseTrackingMode === "none" || (isMac ? event.altKey : event.shiftKey)) {
          void open_url(uri);
        }
      },
    },
    // ConPTY keeps a line in scrollback once there: more rows add blank ones under the screen, never pull lines back
    // down. xterm otherwise would, and the shell's cursor moves would land that many rows up.
    windowsPty: hostOs === "windows" ? { backend: "conpty" } : {},
    theme: {
      background: token("--bg-editor"),
      foreground: token("--text"),
      cursor: token("--set-state"),
      selectionBackground: token("--bg-selection"),
      overviewRulerBorder: token("--bg-editor"),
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
  // xterm's own widths are Unicode 6's: an emoji is one cell there, two to the programs, whose redraws then land off.
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  term.open(host);
  // Shift+Enter sends ESC CR (Alt+Enter), Claude Code's newline: xterm sends a plain CR for it.
  // Ctrl+V (and Ctrl+Shift+V) is the browser's paste, which xterm handles, not a ^V for the shell.
  // Ctrl+C copies a selection and clears it, else it's ^C; Ctrl+Shift+C only copies (Windows Terminal's keys).
  // A Mac's Ctrl is the shell's: ⌘C and ⌘V copy and paste there, as the browser's own.
  term.attachCustomKeyEventHandler((event) => {
    const ctrl = !isMac && event.ctrlKey && !event.altKey;
    if (ctrl && event.code === "KeyC" && (event.shiftKey || term.hasSelection())) {
      if (event.type === "keydown" && term.hasSelection()) {
        copyText(term.getSelection());
        term.clearSelection();
      }
      return false;
    }
    if (event.key !== "Enter" || !event.shiftKey || event.ctrlKey || event.altKey) {
      return !(ctrl && event.code === "KeyV");
    }
    if (event.type === "keydown") {
      term.input("\x1b\r");
    }
    return false;
  });
  // A clipboard without text (an image) sends Alt+V instead: Claude Code reads the image itself on it (Windows).
  // xterm would also send an empty bracketed paste (ESC[200~ ESC[201~), which a prompt reads as stray keys.
  host.addEventListener(
    "paste",
    (event) => {
      if (event.clipboardData?.getData("text")) {
        return;
      }
      event.stopPropagation();
      term.input("\x1bv");
    },
    true,
  );
  const copySelection = () => {
    void copyText(term.getSelection());
    term.clearSelection();
  };
  const paste = async () => {
    const text = await readClipboard();
    if (text) {
      term.paste(text);
    }
  };
  // A program reading the mouse gets the right click too, unless Shift (a Mac's ⌥) keeps it from the program.
  host.addEventListener("contextmenu", (event) => {
    if (term.modes.mouseTrackingMode !== "none" && !(isMac ? event.altKey : event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    showMenu(event, "Terminal actions", [
      term.hasSelection() && { label: "Copy", keys: "Ctrl+C", action: copySelection },
      { label: "Paste", keys: "Ctrl+V", action: paste },
      { label: "Select all", action: () => term.selectAll() },
    ]);
  });
  const lastWrittenRow = () => {
    const buffer = term.buffer.active;
    for (let y = buffer.length - 1; y > buffer.baseY + buffer.cursorY; y--) {
      if (buffer.getLine(y)?.translateToString(true)) {
        return y;
      }
    }
    return buffer.baseY + buffer.cursorY;
  };
  // Output sits at the bottom, the blank rows over it, until it fills the view; only drawn there, the shell's rows
  // stay as they are (a full-screen program's buffer isn't moved). Drawn at another window's more rows, the first ones
  // are cut, not the prompt. On a resize too: xterm doesn't draw a screen that's out of view, as a shrunk host leaves it.
  let fittingRows = term.rows;
  const placeOutput = () => {
    const buffer = term.buffer.active,
      screen = host.querySelector<HTMLElement>(".xterm-screen")!;
    const blank = buffer.type === "normal" && buffer.baseY === 0 ? term.rows - 1 - lastWrittenRow() : 0;
    const moved = Math.max(0, blank) + Math.min(0, fittingRows - term.rows);
    screen.style.transform = moved ? `translateY(${(moved * 100) / term.rows}%)` : "";
  };
  term.onRender(placeOutput);
  term.onResize(placeOutput);
  // The rows under the output are blank space, not text: a selection stops at the last written row.
  term.onSelectionChange(() => {
    const range = term.getSelectionPosition(),
      last = lastWrittenRow();
    if (!range || range.end.y <= last) {
      return;
    }
    if (range.start.y > last) {
      term.clearSelection();
    } else {
      term.select(range.start.x, range.start.y, (last - range.start.y + 1) * term.cols - range.start.x);
    }
  });
  // A hidden one (a restored shell's tab) proposes NaN rows, which xterm throws on.
  const fit = () => {
    Object.assign(term.options, readHostFont(host));
    fittingRows = fitAddon.proposeDimensions()?.rows || fittingRows;
    term.resize(80, fittingRows);
  };
  fit();
  // herdr-core answers a program's cell size query (CSI 16 t) in the whole device pixels display() sends; xterm's
  // pixel mouse reports (mode 1016, Claude Code's on a Mac) are fractional CSS ones, landing cells away. Reported as
  // the clicked cell's middle in those whole pixels instead. `_core` is xterm's own, not its API.
  const cell = (): [number, number] => {
    const screen = host.querySelector<HTMLElement>(".xterm-screen")!;
    return [
      Math.round((screen.clientWidth / term.cols) * devicePixelRatio),
      Math.round((screen.clientHeight / term.rows) * devicePixelRatio),
    ];
  };
  type MouseReport = { col: number; row: number; x: number; y: number };
  const encodings = (
    term as unknown as { _core: { coreMouseService: { _encodings: Record<string, (report: MouseReport) => string> } } }
  )._core.coreMouseService._encodings;
  const encodePixels = encodings.SGR_PIXELS!;
  encodings.SGR_PIXELS = (report) => {
    const [width, height] = cell();
    return encodePixels({
      ...report,
      x: (report.col - 1) * width + (width >> 1),
      y: (report.row - 1) * height + (height >> 1),
    });
  };
  const paint = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
  const hex = (colour = "") => {
    paint.fillStyle = colour;
    paint.fillRect(0, 0, 1, 1);
    const channels = [...paint.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  };
  // What a program asking the terminal gets told: herdr-core otherwise answers with its own defaults.
  const display = (): TerminalDisplay => {
    const { foreground, background, cursor } = term.options.theme ?? {};
    return { fg: hex(foreground), bg: hex(background), cursor: hex(cursor), cell: cell() };
  };
  return { term, fit, display };
}

/** A command the shell ran: its line, folder, exit code and milliseconds. */
type Ran = { text: string; folder: string; exit: number; took?: number };
/** `jump` scrolls to it (none for one from before a reload: its line is gone), `paste` puts it at the prompt. */
export type Command = Ran & { jump?: () => void; paste: () => void };

const savedCommandsKey = (shell: string) => `commands:${shell}`;
const commandsKept = 200;
export const forgetCommands = (shell: string) => localStorage.removeItem(savedCommandsKey(shell));

/* The shell's commands, from its prompt's marks (core/shell-integration loads them into the shell: OSC 133
   shell integration, OSC 7 the folder). A command is what was typed after the prompt (B) when the next one comes
   (D, its exit code): PSReadLine's prediction is gone from the line by then. A screen cleared since takes its command
   with it. Each one gets a pass or fail mark on the scrollbar, and Ctrl+↑/↓ (⌘ on a Mac) scrolls between them. They're
   kept by the shell's id (`shell`), so a reload lists them again. */
function recordCommands(
  term: XTerm,
  host: HTMLElement,
  shell: Promise<string>,
  onCommands: (commands: Command[]) => void,
) {
  const commands: Command[] = [],
    markers: IMarker[] = [],
    style = getComputedStyle(host);
  const command = (ran: Ran, marker?: IMarker): Command => ({
    ...ran,
    jump: marker && (() => !marker.isDisposed && term.scrollToLine(marker.line)),
    paste: () => term.paste(ran.text),
  });
  const show = () => {
    commands.splice(0, commands.length - commandsKept);
    onCommands([...commands]);
  };
  shell.then((id) => {
    const saved: Ran[] = JSON.parse(localStorage.getItem(savedCommandsKey(id)) ?? "[]");
    commands.unshift(...saved.map((ran) => command(ran)));
    show();
  });
  const save = () =>
    shell.then((id) => {
      const saved = commands.map(
        (ran): Ran => ({ text: ran.text, folder: ran.folder, exit: ran.exit, took: ran.took }),
      );
      localStorage.setItem(savedCommandsKey(id), JSON.stringify(saved));
    });
  host.addEventListener(
    "keydown",
    (event) => {
      const up = event.key === "ArrowUp";
      if (!(up || event.key === "ArrowDown") || !(isMac ? event.metaKey : event.ctrlKey)) {
        return;
      }
      if (event.altKey || event.shiftKey || term.buffer.active.type !== "normal") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const top = term.buffer.active.viewportY,
        lines = markers.filter((marker) => !marker.isDisposed).map((marker) => marker.line);
      const target = up ? lines.findLast((line) => line < top) : lines.find((line) => line > top);
      if (target !== undefined) {
        term.scrollToLine(target);
      } else if (!up) {
        term.scrollToBottom();
      }
    },
    true,
  );
  let folder = "",
    typed: { marker: IMarker; column: number; entered?: number } | undefined;
  term.parser.registerOscHandler(7, (url) => {
    if (url) {
      folder = decodeURIComponent(new URL(url).pathname).replace(/^\/(?=\w:)/, "");
    }
    return true;
  });
  term.parser.registerOscHandler(133, (mark) => {
    const [kind, exit] = mark.split(";");
    if (kind === "B") {
      typed = { marker: term.registerMarker(0), column: term.buffer.active.cursorX };
    }
    if (kind !== "D" || !typed) {
      return true;
    }
    const { marker, column, entered } = typed,
      buffer = term.buffer.active;
    typed = undefined;
    let text = buffer.getLine(marker.line)?.translateToString(true, column) ?? "";
    for (let y = marker.line + 1; buffer.getLine(y)?.isWrapped; y++) {
      text += buffer.getLine(y)!.translateToString(true);
    }
    text = text.trim();
    if (marker.isDisposed || !text) {
      return true;
    }
    const ran = { text, folder, exit: Number(exit) || 0, took: entered && Date.now() - entered };
    markers.push(marker);
    const color = style.getPropertyValue(ran.exit ? "--problem-text" : "--passing");
    term.registerDecoration({ marker, overviewRulerOptions: { color } });
    commands.push(command(ran, marker));
    show();
    save();
    return true;
  });
  term.onData((data) => {
    if (typed && data.includes("\r")) {
      typed.entered = Date.now();
    }
  });
}

type TerminalProps = {
  cwd: string;
  /** Where a new shell runs: `cwd` or one of its worktrees. */
  checkout: string;
  /** A folder inside `checkout` a new shell starts in. */
  startIn?: string;
  attach?: string;
  /** The attached shell's key (none from before keys); a new shell gets a new one. */
  shellKey?: string;
  onId?: (id: string, shellKey?: string) => void;
  onStatus?: (status: ProgramStatus | null) => void;
  onTitle?: (title: string) => void;
  onCommands?: (commands: Command[]) => void;
  /** Its shell exited (or was killed): the tab goes. */
  onExit?: () => void;
  focusOnOpen?: boolean;
};

/* `attach`: a live shell's id (from before a webview reload) to show again, its scrollback first; a new shell when
   it is gone or missing. `onId` hears the shell's id and key, `onStatus` its program's status (none once it exits), `onTitle`
   the title its program set (herdr-core repaints it on attach). `focusOnOpen`: one the user opened takes the keys; a
   reattached one leaves them where they are. */
export function Terminal({
  cwd,
  checkout,
  startIn,
  attach,
  shellKey,
  onId,
  onStatus,
  onTitle,
  onCommands,
  onExit,
  focusOnOpen,
}: TerminalProps) {
  const host = useRef<HTMLDivElement>(null);
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    const { term, fit, display } = openXterm(host.current!);
    if (focusOnOpen) {
      term.focus();
    }
    if (onTitle) {
      term.onTitleChange(onTitle);
    }
    let status: ProgramStatus | null = null;
    // Done is for a user who hasn't looked yet: with the keys here, in the window in front, it shows as idle.
    const showStatus = () => {
      const seen = document.hasFocus() && document.activeElement === term.textarea;
      onStatus?.(status?.state === "done" && seen ? { ...status, state: "idle" } : status);
    };
    let followingSize = false;
    const print = (message: TerminalMessage) => {
      if (!("kind" in message)) {
        return term.write(new Uint8Array(message));
      }
      if (message.kind === "size") {
        followingSize = true;
        term.resize(message.cols, message.rows);
        followingSize = false;
        return;
      }
      setStopped(message.kind === "unreachable");
      if (message.kind === "unreachable") {
        return;
      }
      const before = status?.state;
      status = message.kind === "status" ? message.status : null;
      playStatusChange(before, status?.state);
      showStatus();
      if (message.kind !== "exit") {
        return;
      }
      opened.then(forgetCommands);
      onExit?.();
    };
    let key = shellKey;
    const open = () => {
      key = crypto.randomUUID();
      return open_terminal(cwd, checkout, startIn ?? null, key, term.cols, term.rows, print);
    };
    // Out of layout xterm keeps its 24 rows: a shell attached at them, then grown, would leave its screen in scrollback.
    const laidOut = new Promise<void>((resolve) => {
      const waiting = new ResizeObserver(() => {
        if (!host.current?.clientHeight) {
          return;
        }
        waiting.disconnect();
        resolve();
      });
      waiting.observe(host.current!);
    });
    const opened = laidOut.then(() => {
      fit();
      return attach === undefined
        ? open()
        : attach_terminal(attach, term.cols, term.rows, print).then(() => attach, open);
    });
    if (onCommands) {
      recordCommands(term, host.current!, opened, onCommands);
    }
    // Hidden, the cell measures 0.
    const showDisplay = () => host.current?.clientHeight && opened.then((id) => show_terminal_display(id, display()));
    opened.then(
      (id) => {
        onId?.(id, key);
        showDisplay();
      },
      (error) => term.write(String(error)),
    );
    // xterm answers ConPTY's startup cursor query before the id is back, so input waits on it.
    // What the user typed or clicked is announced right before its data; the rest xterm answered by itself, and mustn't
    // take the shell's size from the window in use. `_core` is xterm's own, not its API.
    let fromUser = false;
    const { coreService } = (
      term as unknown as { _core: { coreService: { onUserInput: (listener: () => void) => void } } }
    )._core;
    coreService.onUserInput(() => {
      fromUser = true;
    });
    term.onData((data) => {
      const write = fromUser ? write_terminal : write_terminal_reply;
      fromUser = false;
      opened.then((id) => write(id, data));
    });
    // Another window's size is only drawn at: sent back, it would make this window the one in use.
    term.onResize(({ cols, rows }) => !followingSize && opened.then((id) => resize_terminal(id, cols, rows)));
    // The window in use has its own size again.
    term.textarea?.addEventListener("focus", fit);
    term.textarea?.addEventListener("focus", showStatus);
    // A full-screen program redraws on every resize: the size goes once a drag (of the window, or a pane) ends.
    let settling: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(settling);
      settling = setTimeout(() => {
        fit();
        showDisplay();
      }, 200);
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
