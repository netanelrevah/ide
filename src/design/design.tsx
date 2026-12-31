/* Design system page (dev only, http://localhost:1420/design.html): tokens read from tokens.css, the real
   components in their states. It grows with the app — add a component here when it's built. */
import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Question } from "../ask";
import { Branches } from "../context/branches-section";
import { Git, outputIcon } from "../context/git-section";
import { Editor, Header } from "../editor/editor";
import { ReviewComments } from "../editor/review-comments";
import type { Status } from "../git/git";
import type { Project } from "../ipc/projects";
import type { Terminal } from "../ipc/runner";
import { PanelTabs, TerminalList } from "../panel/panel";
import { Settings } from "../panel/settings";
import { type Modules, ModuleToggle, moduleToggles, WorkspaceLines } from "../search/modules";
import { SearchBar, searchModes } from "../search/search";
import { ShellIcon } from "../shell-icon";
import { openXterm, ReconnectBar } from "../terminal/terminal";
import tokensCss from "../tokens.css?raw";
import { TopBar } from "../window/topbar";

const tokenValues = new Map(
  [...tokensCss.matchAll(/^ {2}--([\w-]+): ([^;]+);$/gm)].map(([, name, value]) => [name!, value!]),
);

const ansiColours = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

const tokenUsages: [string, Record<string, string>][] = [
  [
    "Surfaces, darkest first (One Dark Pro Night Flat: one flat ground, src/themes/data/oneDarkProNightFlat.ts)",
    {
      "bg-chrome": "Top bar, output panels",
      "bg-app": "Window ground behind the panes",
      "bg-terminal-pane": "Terminal pane around the terminal",
      "bg-panel": "Pane headers, Context drawer, file status line",
      "bg-editor": "Editing pane, terminal, diff, locked second editor, popovers",
      "bg-input": "Text inputs",
      "bg-section": "Section headers inside a drawer, a band above their rows",
      "bg-hover": "Row hover in lists and drawers",
      "bg-control-hover": "Icon button and small button hover",
      "bg-selected": "Selected tab or row",
      "bg-current-line": "The editor's current line; see-through, the selection is drawn under it",
      "bg-selection": "Selected text in the editor",
      "bg-menu": "Tray panel menus",
      "bg-menu-hover": "Menu item and ⋮ button hover",
    },
  ],
  [
    "Edges",
    {
      "border-subtle": "Dividers between sections inside a drawer",
      border: "Top bar and tab bar edges, file status line",
      "border-strong": "Bottom edge of pane headers",
      "border-pane": "Between panes",
      "border-control": "Outlines of controls: chips, kbd hints, inputs, small buttons",
    },
  ],
  [
    "Text, on every surface above",
    {
      "text-strong": "The active tab or item",
      text: "Body copy and code",
      "text-menu": "Menu items",
      "text-group": "Group labels in the tray panel",
      "text-secondary": "Section titles, keys, locations",
      "text-muted": "Inactive tabs, hints, metadata",
      "text-dim": "Counts, timestamps, placeholders, a deleted file's caret history entries",
      "text-faint": "Breadcrumb separators",
    },
  ],
  [
    "Meaning: one each, never decoration",
    {
      "own-work": "Amber: your uncommitted work. Unsaved dot, git M, staged / modified",
      computed: "Blue: a view the IDE computed, or running. Links, running shell dot, In progress",
      "computed-light": "Blue fill: formatted-line tags; text on it is --on-set-state",
      "computed-edge": "Left edge of a formatted long line",
      passing: "Green: passing tests and checks, + counts, Done",
      "change-bar-local": "Green: uncommitted changes, in the editor margin (editorGutter.addedBackground)",
      "change-bar-branch": "Purple: the branch's own commits, in the editor margin",
      problem: "Red mark: error dot, warning ring, failed shell dot",
      "problem-text": "Red text: failing tests and checks, − counts, git D",
      review: "Violet: In review, merged pull requests",
      "set-state": "Light neutral, a state you set: Lock on, HEAD, EDITING",
      "on-set-state": "Text on --set-state and --computed-light",
      "neutral-marker": "Grey marker: wrapped-line edge, idle shell ring, line numbers (3.6:1 on --bg-editor)",
    },
  ],
  [
    "Project badges: one colour per kind, on the tab's badge and its top edge; text on them is --on-set-state",
    {
      "badge-tauri": "Tauri app",
      "badge-rust": "Rust crate",
      "badge-go": "Go service",
      "badge-python": "Python CLI",
      "badge-none": "No manifest this IDE knows, or still detecting",
      "window-close": "The window's close button on hover (the Windows convention)",
    },
  ],
  [
    "Code: syntax colours (One Dark Pro); everything else in code is --text",
    {
      "syntax-keyword": "Keywords, modifiers, self, true / false / null, escapes in strings",
      "syntax-string": "Strings, characters, regular expressions",
      "syntax-number": "Numbers",
      "syntax-comment": "Comments",
      "syntax-function": "Function and method names, macros",
      "syntax-property": "Fields and properties",
      "syntax-meta": "Attributes, annotations, decorators, preprocessor lines",
    },
  ],
  [
    "Terminal: the 16 ANSI colours, normal then bright (One Dark Pro Night Flat)",
    Object.fromEntries([
      ...ansiColours.map((colour) => [`ansi-${colour}`, `Normal ${colour}`]),
      ...ansiColours.map((colour) => [`ansi-bright-${colour}`, `Bright ${colour}`]),
    ]),
  ],
  [
    "Fonts",
    {
      "font-sans": "The interface",
      "font-mono": "Code, terminal, keys and counts; ligatures on (its default)",
    },
  ],
  [
    "Shape",
    {
      "radius-3": "Language tags, the × inside a tab",
      "radius-4": "Tabs, kbd hints, badges, scrollbar thumbs",
      "radius-5": "Chips, small buttons, Lock, menu items",
      "radius-6": "Tray panel rows and icon buttons",
      "radius-7": "Tray panel search and project badges",
      "radius-8": "Menus",
      "shadow-menu": 'Menus and the tray panel\'s "+"',
      "shadow-pane": "The project picker's edge, over the panes",
    },
  ],
];

