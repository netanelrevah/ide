/* The editor: a header (breadcrumb) over CodeMirror 6 on one file of the project. Text starts 37px
   in (34px gutter + 3px inset), so 120 columns of the pane's code font fill the pane's 120ch + 40px with the
   column-120 guide 3px before its edge; longer lines wrap there, indented. A wider window shows the minimap in a card
   beside it. Colours from tokens.css. */
import { defaultKeymap, history, historyField, historyKeymap, indentWithTab, selectAll } from "@codemirror/commands";
import {
  getIndentUnit,
  HighlightStyle,
  indentUnit,
  LanguageDescription,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { LSPPlugin } from "@codemirror/lsp-client";
import { Chunk, getChunks, getOriginalDoc, unifiedMergeView, updateOriginalDoc } from "@codemirror/merge";
import {
  ChangeSet,
  Compartment,
  countColumn,
  EditorState,
  type Extension,
  Facet,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  Text,
  Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  GutterMarker,
  gutterLineClass,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { highlightTree, type Tag, tagHighlighter, tags } from "@lezer/highlight";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { changeBarLines, coalesce } from "../git/git";
import { git } from "../git/git-output";
import { read_file } from "../ipc/files";
import {
  call_git_diff_base,
  call_git_diff_head,
  call_git_ls_files,
  call_git_show_base,
  call_git_show_commit,
  call_git_show_head,
} from "../ipc/git";
import { onFileChanged, onGitChanged } from "../ipc/watcher";
import { Keymap } from "../keymap";
import { copyItem, type MenuItems, pathItems, readClipboard, showMenu } from "../menu";
import { type CodeLines, pasteToAgent, quoteCode, showsAgentShell } from "../terminal/agent-shell";

/** Where a match is: `line` and `column` from 1, `length` in characters. */
export type MatchPosition = { line: number; column: number; length: number };

const guide = "calc(3px + 120ch)";
const [minimapWidth, minimapColumns] = [100, 120];
export const editorTheme = EditorView.theme(
  {
    "&": { height: "100%", color: "var(--text)", backgroundColor: "var(--bg-editor)" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit" },
    ".cm-content": {
      padding: "6px 0 40px",
      maxWidth: "calc(120ch + 6px)",
      caretColor: "var(--set-state)",
      backgroundImage: `linear-gradient(to right, transparent ${guide}, var(--border-pane) ${guide}, var(--border-pane) calc(${guide} + 1px), transparent calc(${guide} + 1px))`,
    },
    ".cm-line": { padding: "0 0 0 3px" },
    ".cm-gutters": {
      width: "34px",
      backgroundColor: "var(--bg-editor)",
      color: "var(--neutral-marker)",
      border: "none",
    },
    ".cm-lineNumbers": { width: "100%" },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 0", fontSize: "11.5px" },
    ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--bg-current-line)" },
    ".cm-activeLineGutter": { color: "var(--text-strong)" },
    ".cm-cursor": { borderLeft: "2px solid var(--set-state)" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "var(--bg-selection)" },
    ".cm-gutterElement.cm-changed": { cursor: "pointer" },
    ".cm-gutterElement.cm-changed-local": { boxShadow: "inset -3px 0 var(--change-bar-local)" },
    ".cm-gutterElement.cm-changed-branch": { boxShadow: "inset -3px 0 var(--change-bar-branch)" },
    ".cm-search-match": { backgroundColor: "var(--bg-search-match)" },
    ".cm-search-match, .cm-search-match *": { color: "var(--text-strong)" },
    ".cm-agent-highlight": { backgroundColor: "color-mix(in srgb, var(--agent-highlight) 18%, transparent)" },
    ".cm-removed-line": { backgroundColor: "color-mix(in srgb, var(--problem-text) 14%, transparent)" },
    ".cm-added-local": { backgroundColor: "color-mix(in srgb, var(--change-bar-local) 14%, transparent)" },
    ".cm-added-branch": { backgroundColor: "color-mix(in srgb, var(--change-bar-branch) 14%, transparent)" },
  },
  { dark: true },
);

export type MatchRange = { from: number; to: number };
export function findMatches(doc: Text, pattern?: RegExp, limit = Number.POSITIVE_INFINITY) {
  const ranges: MatchRange[] = [];
  for (const match of pattern ? doc.toString().matchAll(pattern) : []) {
    if (match[0] === "") {
      continue;
    }
    ranges.push({ from: match.index, to: match.index + match[0].length });
    if (ranges.length === limit) {
      break;
    }
  }
  return ranges;
}

export const setSearchPattern = StateEffect.define<RegExp | undefined>();
const searchMatch = Decoration.mark({ class: "cm-search-match" });
const searchMatches = StateField.define<{ pattern?: RegExp; marks: DecorationSet }>({
  create: () => ({ marks: Decoration.none }),
  update(matches, transaction) {
    const change = transaction.effects.find((effect) => effect.is(setSearchPattern));
    if (!change && !transaction.docChanged) {
      return matches;
    }
    const pattern = change ? change.value : matches.pattern;
    const ranges = findMatches(transaction.newDoc, pattern);
    return { pattern, marks: Decoration.set(ranges.map(({ from, to }) => searchMatch.range(from, to))) };
  },
  provide: (field) => EditorView.decorations.from(field, ({ marks }) => marks),
});

/** Lines (from 1) an agent shows the user, with `tooltip` above them, for `seconds` unless the editor is focused. */
export type Highlight = { startLine: number; endLine?: number; tooltip?: string; seconds?: number };
// `from`, `to`: the first and last lines' starts; `leaving` once the user focused the editor or the time passed.
type ShownHighlight = { from: number; to: number; tooltip?: string; seconds: number; leaving: boolean };
const setHighlight = StateEffect.define<ShownHighlight | null>();
class TooltipWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly leaving: boolean,
  ) {
    super();
  }
  override eq(other: TooltipWidget) {
    return other.text === this.text && other.leaving === this.leaving;
  }
  toDOM() {
    const tooltip = document.createElement("div");
    tooltip.className = `agent-tooltip${this.leaving ? " cm-agent-leaving" : ""}`;
    tooltip.setAttribute("role", "note");
    tooltip.textContent = this.text;
    return tooltip;
  }
}
const highlight = StateField.define<ShownHighlight | null>({
  create: () => null,
  update(shown, transaction) {
    const set = transaction.effects.findLast((effect) => effect.is(setHighlight));
    if (set) {
      return set.value;
    }
    if (!shown || !transaction.docChanged) {
      return shown;
    }
    const { changes } = transaction;
    return { ...shown, from: changes.mapPos(shown.from, -1), to: changes.mapPos(shown.to, -1) };
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => {
      const shown = state.field(field);
      if (!shown) {
        return Decoration.none;
      }
      const line = Decoration.line({ class: `cm-agent-highlight${shown.leaving ? " cm-agent-leaving" : ""}` });
      const ranges = [];
      if (shown.tooltip) {
        const widget = new TooltipWidget(shown.tooltip, shown.leaving);
        ranges.push(Decoration.widget({ widget, block: true, side: -1 }).range(shown.from));
      }
      for (let at = shown.from; at <= shown.to; at = state.doc.lineAt(at).to + 1) {
        ranges.push(line.range(at));
      }
      return Decoration.set(ranges, true);
    }),
});
/** How long a highlight blinks before it goes: project.css's `blink`, twice. */
export const blinkMilliseconds = 800;
export const endHighlight = (view: EditorView) => {
  const shown = view.state.field(highlight);
  if (shown?.leaving === false) {
    view.dispatch({ effects: setHighlight.of({ ...shown, leaving: true }) });
  }
};
/* The highlight goes when the user clicks or types in the editor (not on focus: an opened file's editor takes it), or
   its time passes. */
