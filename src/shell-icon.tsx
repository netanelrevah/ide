/* A shell's icon for its terminal tab, one colour like Devicon's "-plain" font icons: Devicon shapes, Simple Icons
   where Devicon has none, a ">_" prompt otherwise. A tech's icon (project badge, config chip): Devicon's colour one. */
import antigravity from "devicon/icons/antigravity/antigravity-original.svg";
import bash from "devicon/icons/bash/bash-plain.svg";
import biome from "devicon/icons/biome/biome-original.svg";
import css from "devicon/icons/css3/css3-original.svg";
import go from "devicon/icons/go/go-original.svg";
import html from "devicon/icons/html5/html5-original.svg";
import javascript from "devicon/icons/javascript/javascript-original.svg";
import json from "devicon/icons/json/json-original.svg";
import markdown from "devicon/icons/markdown/markdown-original.svg";
import npm from "devicon/icons/npm/npm-original.svg";
import playwright from "devicon/icons/playwright/playwright-original.svg";
import powershell from "devicon/icons/powershell/powershell-plain.svg";
import python from "devicon/icons/python/python-original.svg";
import rust from "devicon/icons/rust/rust-original.svg";
import tauri from "devicon/icons/tauri/tauri-original.svg";
import typescript from "devicon/icons/typescript/typescript-original.svg";
import vite from "devicon/icons/vitejs/vitejs-original.svg";
import yaml from "devicon/icons/yaml/yaml-original.svg";
import zsh from "devicon/icons/zsh/zsh-plain.svg";
import { siClaude, siFishshell, siNushell, siPrecommit, siTask } from "simple-icons";
import precommit from "simple-icons/icons/precommit.svg";
import task from "simple-icons/icons/task.svg";

const techs = {
  biome,
  css,
  go,
  html,
  javascript,
  json,
  markdown,
  npm,
  playwright,
  precommit,
  python,
  rust,
  task,
  tauri,
  typescript,
  vite,
  yaml,
};
export type Tech = keyof typeof techs;

// By whole file name first (a manifest or config; Rust's stands in for Cargo), then by extension.
const fileNameTechs: Record<string, Tech> = {
  "package.json": "npm",
  "Cargo.toml": "rust",
  "go.mod": "go",
  "go.work": "go",
  "pyproject.toml": "python",
  "tsconfig.json": "typescript",
  "biome.json": "biome",
  "tauri.conf.json": "tauri",
  "vite.config.ts": "vite",
  "playwright.config.ts": "playwright",
  ".pre-commit-config.yaml": "precommit",
  "Taskfile.yml": "task",
  "Taskfile.yaml": "task",
};
const extensionTechs: Record<string, Tech> = {
  css: "css",
  go: "go",
  html: "html",
  js: "javascript",
  json: "json",
  jsx: "javascript",
  md: "markdown",
  mjs: "javascript",
  py: "python",
  rs: "rust",
  ts: "typescript",
  tsx: "typescript",
  yaml: "yaml",
  yml: "yaml",
};
export const techOfFile = (name: string): Tech | undefined =>
  fileNameTechs[name] ?? extensionTechs[name.split(".").at(-1)!];

// Black logos, unseen on the dark chrome (Simple Icons' all are): a mask in a colour that shows.
const maskColours: Partial<Record<Tech, string>> = {
  markdown: "var(--text-muted)",
  rust: "var(--badge-rust)",
  precommit: `#${siPrecommit.hex}`,
  task: `#${siTask.hex}`,
};

export function TechIcon({ name }: { name: Tech }) {
  const color = maskColours[name];
  return color ? (
    <span class="icon mask" style={{ "--icon": `url(${techs[name]})`, color }} aria-hidden="true" />
  ) : (
    <img class="icon" src={techs[name]} alt="" />
  );
}

const shapes: Record<string, string> = { bash, powershell, pwsh: powershell, zsh };
// No pack has cmd's icon (the Windows logo means Windows), so it's drawn: a window with a title bar and "C:\".
const cmd = (
  <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
    <rect x="1" y="2" width="14" height="12" rx="1.5" />
    <path d="M1 5h14" stroke-width="2" />
    <text x="3" y="11.5" fill="currentColor" stroke="none" font-size="5.5" font-family="monospace" font-weight="bold">
      C:\
    </text>
  </svg>
);
const paths: Record<string, string> = { fish: siFishshell.path, nu: siNushell.path, claude: siClaude.path };
// A program in the shell (its reported app) keeps its brand colour, so it stands out from the shells.
const brandColours: Record<string, string> = { claude: `#${siClaude.hex}` };

/** "C:\Windows\system32\cmd.exe" → "cmd", "/bin/zsh" → "zsh". */
export const shellName = (shell: string) =>
  shell
    .split(/[\\/]/)
    .pop()!
    .toLowerCase()
    .replace(/\.exe$/, "");

export function ShellIcon({ name }: { name: string }) {
  const shape = shapes[name],
    path = paths[name];
  // The SVG as a mask over currentColor, so it takes the text colour.
  if (shape) {
    return <span class="icon mask" style={{ "--icon": `url(${shape})` }} aria-hidden="true" />;
  }
  if (path) {
    return (
      <svg class="icon" viewBox="0 0 24 24" style={{ color: brandColours[name] }} aria-hidden="true">
        <path fill="currentColor" d={path} />
      </svg>
    );
  }
  if (name === "antigravity") {
    return <img class="icon" src={antigravity} alt="" />;
  }
  if (name === "cmd") {
    return cmd;
  }
  return (
    <span class="icon" aria-hidden="true">
      &gt;_
    </span>
  );
}
