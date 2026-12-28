/* A mermaid file's diagram, shown in place of its editor (the header's Preview). */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { blinkMilliseconds } from "./editor";

/** Elements an agent shows the user, by their ids in the mermaid text, with `tooltip` above the first. */
export type DiagramHighlight = { elements: string[]; tooltip?: string; seconds?: number };

export const isDiagram = (path: string) => /\.(mmd|mermaid)$/i.test(path);

/* Mermaid's theme variables, from tokens.css: mermaid derives its other colours from these, so it needs their
   values, not `var()`s. */
const themeTokens = {
  background: "--bg-editor",
  primaryColor: "--bg-section",
  primaryTextColor: "--text-strong",
  primaryBorderColor: "--border-control",
  lineColor: "--text-muted",
  textColor: "--text",
  tertiaryColor: "--bg-panel",
  tertiaryBorderColor: "--border-pane",
  edgeLabelBackground: "--bg-editor",
  fontFamily: "--font-sans",
};

let mermaidLoaded: Promise<typeof import("mermaid").default> | undefined;
const loadMermaid = () =>
  (mermaidLoaded ??= import("mermaid").then(({ default: mermaid }) => {
    const tokens = getComputedStyle(document.documentElement);
    const themeVariables = Object.fromEntries(
      Object.entries(themeTokens).map(([name, token]) => [name, tokens.getPropertyValue(token).trim()]),
    );
    mermaid.initialize({
      startOnLoad: false,
      theme: "base",
      themeVariables: { darkMode: true, fontSize: "13px", ...themeVariables },
      securityLevel: "strict",
      suppressErrorRendering: true,
    });
    return mermaid;
  }));
let drawings = 0;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/* The drawing's elements of `id`, an id in the mermaid text: an edge's or a cluster's `data-id`, a node's DOM id
   (`<the svg's id>-<diagram kind>-<id>-<count>`). */
const findElements = (drawing: Element, id: string) => {
  const svg = drawing.querySelector("svg");
  if (!svg) {
    return [];
  }
  const node = new RegExp(`^${escapeRegExp(svg.id)}-[a-zA-Z]+-${escapeRegExp(id)}-\\d+$`);
  return [
    ...svg.querySelectorAll(`[data-id="${CSS.escape(id)}"]`),
    ...[...svg.querySelectorAll("[id]")].filter((element) => node.test(element.id)),
  ];
};

/* `text` drawn by mermaid (loaded on first use) 300ms after its last change; a text mermaid can't draw keeps the last
   drawing, the error over it. `highlight`, a new object each time, outlines its elements until the user clicks in
   the diagram, its time passes or it's taken away, then blinks and goes, as the editor's. */
export function Diagram({ text, highlight }: { text: string; highlight?: DiagramHighlight }) {
  const frame = useRef<HTMLElement>(null);
  const drawing = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const [shown, setShown] = useState<{ highlight: DiagramHighlight; leaving: boolean }>();
  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () =>
        loadMermaid()
          .then((mermaid) => mermaid.render(`diagram-${++drawings}`, text))
          .then(
            (drawn) => {
              if (!current) {
                return;
              }
              setSvg(drawn.svg);
              setError("");
            },
            (failure) => current && setError(String(failure)),
          ),
      300,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text]);
  const leave = () =>
    setShown((previous) => (previous && !previous.leaving ? { ...previous, leaving: true } : previous));
  useEffect(() => (highlight ? setShown({ highlight, leaving: false }) : leave()), [highlight]);
  useEffect(() => {
    if (!shown) {
      return;
    }
    const timer = shown.leaving
      ? setTimeout(() => setShown(undefined), blinkMilliseconds)
      : setTimeout(leave, (shown.highlight.seconds ?? 30) * 1000);
    return () => clearTimeout(timer);
  }, [shown]);
  useLayoutEffect(() => {
    drawing.current!.innerHTML = svg;
  }, [svg]);
  useLayoutEffect(() => {
    for (const marked of drawing.current!.querySelectorAll(".diagram-highlight")) {
      marked.classList.remove("diagram-highlight");
    }
    const marked = (shown?.highlight.elements ?? []).flatMap((id) => findElements(drawing.current!, id));
    for (const element of marked) {
      element.classList.add("diagram-highlight");
    }
    const [first] = marked;
    if (!first) {
      return;
    }
    if (!shown?.leaving) {
      first.scrollIntoView({ block: "center", inline: "center" });
    }
    if (!tooltip.current) {
      return;
    }
    const [box, frameBox] = [first.getBoundingClientRect(), frame.current!.getBoundingClientRect()];
    tooltip.current.style.left = `${box.left - frameBox.left + frame.current!.scrollLeft}px`;
    tooltip.current.style.top = `${box.top - frameBox.top + frame.current!.scrollTop}px`;
  }, [svg, shown]);
  return (
    <figure
      class={shown?.leaving ? "diagram diagram-leaving" : "diagram"}
      ref={frame}
      aria-label="Diagram"
      onPointerDown={leave}
    >
      {error && <p class="problem">{error}</p>}
      <div class="diagram-drawing" ref={drawing} />
      {shown?.highlight.tooltip && (
        <div class="agent-tooltip" role="note" ref={tooltip}>
          {shown.highlight.tooltip}
        </div>
      )}
    </figure>
  );
}