const highlightTimer = ViewPlugin.fromClass(
  class {
    timer?: ReturnType<typeof setTimeout>;
    constructor(readonly view: EditorView) {}
    update({ state, startState }: ViewUpdate) {
      const shown = state.field(highlight);
      if (shown === startState.field(highlight)) {
        return;
      }
      clearTimeout(this.timer);
      if (shown) {
        this.timer = shown.leaving
          ? setTimeout(() => this.view.dispatch({ effects: setHighlight.of(null) }), blinkMilliseconds)
          : setTimeout(() => endHighlight(this.view), shown.seconds * 1000);
      }
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
  {
    eventHandlers: {
      mousedown() {
        endHighlight(this.view);
      },
      keydown() {
        endHighlight(this.view);
      },
    },
  },
);
export const highlightLines = (
  view: EditorView,
  { startLine, endLine = startLine, tooltip, seconds = 30 }: Highlight,
) => {
  const { doc } = view.state;
  const from = doc.line(Math.min(startLine, doc.lines)).from;
  const to = doc.line(Math.min(Math.max(endLine, startLine), doc.lines)).from;
  view.dispatch({
    effects: [
      setHighlight.of({ from, to, tooltip, seconds, leaving: false }),
      EditorView.scrollIntoView(from, { y: "center" }),
    ],
  });
};

/* Git change bars: a class on the line number (a gutter of their own would take columns). Git's lines, moved along
   by edits, plus every line edited since; git's answer after a save replaces them all, so an edit undone loses its
   bar then. Null for a file git doesn't track (until git says it does): it has no diff, so no bars, edits neither.
   Local: uncommitted (worktree against HEAD), edits included; branch: the branch's commits (HEAD against its base). */
type ChangeKind = "local" | "branch";
/* What the open diff is against: a change kind's revision, or a commit. */
type DiffedRevision = ChangeKind | { commit: string };
const changeBarMarker = (kind: ChangeKind) =>
  new (class extends GutterMarker {
    override elementClass = `cm-changed cm-changed-${kind}`;
  })();
const changeBarMarkers = { local: changeBarMarker("local"), branch: changeBarMarker("branch") };
const setChangeBars = StateEffect.define<RangeSet<GutterMarker> | null>();
const editedLineStartsOf = (changes: ChangeSet, doc: Text) => {
  const starts = new Set<number>();
  changes.iterChangedRanges((_fromA, _toA, from, to) => {
    for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
      starts.add(line.from);
      if (line.to >= to || line.number === doc.lines) {
        break;
      }
    }
  });
  return starts;
};
const changeBars = StateField.define<RangeSet<GutterMarker> | null>({
  create: () => null,
  update(bars, transaction) {
    const fromGit = transaction.effects.find((effect) => effect.is(setChangeBars));
    if (fromGit) {
      return fromGit.value;
    }
    if (!bars) {
      return null;
    }
    const editedLineStarts = editedLineStartsOf(transaction.changes, transaction.state.doc);
    return bars.map(transaction.changes).update({
      add: [...editedLineStarts].sort((one, other) => one - other).map((start) => changeBarMarkers.local.range(start)),
      filter: (start) => !editedLineStarts.has(start),
    });
  },
  provide: (field) => gutterLineClass.from(field, (bars) => bars ?? RangeSet.empty),
});

/* The editor against the original card's text (the split diff): the diff's chunks, kept up to date while editing, and
   the editor's added lines marked. */
type Comparison = { original: Text; kind: ChangeKind; chunks: readonly Chunk[]; added: DecorationSet };
const compareWith = StateEffect.define<{ original: Text; kind: ChangeKind } | null>();
const removedLine = Decoration.line({ class: "cm-removed-line" });
const addedLines = {
  local: Decoration.line({ class: "cm-added-line cm-added-local" }),
  branch: Decoration.line({ class: "cm-added-line cm-added-branch" }),
};
const comparison = StateField.define<Comparison | null>({
  create: () => null,
  update(compared, transaction) {
    const asked = transaction.effects.find((effect) => effect.is(compareWith));
    const doc = transaction.newDoc;
    if (asked) {
      return asked.value && buildComparison(asked.value, Chunk.build(asked.value.original, doc), doc);
    }
    if (!compared || !transaction.docChanged) {
      return compared;
    }
    return buildComparison(compared, Chunk.updateB(compared.chunks, compared.original, doc, transaction.changes), doc);
  },
  provide: (field) => EditorView.decorations.from(field, (compared) => compared?.added ?? Decoration.none),
});

function buildComparison(
  { original, kind }: { original: Text; kind: ChangeKind },
  chunks: readonly Chunk[],
  doc: Text,
): Comparison {
  return { original, kind, chunks, added: markChunkLines(chunks, doc, "b", addedLines[kind]) };
}

function markChunkLines(chunks: readonly Chunk[], doc: Text, side: "a" | "b", mark: Decoration) {
  const builder = new RangeSetBuilder<Decoration>();
  for (const chunk of chunks) {
    const [from, to] = side === "a" ? [chunk.fromA, chunk.toA] : [chunk.fromB, chunk.toB];
    for (let position = from; position < to && position <= doc.length; ) {
      const line = doc.lineAt(position);
      builder.add(line.from, line.from, mark);
      position = line.to + 1;
    }
  }
  return builder.finish();
}

/** `position` of the editor's doc (`fromEditor`) or the original's, on the other side: as far past the last chunk
    before it, or a changed chunk's start. */
function positionAcrossChunks(chunks: readonly Chunk[], position: number, fromEditor: boolean) {
  let across = position;
  for (const chunk of chunks) {
    const [from, to, otherFrom, otherTo] = fromEditor
      ? [chunk.fromB, chunk.toB, chunk.fromA, chunk.toA]
      : [chunk.fromA, chunk.toA, chunk.fromB, chunk.toB];
    if (position < from) {
      break;
    }
    across = position < to ? otherFrom : position - to + otherTo;
  }
  return across;
}

/* Syntax tags → tokens.css colours, for the text and the minimap. Sub-tags (controlKeyword, docString, …) fall back to
   their parent's. */
const syntaxColours: { tag: Tag | Tag[]; colour: string; fontWeight?: string }[] = [
  { tag: [tags.keyword, tags.modifier, tags.self, tags.bool, tags.null, tags.escape], colour: "--syntax-keyword" },
  { tag: [tags.string, tags.regexp], colour: "--syntax-string" },
  { tag: tags.number, colour: "--syntax-number" },
  { tag: tags.comment, colour: "--syntax-comment" },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName],
    colour: "--syntax-function",
  },
  { tag: tags.propertyName, colour: "--syntax-property" },
  { tag: [tags.meta, tags.annotation], colour: "--syntax-meta" },
  { tag: [tags.heading, tags.strong], colour: "--text-strong", fontWeight: "500" },
  { tag: tags.link, colour: "--computed" },
  { tag: tags.invalid, colour: "--problem-text" },
];
export const highlightStyle = HighlightStyle.define([
  ...syntaxColours.map(({ colour, ...rest }) => ({ ...rest, color: `var(${colour})` })),
  { tag: tags.emphasis, fontStyle: "italic" },
]);
const minimapHighlighter = tagHighlighter(syntaxColours.map(({ tag, colour }) => ({ tag, class: colour })));