const noop = () => {};
const succeed = async () => undefined;

const sampleCode = `/// Parses one expression with precedence climbing.
pub fn parse_expr(&mut self, min_bp: u8) -> Result<Expr, ParseError> {
    let mut lhs = match self.next() {
        Some(Token::Number(n)) => Expr::Number(n),
        other => return Err(ParseError::unexpected(other, "a number, an identifier or an opening parenthesis at this position")),
    };
    while self.peek().is_some_and(|op| op.binding_power() >= min_bp) { lhs = self.infix(lhs)?; }
    Ok(lhs)
}`;

const sampleStatus: Status = {
  branch: "feat/FER-142-spans",
  upstream: { ahead: 2, behind: 1 },
  conflicts: [{ status: "C", path: "src/ast.rs" }],
  staged: [{ status: "M", path: "src/parser.rs", added: 38, deleted: 12 }],
  changes: [
    { status: "M", path: "src/lexer.rs", added: 4, deleted: 1 },
    { status: "D", path: "src/old_spans.rs", added: 0, deleted: 57 },
    { status: "U", path: "src/error.rs" },
  ],
};
const gitCallbacks = {
  cwd: "C:/data/ferrite",
  onOpen: noop,
  onDiff: noop,
  onInit: noop,
  onGit: succeed,
  onDiscard: succeed,
  onStash: succeed,
};

const sampleProject: Project = {
  kind: "Tauri app",
  manifests: ["package.json", "desktop/Cargo.toml"],
  configs: ["tsconfig.json", "biome.json"],
};

const sampleTerminals: Terminal[] = [
  { id: "t4", cwd: "C:/data/quill", shell: "pwsh.exe", window: "project-1", started: 0 },
  { id: "t9", cwd: "C:/data/ferrite", shell: "C:/Program Files/Git/bin/bash.exe", window: null, started: 1 },
];

const sampleModules: Modules = {
  workspaces: [
    { kind: "go", active: ["services/orders"], inactive: ["libs/money", "services/billing"], required: ["libs/money"] },
    { kind: "python", active: ["tools/report"], inactive: [], required: [] },
  ],
  setActive: noop,
};
const sampleBars = [
  { mode: 0, query: "parse_expr", count: "2 / 5", open: false, unsupported: false },
  {
    mode: 2,
    query: "parse_expr",
    count: "12 results",
    folder: "src/parser",
    open: true,
    command: "rg --json --path-separator / --ignore-case --regexp=parse_expr src/parser",
    unsupported: false,
  },
  {
    mode: 2,
    query: "parse_expr",
    open: true,
    command: "rg --json --path-separator / --ignore-case --regexp=parse_expr --pre=cat",
    unsupported: true,
  },
  { mode: 3, query: "foo($$$)", open: true, unsupported: false },
];