const minimapShown = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });
const minimapMode = new Compartment();

/* A scroll thumb over the right edge: a native scrollbar would take its width from the 120 columns.
   Drag the thumb, or press on the track to jump there and drag on. The change bars show on the track too, a run of
   changed lines as one mark, drawn over the thumb; pressing a mark centres its first line.
   With `minimapShown` the track is the minimap, in its own card beside the editor's (app.tsx's `.minimap`): the text
   drawn on a canvas, each row 2 px high (squeezed to fit the editor's height), 120 columns in its 100 px, in its syntax
   colours; the thumb a box over the rows in view; the search matches marked too. Its styles are project.css's: the
   editor's theme reaches only into the editor. It's drawn again when the doc, the viewport, the geometry or the syntax
   tree changes, once a frame (requestMeasure's key). CodeMirror parses lazily: a big file's unparsed part draws in the
   text colour. */
const scrollThumb = ViewPlugin.fromClass(
  class {
    view: EditorView;
    track = document.createElement("div");
    canvas = this.track.appendChild(document.createElement("canvas"));
    thumb = this.track.appendChild(document.createElement("div"));
    marks = this.track.appendChild(document.createElement("div"));
    // The track's height the document maps onto: the editor's, or the minimap's rows.
    extent = 0;
    stale = true;
    place = () =>
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          const minimap = view.state.facet(minimapShown);
          const changed: [top: number, bottom: number, from: number, kind: string][] = [];
          for (const bars = (view.state.field(changeBars) ?? RangeSet.empty).iter(); bars.value; bars.next()) {
            const { top, bottom } = view.lineBlockAt(bars.from);
            const kind = bars.value === changeBarMarkers.local ? "local" : "branch";
            if (changed.at(-1)?.[1] === top && changed.at(-1)![3] === kind) {
              changed.at(-1)![1] = bottom;
            } else {
              changed.push([top, bottom, bars.from, kind]);
            }
          }
          const found: [top: number, bottom: number][] = [];
          const marked = minimap && view.scrollDOM.clientHeight > 0;
          let lineEnd = -1;
          for (const matches = view.state.field(searchMatches).marks.iter(); marked && matches.value; matches.next()) {
            if (matches.from <= lineEnd) {
              continue;
            }
            const { top, bottom, to } = view.lineBlockAt(matches.from);
            lineEnd = to;
            if (found.at(-1)?.[1] === top) {
              found.at(-1)![1] = bottom;
            } else {
              found.push([top, bottom]);
            }
          }
          const { scrollTop: top, scrollHeight: height, clientHeight: visible } = view.scrollDOM;
          const extent = minimap ? Math.min(visible, (height / view.defaultLineHeight) * 2) : visible;
          return { minimap, top, height, visible, extent, changed, found };
        },
        write: ({ minimap, top, height, visible, extent, changed, found }) => {
          const size = minimap ? (visible / height) * extent : Math.max(24, (visible * visible) / height);
          const at = (y: number) => (y / height) * extent;
          const card = this.minimapCard();
          const home = minimap && card ? card : this.view.dom;
          if (this.track.parentElement !== home) {
            home.append(this.track);
          }
          this.extent = extent;
          this.track.hidden = !minimap && height <= visible;
          this.track.classList.toggle("cm-minimap", minimap);
          this.canvas.hidden = !minimap;
          this.thumb.style.cssText = `top: ${(top / (height - visible || 1)) * (extent - size)}px; height: ${size}px`;
          this.marks.replaceChildren(
            ...found.map(([first, last]) =>
              Object.assign(document.createElement("div"), {
                className: "cm-scroll-match",
                style: `top: ${at(first)}px; height: ${at(last) - at(first)}px`,
              }),
            ),
            ...changed.map(([first, last, from, kind]) =>
              Object.assign(document.createElement("div"), {
                className: `cm-scroll-mark cm-changed-${kind}`,
                style: `top: ${at(first)}px; height: ${at(last) - at(first)}px`,
                onpointerdown: (event: PointerEvent) => {
                  event.stopPropagation();
                  event.preventDefault();
                  this.view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "center" }) });
                },
              }),
            ),
          );
          if (!minimap || !this.stale) {
            return;
          }
          this.stale = false;
          this.draw(height, extent);
        },
      });
    draw(height: number, extent: number) {
      const { view, canvas } = this;
      const { doc } = view.state;
      const style = getComputedStyle(view.dom);
      [canvas.width, canvas.height] = [minimapWidth * devicePixelRatio, extent * devicePixelRatio];
      canvas.style.height = `${extent}px`;
      const context = canvas.getContext("2d")!;
      context.scale(devicePixelRatio, devicePixelRatio);
      const [row, column] = [(view.defaultLineHeight / height) * extent, minimapWidth / minimapColumns];
      // Each word of [from, to) a bar in `colour`, a wrapped line's columns past 120 on its next rows.
      const paint = (from: number, to: number, colour: string) => {
        context.fillStyle = colour;
        for (let position = from; position < to; ) {
          const line = doc.lineAt(position);
          const top = (view.lineBlockAt(line.from).top / height) * extent;
          const start = position - line.from;
          for (const word of line.text.slice(start, Math.min(to, line.to) - line.from).matchAll(/\S+/g)) {
            const at = start + word.index;
            const y = top + Math.floor(at / minimapColumns) * row;
            context.fillRect((at % minimapColumns) * column, y, word[0].length * column, row * 0.75);
          }
          position = line.to + 1;
        }
      };
      paint(0, doc.length, style.color);
      highlightTree(syntaxTree(view.state), minimapHighlighter, (from, to, classes) =>
        paint(from, to, style.getPropertyValue(classes.split(" ")[0]!)),
      );
    }
    // Pointer movement × (scrollable height / thumb travel) = scroll movement.
    drag = (press: PointerEvent) => {
      const { scrollDOM } = this.view;
      const ratio = (scrollDOM.scrollHeight - scrollDOM.clientHeight) / (this.extent - this.thumb.offsetHeight);
      if (press.target === this.track) {
        scrollDOM.scrollTop = (press.offsetY - this.thumb.offsetHeight / 2) * ratio;
      }
      const top = scrollDOM.scrollTop;
      press.preventDefault();
      this.track.setPointerCapture(press.pointerId);
      this.track.onpointermove = (move) => {
        scrollDOM.scrollTop = top + (move.clientY - press.clientY) * ratio;
      };
      this.track.onlostpointercapture = () => {
        this.track.onpointermove = null;
      };
    };
    constructor(view: EditorView) {
      this.view = view;
      this.track.className = "cm-scroll-track";
      this.thumb.className = "cm-scroll-thumb";
      this.track.addEventListener("pointerdown", this.drag);
      view.scrollDOM.addEventListener("scroll", this.place);
      this.place();
    }
    update(update: ViewUpdate) {
      const { state, startState } = update;
      this.stale ||=
        update.docChanged ||
        update.viewportChanged ||
        update.geometryChanged ||
        syntaxTree(state) !== syntaxTree(startState) ||
        state.facet(minimapShown) !== startState.facet(minimapShown);
      this.place();
    }
    minimapCard() {
      return this.view.dom.closest(".editing")?.parentElement?.querySelector<HTMLElement>(".minimap");
    }
    destroy() {
      this.view.scrollDOM.removeEventListener("scroll", this.place);
      this.track.remove();
    }
  },
);

/* A wrapped line goes on under its own indentation and one step further, as a formatter would break it: the line
   padded that far, its first row pulled back. */
const wrapIndent = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.indent(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.indent(update.view);
      }
    }
    indent({ state, viewport }: EditorView) {
      const lines = new RangeSetBuilder<Decoration>();
      for (let at = viewport.from; at <= viewport.to; ) {
        const line = state.doc.lineAt(at);
        const columns = countColumn(/^\s*/.exec(line.text)![0], state.tabSize) + getIndentUnit(state);
        const style = `padding-left: calc(3px + ${columns}ch); text-indent: -${columns}ch`;
        lines.add(line.from, line.from, Decoration.line({ attributes: { style } }));
        at = line.to + 1;
      }
      return lines.finish();
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// The middle button is kept for "Declaration or Usages": it neither moves the caret nor starts WebView2's autoscroll.
const middleClick = EditorView.domEventHandlers({
  mousedown: (event) => {
    if (event.button !== 1) {
      return false;
    }
    event.preventDefault();
    return true;
  },
});

export const selectedLines = ({ state }: EditorView, path: string): CodeLines => {
  const { from, to } = state.selection.main;
  const [first, last] = [state.doc.lineAt(from), state.doc.lineAt(Math.max(from, to - 1))];
  return { path, first: first.number, last: last.number, code: state.sliceDoc(first.from, last.to) };
};

export const sendItem = (view: EditorView, lines: CodeLines) =>
  !view.state.selection.main.empty &&
  showsAgentShell(view.dom) && {
    label: "Send to the agent",
    action: () => pasteToAgent(view.dom, quoteCode(lines)),
  };

export const menuItems = Facet.define<(view: EditorView) => MenuItems>();

export const contextMenu = EditorView.domEventHandlers({
  contextmenu: (event, view) => {
    view.focus();
    const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
    // The keyboard's menu key has no pointer: the caret stays.
    const pointed = (event as PointerEvent).pointerType !== "";
    if (pointed && at !== null && !view.state.selection.ranges.some((range) => range.from <= at && at <= range.to)) {
      view.dispatch({ selection: { anchor: at } });
    }
    const selected = view.state.selection.ranges.some((range) => !range.empty);
    const editable = !view.state.readOnly;
    const paste = async () => {
      const text = await readClipboard();
      if (text) {
        view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
      }
    };
    const languageActions = LSPPlugin.get(view)
      ? Keymap.bindingsOfFocusedPane().filter(({ name }) =>
          ["Go to definition", "Find usages", "Format the file"].includes(name),
        )
      : [];
    showMenu(event, "Editor actions", [
      ...languageActions.map(({ name, keys, action }) => ({ label: name, keys: keys.replace("Key", ""), action })),
      "-",
      selected && editable && { label: "Cut", keys: "Ctrl+X", action: () => document.execCommand("cut") },
      selected && { label: "Copy", keys: "Ctrl+C", action: () => document.execCommand("copy") },
      editable && { label: "Paste", keys: "Ctrl+V", action: paste },
      { label: "Select all", keys: "Ctrl+A", action: () => selectAll(view) },
      "-",
      ...view.state.facet(menuItems).flatMap((listItems) => listItems(view)),
    ]);
    return true;
  },
});

const extensions = [
  middleClick,
  contextMenu,
  highlightActiveLine(),
  highlightActiveLineGutter(),
  drawSelection(),
  EditorState.allowMultipleSelections.of(true),
  history(),
  keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
  indentUnit.compute([], (state) => guessIndentation(state.doc)),
  EditorView.lineWrapping,
  wrapIndent,
  editorTheme,
  syntaxHighlighting(highlightStyle),
  scrollThumb,
  changeBars,
  searchMatches,
  highlight,
  highlightTimer,
];

/* The language from the file name (@codemirror/language-data), loaded lazily; `loadedLanguage` is it once loaded, so a
   view opened after `loadLanguage` resolved starts coloured. */
const describeLanguage = (path: string) => LanguageDescription.matchFilename(languages, path.split(/[\\/]/).at(-1)!);
export const loadLanguage = (path: string) => describeLanguage(path)?.load();
const loadedLanguage = (path: string) => describeLanguage(path)?.support ?? [];

/* A read-only look at project `cwd`'s file `path` (absolute); with `at`, its match selected and centred. A click on it
   is `onOpen`'s. One view for all the files it shows: each swaps in whole, text, language and header together, so
   moving between results doesn't blink. */
export function Preview({
  cwd,
  path,
  at,
  pattern,
  onOpen,
}: {
  cwd: string;
  path: string;
  at?: MatchPosition;
  pattern?: RegExp;
  onOpen: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(undefined);
  const [shown, setShown] = useState({ path, error: "" });
  useEffect(() => () => view.current?.destroy(), []);
  useEffect(() => {
    let stale = false;
    Promise.all([read_file(cwd, path), loadLanguage(path)]).then(
      ([text, support]) => {
        if (stale) {
          return;
        }
        const state = EditorState.create({
          doc: text,
          extensions: [
            EditorState.readOnly.of(true),
            lineNumbers(),
            drawSelection(),
            EditorView.lineWrapping,
            editorTheme,
            syntaxHighlighting(highlightStyle),
            searchMatches,
            support ?? [],
          ],
        });
        const line = at && state.doc.line(Math.min(at.line, state.doc.lines));
        const from = line ? line.from + Math.min(at.column - 1, line.length) : 0;
        const selected = at
          ? state.update({ selection: { anchor: from, head: Math.min(from + at.length, line!.to) } }).state
          : state;
        view.current ??= new EditorView({ parent: host.current! });
        view.current.setState(selected);
        view.current.dispatch({ effects: EditorView.scrollIntoView(from, { y: at ? "center" : "start" }) });
        setShown({ path, error: "" });
      },
      (error) => stale || setShown({ path, error: String(error) }),
    );
    return () => {
      stale = true;
    };
  }, [cwd, path, at]);
  useLayoutEffect(() => view.current?.dispatch({ effects: setSearchPattern.of(pattern) }), [shown, pattern]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Enter in the search bar opens it
    <section
      class="preview"
      aria-label="Preview"
      onClick={onOpen}
      onContextMenu={(event) =>
        showMenu(event, "Preview actions", [{ label: "Open", keys: "Enter", action: onOpen }, "-", ...pathItems(path)])
      }
    >
      <Header cwd={cwd} path={shown.path} />
      {shown.error && <p class="section-note">{shown.error}</p>}
      <div class="editor" ref={host} />
    </section>
  );
}

const filePositionPrefix = "file-position:";
const filePositionsKept = 2000;

function forgetOldestFilePositions() {
  const keys = Object.keys(localStorage).filter((key) => key.startsWith(filePositionPrefix));
  if (keys.length <= filePositionsKept) {
    return;
  }
  const savedAt = (key: string): number => JSON.parse(localStorage.getItem(key)!).time ?? 0;
  const oldestFirst = keys.toSorted((one, other) => savedAt(one) - savedAt(other));
  for (const key of oldestFirst.slice(0, keys.length - filePositionsKept)) {
    localStorage.removeItem(key);
  }
}

export type EditorSnapshot = { path: string; state: object; saved: string; scrollTop: number };
const snapshotFields = { history: historyField };
export const liveEditors = new Map<string, () => EditorSnapshot>();
/** Saves on their way to disk: a closing tab waits for them, since Rust takes no file of a closed project. */
export const savesInFlight = new Set<Promise<void>>();
/** Edits whose save was refused when their editor went, by path, in memory: the next editor on the file takes them. */
const keptEdits = new Map<string, EditorSnapshot>();
const editorSavers = new Set<() => void>();
export const saveAllEditors = () => {
  for (const saveEditor of editorSavers) {
    saveEditor();
  }
  return Promise.allSettled(savesInFlight);
};

/* Alt+F4 and the window's close button: the editor's blur may not come before the webview goes. Tauri destroys the
   window once this is done. */
export function useSaveOnWindowClose() {
  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async () => void (await saveAllEditors()));
    return () => void unlisten.then((stopListening) => stopListening());
  }, []);
}