function styleShowing(value: string) {
  if (/^(#|rgba?\()/.test(value)) {
    return { background: value };
  }
  if (value.includes("rgba")) {
    return { boxShadow: value };
  }
  return /^\d+px$/.test(value) ? { borderRadius: value } : null;
}

/* A colour, radius or shadow drawn as itself; a font family as "Ag" in it. */
function Swatch({ value }: { value: string }) {
  const style = styleShowing(value);
  return style ? (
    <span class="swatch" style={style} />
  ) : (
    <span class="swatch" style={{ fontFamily: value, display: "grid", placeItems: "center" }}>
      Ag
    </span>
  );
}

/* The editing pane's real width: 120ch of 13px code + the 40px gutter, measured in the loaded font. */
function Measure() {
  const ref = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    document.fonts.ready.then(() => setWidth(ref.current!.offsetWidth + 40));
  }, []);
  return (
    <p>
      <span
        ref={ref}
        style={{ position: "absolute", visibility: "hidden", font: "13px var(--font-mono)", width: "120ch" }}
      />
      Editing pane: <code>120ch + 40px</code> = <b>{width}px</b> (design: 976px)
    </p>
  );
}

/* The editing pane on the sample code; nothing saves, and no git: an edited line shows its change bar. */
function SampleEditor() {
  return (
    <div class="editing" style={{ height: "272px", border: "1px solid var(--border-pane)" }}>
      <Header cwd="C:/data/ferrite" path="C:/data/ferrite/src/parser.rs" />
      <Editor cwd="" doc={sampleCode} path="parser.rs" />
    </div>
  );
}

/* The app's xterm setup, fed a sample session instead of a shell. */
function SampleTerminal() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let term: { dispose(): void } | undefined;
    document.fonts.ready.then(() => {
      const xterm = openXterm(host.current!).term;
      for (let i = 1; i <= 12; i++) {
        xterm.writeln(`\x1b[2mline ${i} of scrollback\x1b[0m`);
      }
      xterm.writeln("PowerShell 7.6.9\r\nLoading personal and system profiles took 591ms.\r\n");
      xterm.writeln("\x1b[1;36mgithub.com\\netanelrevah\\ide\x1b[0m via \x1b[1;32mv24.12.0\x1b[0m");
      xterm.write("\x1b[1;32m❯\x1b[0m cargo test -- a != b => c");
      term = xterm;
    });
    return () => term?.dispose();
  }, []);
  return <div class="terminal" ref={host} style={{ height: "150px" }} />;
}