/** Where the caret is: `line` and `column` from 1, `text` its line trimmed, `time` when it got there. */
export type Caret = { path: string; offset: number; line: number; column: number; text: string; time: number };

export const positionOf = ({ doc }: EditorState, offset: number) => {
  const line = doc.lineAt(offset);
  return { line: line.number, column: offset - line.from + 1 };
};

const offsetOf = (doc: Text, { line, column }: { line: number; column: number }) => {
  const found = doc.line(Math.min(line, doc.lines));
  return found.from + Math.min(column - 1, found.length);
};

type EditorProps = {
  cwd: string;
  doc: string;
  path: string;
  restore?: EditorSnapshot;
  minimap?: boolean;
  /** `expected`: the text the file should still hold, null to save over whatever it holds. */
  onSave?: (text: string, expected: string | null) => Promise<void>;
  goTo?: { line: number; column: number };
  /** `base`: a commit's hash, null for the last commit. */
  diffAgainst?: { base: string | null };
  onCaret?: (caret: Caret) => void;
  onEdit?: (path: string, update: ViewUpdate) => void;
  onGone?: () => void;
  onDiskTextLoaded?: () => void;
  onView?: (view?: EditorView) => void;
  extensions?: Extension;
};

// The one span of `now` to replace to get `next`, so a caret and scroll outside it stay.
const changedSpan = (now: Text, next: Text) => {
  const [before, after] = [now.toString(), next.toString()];
  let start = 0;
  while (start < before.length && before[start] === after[start]) {
    start++;
  }
  let end = 0;
  while (end < Math.min(before.length, after.length) - start && before.at(-1 - end) === after.at(-1 - end)) {
    end++;
  }
  return { from: start, to: before.length - end, insert: next.slice(start, next.length - end) };
};

/* CodeMirror on `doc` (project `cwd`'s file `path`), or on `restore` when given; a new doc is a new editor. Change
   bars come from git when the file opens, after each save and when git's view changes (`onGitChanged`, the file's
   own changes among them); only while the editor holds what's on disk, as git's line numbers are the file's. Saves
   like IntelliJ: when the editor loses focus (the window's too), when it goes (another file, the project closing), and
   on Ctrl+S; only text that differs from the last saved, and a failed save is tried again next time. Never over a
   change made on disk since (see `save`). The file's line ending is kept on save. The language comes from the file name
   (@codemirror/language-data), loaded lazily: plain text until it arrives. Each file's caret and scroll are kept in
   localStorage, so it opens where it was left, even after it closed. The caret goes to `onCaret` when the editor opens
   and on each move; `goTo` (a new object each time) moves it there, centred, instead of where the file was left.
   `diffAgainst` (a new object each time) shows the unified diff at its first change; taken away, the diff closes. */
export function Editor({
  cwd,
  doc,
  path,
  restore,
  minimap = false,
  onSave,
  goTo,
  diffAgainst,
  onCaret,
  onEdit,
  onGone,
  onDiskTextLoaded,
  onView,
  extensions: ownExtensions = [],
}: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(undefined);
  const changeDiff = useRef<(against: EditorProps["diffAgainst"]) => void>(undefined);
  // The `goTo` the editor opened at, which the `goTo` effect needn't move to again.
  const openedAt = useRef(goTo);
  // Before paint, so a new file shows in place of the old one with no empty frame between.
  useLayoutEffect(() => {
    openedAt.current = goTo;
    const reportCaret = () => {
      const { head } = view.state.selection.main;
      onCaret?.({
        path,
        offset: head,
        ...positionOf(view.state, head),
        text: view.state.doc.lineAt(head).text.trim(),
        time: Date.now(),
      });
    };
    forgetOldestFilePositions();
    const remembered = `${filePositionPrefix}${path}`;
    // `top`: the first visible line's start; a pixel scrollTop shifts as CodeMirror measures the lines it estimated.
    const position: { anchor: number; head: number; top: number } | null = restore
      ? null
      : JSON.parse(localStorage.getItem(remembered) ?? "null");
    const rememberPosition = () => {
      const { anchor, head } = view.state.selection.main;
      localStorage.setItem(
        remembered,
        JSON.stringify({ anchor, head, top: view.lineBlockAtHeight(view.scrollDOM.scrollTop).from, time: Date.now() }),
      );
    };
    let saved: Text;
    let destroyed = false;
    const language = new Compartment();
    // The edits made since git was last asked for the change bars: its answer is about the doc it was asked for. An
    // answer to an earlier question is dropped.
    let sinceAsked: { changes: ChangeSet } | undefined;
    const showChangeBars = () => {
      const asked = view.state.doc;
      if (asked.eq(saved)) {
        const since = { changes: ChangeSet.empty(asked.length) };
        sinceAsked = since;
        git(cwd, call_git_ls_files(path))
          .then(() => Promise.all([git(cwd, call_git_diff_base(path)), git(cwd, call_git_diff_head(path))] as const))
          .then(([branchDiff, localDiff]) => changeBarLines(branchDiff, localDiff))
          .then(
            (bars) => {
              if (destroyed || sinceAsked !== since) {
                return;
              }
              const currentDoc = view.state.doc;
              const edited = editedLineStartsOf(since.changes, currentDoc);
              const gitRanges = Object.entries(bars).flatMap(([kind, lines]) =>
                lines.map((line) => ({
                  kind: kind as ChangeKind,
                  start: currentDoc.lineAt(since.changes.mapPos(asked.line(Math.min(line, asked.lines)).from)).from,
                })),
              );
              view.dispatch({
                effects: setChangeBars.of(
                  RangeSet.of(
                    [
                      ...gitRanges.filter(({ start }) => !edited.has(start)),
                      ...[...edited].map((start) => ({ kind: "local" as const, start })),
                    ].map(({ kind, start }) => changeBarMarkers[kind].range(start)),
                    true,
                  ),
                ),
              });
            },
            () => destroyed || sinceAsked !== since || view.dispatch({ effects: setChangeBars.of(null) }),
          );
      }
    };
    /* Pressing a changed line's number toggles the diff of its bar's kind, against the branch's base for a branch
       bar, against HEAD for a local one (@codemirror/merge's unified view): deleted lines over the new ones, added,
       deleted and changed characters marked, kept up to date while editing. A file new since then (only a tracked one
       has bars) diffs against nothing: all added. */
    const diff = new Compartment();
    let diffShown = false;
    // Counts the diff's openings and closings and git's questions about it: an answer to an earlier one is dropped.
    let originalAsked = 0;
    let shownRevision: DiffedRevision = "local";
    const hideDiff = () => {
      originalAsked++;
      if (!diffShown) {
        return false;
      }
      diffShown = false;
      view.dispatch({ effects: diff.reconfigure([]) });
      return true;
    };
    const relative = path.slice(cwd.length + 1).replaceAll("\\", "/");
    const showRevision = (revision: DiffedRevision) => {
      if (typeof revision === "object") {
        return call_git_show_commit(revision.commit, relative);
      }
      return revision === "branch" ? call_git_show_base(relative) : call_git_show_head(relative);
    };
    const readOriginal = (revision: DiffedRevision) =>
      git(cwd, showRevision(revision)).then((lines) => {
        const original = view.state.doc.line(view.state.doc.lines).length ? lines : [...lines, ""];
        return Text.of(original.length ? original : [""]);
      });
    const readOriginalOrEmpty = (revision: DiffedRevision) => readOriginal(revision).catch(() => Text.empty);
    const showDiff = async (revision: DiffedRevision) => {
      hideDiff();
      const asked = originalAsked;
      const text = await readOriginalOrEmpty(revision);
      if (destroyed || original || asked !== originalAsked) {
        return false;
      }
      diffShown = true;
      shownRevision = revision;
      view.dispatch({
        effects: diff.reconfigure(
          unifiedMergeView({ original: text, gutter: false, mergeControls: false, allowInlineDiffs: true }),
        ),
      });
      return true;
    };
    const toggleDiff = (kind: ChangeKind) => hideDiff() || showDiff(kind);
    changeDiff.current = async (against) => {
      closeOriginal();
      if (!against) {
        hideDiff();
        return;
      }
      if (await showDiff(against.base ? { commit: against.base } : "local")) {
        const first = getChunks(view.state)?.chunks[0];
        if (first) {
          // Lines deleted at the end of the file start past it.
          const start = Math.min(first.fromB, view.state.doc.length);
          view.dispatch({ effects: EditorView.scrollIntoView(start, { y: "center" }) });
        }
        view.focus();
      }
    };
    // The open diff, the original card or unified, takes the revision's text as git has it now; git failing leaves it.
    const refreshOriginal = () => {
      if (!original && !diffShown) {
        return;
      }
      const asked = ++originalAsked;
      readOriginal(view.state.field(comparison)?.kind ?? shownRevision).then(
        (next) => {
          if (destroyed || asked !== originalAsked) {
            return;
          }
          const now = original ? original.view.state.doc : getOriginalDoc(view.state);
          if (now.eq(next)) {
            return;
          }
          const changes = ChangeSet.of(changedSpan(now, next), now.length);
          if (!original) {
            view.dispatch({ effects: updateOriginalDoc.of({ doc: next, changes }) });
            return;
          }
          original.view.dispatch({ changes });
          view.dispatch({ effects: compareWith.of({ original: next, kind: view.state.field(comparison)!.kind }) });
        },
        () => {},
      );
    };
    const savedText = () => saved.sliceString(0, undefined, view.state.lineBreak);
    /* A save sends what the editor last read or saved, so one over a change made on disk since is refused; then
       Ctrl+S saves over it, and undoing back to the last saved text loads the disk's. Saves go one after another:
       one sent while the last is on its way would send the text from before it, and be refused. */
    let refused = false;
    let lastSave = Promise.resolve();
    const save = ({ state }: EditorView, overwrite = false) => {
      if (!onSave) {
        return true;
      }
      const saving = lastSave
        .then(() =>
          state.doc.eq(saved)
            ? undefined
            : onSave(state.sliceDoc(), overwrite ? null : savedText()).then(
                () => {
                  saved = state.doc;
                  refused = false;
                  if (destroyed) {
                    keptEdits.delete(path);
                  }
                  showChangeBars();
                },
                () => {
                  refused = true;
                  if (destroyed) {
                    keptEdits.set(path, {
                      path,
                      state: state.toJSON(snapshotFields),
                      saved: savedText(),
                      scrollTop: 0,
                    });
                  }
                },
              ),
        )
        .finally(() => savesInFlight.delete(saving));
      savesInFlight.add(saving);
      lastSave = saving;
      return true;
    };
    /* Without unsaved edits, the editor takes what's on disk: only the changed span is replaced, so the caret stays,
       and outside the undo history. Its own save comes back the same text, so does nothing. One at a time: of two
       overlapping, the first to land would change the doc under the second, dropping the newer text. */
    const reload = coalesce(async () => {
      const asked = view.state.doc;
      if (destroyed || !asked.eq(saved)) {
        return;
      }
      await read_file(cwd, path).then(
        (text) => {
          if (destroyed || view.state.doc !== asked) {
            return;
          }
          refused = false;
          onDiskTextLoaded?.();
          if (text === savedText()) {
            return;
          }
          view.dispatch({
            changes: changedSpan(asked, view.state.toText(text)),
            annotations: Transaction.addToHistory.of(false),
          });
          saved = view.state.doc;
          showChangeBars();
        },
        () => destroyed || view.state.doc !== asked || onGone?.(),
      );
    });
    const saveKeys = keymap.of([{ key: "Mod-s", run: () => save(view, refused), preventDefault: true }]);
    /* A double click on a changed line's number opens the file at its bar's revision in the original card (app.tsx),
       read-only, left of the editor over the terminal's card. The editor stays the new side. The two scroll together,
       the line at the top matched through the diff's chunks, and their removed and added lines are marked. Only while
       the card's 120 columns fit left of the editor: elsewhere, and once a resize takes the room, the unified diff.
       Esc, its ×, or a double click on a number closes it. */
    let original: { view: EditorView; marks: Compartment } | undefined;
    const card = host.current!.closest<HTMLElement>(".editing");
    const originalCard = card?.parentElement?.querySelector<HTMLElement>(".original");
    const originalHasRoom = () => {
      const panes = getComputedStyle(card!.parentElement!);
      const room = card!.offsetLeft - Number.parseFloat(panes.paddingLeft) - Number.parseFloat(panes.columnGap);
      return room >= 120 * view.defaultCharacterWidth + 40;
    };
    // A scroll the other side caused, not to be followed back.
    let echo: { view: EditorView; top: number } | undefined;
    const follow = (leader: EditorView, follower: EditorView) => {
      if (echo?.view === leader && Math.abs(leader.scrollDOM.scrollTop - echo.top) < 1) {
        echo = undefined;
        return;
      }
      const chunks = view.state.field(comparison)?.chunks ?? [];
      const top = leader.scrollDOM.scrollTop - leader.documentPadding.top;
      const block = leader.lineBlockAtHeight(top);
      const across = Math.min(positionAcrossChunks(chunks, block.from, leader === view), follower.state.doc.length);
      follower.scrollDOM.scrollTop =
        follower.lineBlockAt(across).top + (top - block.top) + follower.documentPadding.top;
      echo = { view: follower, top: follower.scrollDOM.scrollTop };
    };
    const followEditor = () => original && follow(view, original.view);
    const followOriginal = () => original && follow(original.view, view);
    const keepRoom = () => {
      const kind = view.state.field(comparison)?.kind;
      if (!kind || originalHasRoom()) {
        return;
      }
      closeOriginal();
      toggleDiff(kind);
    };
    const closeOriginal = () => {
      if (!original) {
        return false;
      }
      original.view.destroy();
      original = undefined;
      originalAsked++;
      originalCard!.hidden = true;
      view.scrollDOM.removeEventListener("scroll", followEditor);
      removeEventListener("resize", keepRoom);
      view.dispatch({ effects: compareWith.of(null) });
      return true;
    };
    const openOriginal = (kind: ChangeKind) => {
      if (original || !originalCard || !originalHasRoom()) {
        return;
      }
      Promise.all([readOriginalOrEmpty(kind), loadLanguage(path)]).then(([text, support]) => {
        if (destroyed || original || !originalHasRoom()) {
          return;
        }
        hideDiff();
        const marks = new Compartment();
        original = {
          marks,
          view: new EditorView({
            parent: originalCard.querySelector<HTMLElement>(".editor")!,
            state: EditorState.create({
              doc: text,
              extensions: [
                EditorState.readOnly.of(true),
                EditorView.lineWrapping,
                wrapIndent,
                editorTheme,
                syntaxHighlighting(highlightStyle),
                support ?? [],
                lineNumbers({ domEventHandlers: { dblclick: closeOriginal } }),
                keymap.of([{ key: "Escape", run: closeOriginal }]),
                marks.of([]),
              ],
            }),
          }),
        };
        originalCard.querySelector(".original-revision")!.textContent = kind === "branch" ? "base" : "HEAD";
        originalCard.querySelector("button")!.onclick = closeOriginal;
        originalCard.hidden = false;
        view.dispatch({ effects: compareWith.of({ original: text, kind }) });
        view.scrollDOM.addEventListener("scroll", followEditor);
        original.view.scrollDOM.addEventListener("scroll", followOriginal);
        addEventListener("resize", keepRoom);
        requestAnimationFrame(followEditor);
      });
    };
    let pressedBar: ChangeKind | undefined;
    const barKind = (event: Event): ChangeKind | undefined => {
      const bar =
        event instanceof MouseEvent && event.button === 0 && event.target instanceof Element
          ? event.target.closest(".cm-changed")
          : null;
      if (!bar) {
        return undefined;
      }
      return bar.classList.contains("cm-changed-branch") ? "branch" : "local";
    };
    const kept = restore ? undefined : keptEdits.get(path);
    keptEdits.delete(path);
    const restored = restore ?? kept;
    const config = {
      extensions: [
        extensions,
        menuItems.of((shown) => [sendItem(shown, selectedLines(shown, path))]),
        ownExtensions,
        minimapMode.of(minimapShown.of(minimap)),
        language.of(loadedLanguage(path)),
        diff.of([]),
        comparison,
        saveKeys,
        keymap.of([{ key: "Escape", run: () => closeOriginal() || hideDiff() }]),
        lineNumbers({
          domEventHandlers: {
            // The second press opens the original: the first press's unified diff moves the lines under the pointer,
            // so the gutter gets no dblclick and the second press lands on another line.
            mousedown: (_view, _line, event) => {
              const presses = event instanceof MouseEvent ? event.detail : 1;
              if (presses === 2 && original) {
                return closeOriginal();
              }
              if (presses === 2 && pressedBar) {
                openOriginal(pressedBar);
                return true;
              }
              pressedBar = barKind(event);
              if (pressedBar && presses === 1) {
                toggleDiff(pressedBar);
              }
              return !!pressedBar;
            },
          },
        }),
        EditorState.lineSeparator.of((restored?.saved ?? doc).includes("\r\n") ? "\r\n" : "\n"),
        EditorView.updateListener.of((update) => {
          if (sinceAsked && update.docChanged) {
            sinceAsked.changes = sinceAsked.changes.compose(update.changes);
          }
          const compared = update.state.field(comparison);
          if (original && compared && compared !== update.startState.field(comparison)) {
            const removed = markChunkLines(compared.chunks, original.view.state.doc, "a", removedLine);
            original.view.dispatch({ effects: original.marks.reconfigure(EditorView.decorations.of(removed)) });
          }
          if (refused && update.docChanged && update.state.doc.eq(saved)) {
            reload();
          }
          if (update.docChanged) {
            onEdit?.(path, update);
          }
          if (!update.selectionSet) {
            return;
          }
          rememberPosition();
          reportCaret();
        }),
      ],
    };
    const created = restored
      ? EditorState.fromJSON(restored.state, config, snapshotFields)
      : EditorState.create({ doc, ...config });
    // The file may have shrunk since.
    const clampOffset = (offset: number) => Math.min(offset, created.doc.length);
    const goToOffset = goTo && offsetOf(created.doc, goTo);
    let selection: { anchor: number; head?: number } | undefined;
    let scrollTo: ReturnType<typeof EditorView.scrollIntoView> | undefined;
    if (goToOffset !== undefined) {
      selection = { anchor: goToOffset };
      scrollTo = EditorView.scrollIntoView(goToOffset, { y: "center" });
    } else if (position) {
      selection = { anchor: clampOffset(position.anchor), head: clampOffset(position.head) };
      scrollTo = EditorView.scrollIntoView(clampOffset(position.top), { y: "start" });
    }
    const view = new EditorView({
      parent: host.current!,
      state: selection ? created.update({ selection }).state : created,
      scrollTo,
    });
    editor.current = view;
    onView?.(view);
    reportCaret();
    if (goTo) {
      view.focus();
    }
    saved = restored ? view.state.toText(restored.saved) : view.state.doc;
    if (restore) {
      view.scrollDOM.scrollTop = restore.scrollTop;
    }
    if (kept) {
      save(view);
    }
    view.scrollDOM.addEventListener("scrollend", rememberPosition);
    view.contentDOM.addEventListener("blur", () => save(view));
    const saveEditor = () => void save(view);
    editorSavers.add(saveEditor);
    showChangeBars();
    const stops = [
      onGitChanged(cwd, () => {
        showChangeBars();
        refreshOriginal();
      }),
      onFileChanged(cwd, relative, reload),
    ];
    liveEditors.set(path, () => ({
      path,
      state: view.state.toJSON(snapshotFields),
      saved: savedText(),
      scrollTop: view.scrollDOM.scrollTop,
    }));
    if (!describeLanguage(path)?.support) {
      loadLanguage(path)?.then((support) => destroyed || view.dispatch({ effects: language.reconfigure(support) }));
    }
    return () => {
      destroyed = true;
      for (const stop of stops) {
        stop();
      }
      closeOriginal();
      save(view);
      editorSavers.delete(saveEditor);
      liveEditors.delete(path);
      onView?.();
      view.destroy();
    };
  }, [doc]);
  useEffect(() => {
    editor.current?.dispatch({ effects: minimapMode.reconfigure(minimapShown.of(minimap)) });
  }, [minimap]);
  useEffect(() => {
    const view = editor.current;
    if (!goTo || !view || goTo === openedAt.current) {
      return;
    }
    const offset = offsetOf(view.state.doc, goTo);
    view.dispatch({ selection: { anchor: offset }, effects: EditorView.scrollIntoView(offset, { y: "center" }) });
    view.focus();
  }, [goTo]);
  useEffect(() => changeDiff.current?.(diffAgainst), [diffAgainst]);
  return <div class="editor" ref={host} />;
}