function Design() {
  return (
    <>
      <h1>ide design system</h1>
      <p>
        Tokens come from <code>src/tokens.css</code>: dark only, One Dark Pro Night Flat (Binaryify/OneDark-Pro), each
        colour means one thing, fonts are local files. Components are the app's own, styled by its CSS. The rules are in
        <code> .research/design-summary.md</code> §Visual system.
      </p>

      {tokenUsages.map(([title, usages]) => (
        <section key={title}>
          <h2>{title}</h2>
          <div class="tokens">
            {Object.entries(usages).map(([name, usage]) => (
              <div class="token" key={name}>
                <Swatch value={tokenValues.get(name)!} />
                <b>--{name}</b>
                <small>{usage}</small>
              </div>
            ))}
          </div>
        </section>
      ))}

      <h2>Type</h2>
      <div class="samples">
        <div>
          <small>code · 13/20 mono</small>
          <span style={{ font: "13px/20px var(--font-mono)" }}>
            {'fn ready(a: &str) -> bool { a != "" && a.len() >= 2 } // => === !== <= |>'}
          </span>
        </div>
        <div>
          <small>terminal · 13/20 mono</small>
          <span style={{ font: "13px/20px var(--font-mono)" }}>❯ cargo test --package ferrite -- --nocapture</span>
        </div>
        <div>
          <small>interface · 13 sans</small>
          <span>Attach source spans to parse errors</span>
        </div>
        <div>
          <small>header · 11.5 sans 600</small>
          <span class="section-header" style={{ border: 0, padding: 0 }}>
            Context
          </span>
        </div>
      </div>
      <Measure />

      <h2>Components</h2>
      <h3>Top bar</h3>
      <p>
        One tab per project in the window: its main tech's icon, name, kind (hover for the manifests). The current tab
        carries the kind's colour on its top edge and a chip per manifest, which opens it in the editor, or closes it.
        Right-click a tab to move it to another window. "+" opens a project; the window's own buttons sit at the right,
        the empty strip drags the window. Beside them, the views: side by side on a full screen, stacked or tabs on a
        split one. A dot after the kind is the status Claude Code (or another OSC 7501 program) reports in the project's
        shells, the most urgent one: grey idle, blue working, ringed yellow waiting on you, green done, red failed. The
        shell's tab carries its own.
      </p>
      <div style={{ height: "40px", border: "1px solid var(--border-pane)" }}>
        <TopBar
          statuses={{
            "C:/data/quill": { state: "working", kind: null, app: "Claude Code" },
            "C:/data/ferrite": { state: "blocked", kind: "permission", app: "Claude Code" },
          }}
          view="stacked"
          full={false}
          onView={() => {}}
          current="C:/data/quill"
          onSelect={() => {}}
          onClose={() => {}}
          onMove={() => {}}
          onToggleFile={() => {}}
          showing="C:/data/quill/package.json"
          tabs={[
            { cwd: "C:/data/quill", project: sampleProject },
            { cwd: "C:/data/ferrite", project: { kind: "Rust crate", manifests: ["Cargo.toml"], configs: [] } },
            { cwd: "C:/data/notes", project: null },
          ]}
        />
      </div>

      <h3>Editor</h3>
      <p>
        CodeMirror at 13px in a pane of <code>120ch + 40px</code>: the guide sits after column 120, longer lines wrap
        there. The header is a breadcrumb. Edits save when the editor loses focus, like IntelliJ; a failed save says
        why. Pressing a change bar's line number shows its diff in the text; a double click opens the file side by side
        (the revision read-only on the left) in a card widened to <code>240ch + 80px</code>, where the row has room; Esc
        closes it.
      </p>
      <div class="editing" style={{ height: "auto", border: "1px solid var(--border-pane)", borderBottom: 0 }}>
        <Header
          cwd="C:/data/ferrite"
          path="C:/data/ferrite/src/parser.rs"
          error="C:\data\ferrite\src\parser.rs: Access is denied. (os error 5)"
        />
      </div>
      <SampleEditor />

      <h3>Terminal</h3>
      <p>
        xterm with the tokens' font and colours; bold is drawn at 500, the heaviest bundled weight. The sidebar's rows
        choose what the pane shows: a shell, or the project's git outputs.
      </p>
      <div class="box terminal-pane" style={{ height: "auto", width: "640px" }}>
        <SampleTerminal />
      </div>
      <p>Once reconnecting to herdr-core gave up (after 5 minutes), the tab offers Reconnect.</p>
      <div class="box terminal-pane" style={{ height: "auto", width: "640px" }}>
        <ReconnectBar onReconnect={noop} />
      </div>

      <h3>Shell icons</h3>
      <div class="icons">
        {["pwsh", "cmd", "bash", "zsh", "fish", "nu", "sh"].map((shell) => (
          <figure key={shell}>
            <ShellIcon name={shell} />
            {shell}
          </figure>
        ))}
      </div>

      <h3>Context: Git</h3>
      <p>
        Context is the sidebar's tabs: Changes (a badge counts its files, its hint says of which branch), Branches and
        Pull requests; they have no ×. "Compare with" adds a Committed list under the staged and unstaged ones: the
        files committed since the branch's start, its pull request's base (the branch's start when there's none) or a
        branch. A file in any of the lists opens in the editor; its ± shows its diff there, against the last commit or,
        for a committed one, where the list starts, until Esc. Only a deleted file's diff covers the editor. Caret
        history has no tab: Alt+← / Alt+→ step through it; double Alt opens a box in the window's middle, the current
        entry highlighted. It shows while the second Alt is held: ← / → step, an entry clicked goes there, releasing Alt
        closes it. Esc goes back to where it opened. The Changes tab: staged and unstaged files with their counts; the
        open file is highlighted; untracked files are U and files in conflict C, without counts, the latter in a list of
        their own until marked resolved. A merge, a rebase or the like that stopped midway shows over the lists, with
        Abort. Hovering a file (or a list's label) shows + to stage it (or all), − to unstage, ↶ to discard its changes
        after a question. The header's toggle groups the files under their directories; a list of over 500 gets a
        filter. The commit box at the bottom commits what's staged, or everything when nothing is (Ctrl+Enter too), its
        message kept until then; its ▾ amends the last commit, and a line says why Commit is disabled. A failed
        operation keeps the message and shows git's error over the box until the next one or an edit. Push, beside
        Commit, counts the commits to push (↑); it's Pull while the remote has some the branch lacks (↓), and Publish on
        a branch with no upstream. Its ▾ holds Force push, which asks first, then runs{" "}
        <code>git push --force-with-lease</code>. Stashes list under the changes, each its message and age: one opens to
        its files, each with a ± for its diff; hovering shows apply, pop and drop (drop asks); each finds the stash's
        index by its hash first. "Stash…" on Changes' label asks for a message and whether untracked files go too. Arrow
        keys move in the lists and open or close a row. Outside a repository it offers <code>git init</code> (after a
        Yes / No question); a status git can't read shows its error in place of the lists. The header's icon opens git
        outputs.
      </p>
      <div class="side-by-side">
        <div class="layer" style={{ width: "456px", height: "420px", background: "var(--bg-panel)" }}>
          <Git
            status={sampleStatus}
            operation="merge"
            open="src/parser.rs"
            stashes={[
              { hash: "a1", age: "2 hours ago", message: "On feat/FER-142-spans: half-done spans" },
              { hash: "b2", age: "3 days ago", message: "WIP on main: 4f2c1e0 Lexer tokens" },
            ]}
            {...gitCallbacks}
            actions={<button aria-label="Git outputs">{outputIcon}</button>}
          />
        </div>
        <div class="layer" style={{ width: "280px", height: "120px", background: "var(--bg-panel)" }}>
          <Git
            status="fatal: not a git repository (or any of the parent directories): .git"
            open=""
            stashes={[]}
            {...gitCallbacks}
          />
        </div>
        <div class="layer" style={{ width: "280px", height: "120px", background: "var(--bg-panel)" }}>
          <Git
            status="fatal: detected dubious ownership in repository at 'C:/data/ferrite'"
            open=""
            stashes={[]}
            {...gitCallbacks}
          />
        </div>
      </div>

      <h3>Context: Branches</h3>
      <p>
        Local and remote branches (the remote ones listed once opened or searched), each with how far it is ahead of /
        behind its upstream and its last commit's age; ✓ marks the checked-out one. A click only selects; the hovered or
        selected row has Switch, which runs <code>git switch</code> (a remote branch gets a local one that follows it),
        and ×, which deletes it after a question. Git's refusal, with changes in the way, shows as it is. The header
        fetches, pulls and makes a new branch.
      </p>
      <div class="layer" style={{ width: "456px", height: "240px", background: "var(--bg-panel)" }}>
        <Branches
          list={(remote) =>
            Promise.resolve(
              [
                { name: "main", current: true, remote: false, track: "ahead 1, behind 2" },
                { name: "feat/FER-142-spans", current: false, remote: false, track: "" },
                { name: "origin/main", current: false, remote: true, track: "" },
              ]
                .filter((branch) => branch.remote === remote)
                .map((branch) => ({ ...branch, time: Date.now() - 7_200_000 })),
            )
          }
          refreshed={0}
          onGit={succeed}
        />
      </div>

      <h3>Context: Pull requests</h3>
      <p>
        GitHub's open ones through the user's <code>gh</code>, each group asked for once opened; the checked-out
        branch's is first, or a link that creates it. The filter opens every group. One opens to its files and its
        buttons (check out and in a worktree, which ask first, and open on GitHub); a file opens its diff in the "Diff"
        tab, read-only, without a checkout. Without gh, a login or a GitHub remote, the group says what to do.
      </p>

      <h3>Tray: Terminals</h3>
      <p>
        Every live herdr-core shell: its project, shell and id, the window's projects it's shown in (with the live dot)
        or Detached. A row shows its project (which reattaches it); × kills it, asking first when it's shown. herdr-core
        missing shows its error instead.
      </p>
      <div class="side-by-side">
        {["", "hc is not installed: get herdr-core from herdr.dev"].map((error) => (
          <div key={error} class="panel" style={{ width: "380px", height: "auto" }}>
            <PanelTabs tab="Terminals" onSelect={noop} />
            <TerminalList
              shells={error ? [] : sampleTerminals}
              windows={{ "project-1": ["C:/data/quill", "C:/data/ferrite"] }}
              error={error}
              onShow={noop}
              onKill={noop}
            />
          </div>
        ))}
      </div>

      <h3>Review comments</h3>
      <p>
        Under a diff once its lines have comments, from any of the checkout's files: sent together to the shown agent.
      </p>
      <ReviewComments
        cwd="C:/data/quill"
        comments={[
          { id: "1", path: "C:/data/quill/src/app.ts", first: 3, last: 5, code: "", text: "Reuse the helper above." },
          { id: "2", path: "C:/data/quill/src/ink.ts", first: 9, last: 9, code: "", text: "Can this be null?" },
        ]}
        onChange={noop}
      />

      <h3>Tray: Settings</h3>
      <p>
        The gear menu's Settings… opens it in the panel, Back returns: the update lane, the config.toml updates folder
        (read-only, "none" when unset) and the editor tools' registration with Claude Code and the Antigravity CLI.
      </p>
      <div class="panel" style={{ width: "380px", height: "auto" }}>
        <Settings onBack={noop} />
      </div>

      <h3>Search bar</h3>
      <p>
        Under the editor. Its toggles: match case, whole word, regex, greyed where the mode can't use one. While the
        search is open, the command line it runs shows above it and the modes on its right (Tab / Shift+Tab switch them,
        keeping the query), under the query in a narrow pane; a mode missing a program is greyed, and shows what to
        install instead of results. The count says "Searching…", how many it found, or why there are none. The command
        line is editable: a line with only the mode's own flags, in any order, sets the query and the toggles; any other
        is red, the query greys out and nothing runs. Ctrl+Enter writes it into the shell. The editor and the preview
        highlight the query in every mode, also once the search closes, until × clears it. A folder searched alone shows
        before the query, with its own ×.
      </p>
      <div class="search-pane" style={{ display: "flex", flexDirection: "column", gap: "12px", width: "760px" }}>
        {sampleBars.map(({ mode, ...props }, index) => (
          <div key={index}>
            <SearchBar
              {...props}
              mode={searchModes[mode]!}
              hasFile
              onPath={["fd", "fzf", "rg"]}
              options={{ matchCase: false, wholeWord: index === 0, regex: false, allModules: false }}
              hasInactive
              onQuery={noop}
              onCommand={noop}
              onKeyDown={noop}
              onFocus={noop}
              onMode={noop}
              onOption={noop}
              onClearFolder={noop}
            />
          </div>
        ))}
      </div>

      <h3>Workspace modules</h3>
      <p>
        Above the file tree, a line for each workspace (go.work, uv); in it, a toggle at the end of each module's row,
        dim when inactive. Inactive modules are left out of searches at once ("All modules" in the bar brings them back)
        and of the language server once it restarts: the status line says so, with "Restart now".
      </p>
      <div style={{ width: "480px" }}>
        <WorkspaceLines {...sampleModules} />
        {sampleModules.workspaces.flatMap(({ active, inactive }) =>
          [...active, ...inactive].map((folder) => (
            <div key={folder} class="module-folder">
              <span class="section-row">{folder}</span>
              {moduleToggles(sampleModules, folder).map((toggle) => (
                <ModuleToggle key={toggle.kind} folder={folder} {...toggle} />
              ))}
            </div>
          )),
        )}
      </div>

      <h3>Question</h3>
      <p>
        A Yes / No question before the IDE changes a project: modal over a dimmed window; Yes has the focus, Esc or a
        press outside says No.
      </p>
      <dialog open style={{ position: "static" }}>
        <Question title="Initialize a Git repository">
          Run <code>git init</code> in <code>C:\data\ferrite</code>?
        </Question>
      </dialog>
    </>
  );
}

render(<Design />, document.getElementById("app")!);