const splitPath = (path: string) => path.split(/[\\/]/).filter(Boolean);

export function Header({
  cwd,
  path,
  error,
  children,
}: {
  cwd: string;
  path: string;
  error?: string;
  children?: ComponentChildren;
}) {
  return (
    <header class="pane-header">
      <nav
        class="crumbs"
        aria-label="Breadcrumb"
        onContextMenu={(event) =>
          showMenu(event, "File actions", [copyItem("Copy name", splitPath(path).at(-1)!), ...pathItems(path)])
        }
      >
        {[splitPath(cwd).at(-1), ...splitPath(path.slice(cwd.length))].map((name, index) => (
          <span key={index}>{name}</span>
        ))}
      </nav>
      {error && <span class="problem">{error}</span>}
      {children}
    </header>
  );
}

/* The indentation step the file uses most between a line and a deeper one under it, in its first 1000 lines; a
   tab-indented line makes it a tab. CodeMirror's 2 spaces when the file has no indented line. */
function guessIndentation(doc: Text) {
  const steps = new Map<number, number>();
  let previous = 0;
  for (const line of doc.iterLines(1, Math.min(doc.lines, 1000) + 1)) {
    if (!line.trim()) {
      continue;
    }
    const indent = /^[\t ]*/.exec(line)![0];
    if (indent.startsWith("\t")) {
      return "\t";
    }
    if (indent.length > previous) {
      steps.set(indent.length - previous, (steps.get(indent.length - previous) ?? 0) + 1);
    }
    previous = indent.length;
  }
  const [width] = [...steps].reduce((most, step) => (step[1] > most[1] ? step : most), [2, 0]);
  return " ".repeat(width);
}

export function StatusLine({
  view,
  path,
  caret,
  gitState,
  children,
}: {
  view: EditorView;
  path: string;
  caret?: Caret;
  gitState: string;
  children?: ComponentChildren;
}) {
  const unit = view.state.facet(indentUnit);
  const indentation = unit === "\t" ? "Tab" : `${unit.length} spaces`;
  const parts = [
    caret && `${caret.line}:${caret.column}`,
    gitState,
    LanguageDescription.matchFilename(languages, path.split(/[\\/]/).at(-1)!)?.name ?? "Plain text",
    indentation,
    view.state.lineBreak === "\r\n" ? "CRLF" : "LF",
  ];
  return (
    <footer class="status-line">
      {children}
      {parts.filter(Boolean).map((part) => (
        <span key={part}>{part}</span>
      ))}
    </footer>
  );
}
