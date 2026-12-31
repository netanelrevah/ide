# Contributing

IDE is a Tauri 2 desktop app (Rust, edition 2024) with a Preact 10 + TypeScript 6 (strict) UI bundled by Vite 8.
Read [CODE_STYLE.ts.md](CODE_STYLE.ts.md), [CODE_STYLE.css.md](CODE_STYLE.css.md) and
[CODE_STYLE.rust.md](CODE_STYLE.rust.md) first (copies; edit the root ones), then the conventions below. When you change a pattern, change it everywhere and update this file.

## Conventions

### Bridge

- Rust commands live only in `core/src/ipc/<module>.rs` (a desktop-only one in `desktop/src/commands.rs`), thin wrappers over the module's logic: a plain
  function, `async` or not, with `#[command]` (`macros/`), which registers it by its name. The page sends its parameters
  (camelCase there), all but `caller: Caller`, whose `caller.app` holds the states; it returns a `Result`.
  `#[command(inline)]` is for one whose order matters (a terminal's keystrokes).
- A command never assumes a native window: `ide server run` serves the same `Commands` to browser tabs over a socket
  (`webapp_server.rs`), each tab a label as a window is. A channel argument is `ipc::ChannelId` and becomes a channel
  through `caller.channel(id)`; closing anything per window goes in `forget_window`, which both call. Rust's events go
  through `webapp_server::notify`, never `emit` / `emit_to`, so tabs hear them too; in the tab, `src/web-tauri.ts`
  answers `invoke` and `listen` over the socket. A panel is `main` or a tab's `panel-<n>` (`windows::is_panel`); a tab
  can't build a window, so a new one is `open-page` to the asking tab, which opens `/project?project=…`.
- What depends on the machine the projects are on (paths, install hints, the pty) reads `web-tauri.ts`'s `hostOs`, the
  server's in a tab; only the keys (`keymap.tsx`'s `mac`) go by the browser's.
- They're called only through typed wrappers in `src/ipc/<module>.ts` (the only `invoke` callers). Command names are
  snake_case and identical on both sides, wrappers included.
- Grant webview permissions in `desktop/capabilities/`: least privilege, only what a feature needs.
- A command that takes a project marks the parameter `#[project]`, checked against the calling window's projects before
  the function runs: the webview names it, Rust decides. One named `cwd`, `root` or `project` doesn't compile unmarked;
  `#[project(unchecked)]` is for a command that takes any project, its doc saying why.
- A value git or a program could misread is a type that checks it as it's parsed (`git::CommitHash`, `ipc::ChannelId`),
  not a check in each command. A command returns its error as it is, with what it was about when the error doesn't say.
- No command runs an argv from the webview: a program runs only through its own `call_<tool>` command
  (`ipc/runner.rs` `Run::start`), whose pipeline Rust builds; the webview sends values only. `#[call]` makes one of a
  function that returns the pipeline; its parameter `cwd: &str`, if any, is the project's folder, checked.

### TypeScript (Biome)

- Formatting is Biome's (`biome.json`, 120 columns), the order of the imports too: run `npm run check -- --write`, never
  hand-align.
- Biome lints with its recommended rules, minus `noNonNullAssertion` (`ref.current!` is the idiom) and
  `useButtonType` (only a `<form>` needs it), plus:
  - no comma operator: `() => { a(); b(); }`, never `() => (a(), b())`;
  - no `&&` / ternary as a statement: `if (ready) { start(); }`, the braces always;
  - no ternary in a ternary: a function with early returns, or an `&&` block per case in JSX;
  - no name that hides an outer one (except in `tests/ui`), no assignment to a parameter;
  - `type`, never `interface`; `string[]`, never `Array<string>`.
- No rule on a function's length or complexity: that's for the reader to judge.

### Rust (rustfmt)

- Formatting is rustfmt's (`rustfmt.toml`, 120 columns): run `cargo fmt --all`.
- Three crates in one workspace, and `ide-macros` with the commands' attributes. Only `ide-desktop` may depend on Tauri
  (or GTK, WebKit): `ide-core` and `ide-cli` run where no desktop does, and CI fails if `cargo tree --package ide-cli`
  shows any of them.

### CSS

- One stylesheet per component, named after its `.tsx` (`context.tsx` → `context.css`), linked in `index.html` and
  `design.html` after `project.css` so it can override the shared rules. A component's rules nest under its root.
- Panes: the **editing pane** (120 columns: files and diffs) and the **terminal pane** (80 columns: shells and git
  outputs, picked in its sidebar), classes `.editing` / `.terminal-pane`.
- The custom properties live in `src/tokens.css`.
- Pane widths in `ch` of the pane's own code font (`calc(120ch + …)`), never px.
- Icons: a shell's is one colour, a Devicon "plain" SVG (Simple Icons where Devicon has none) as an `.icon.mask` over
  `currentColor`; a tech's (file, config chip) is Devicon's coloured original, a black logo masked in a colour that
  shows. Assets ship as files (`assetsInlineLimit: 0`), the CSP blocks `data:` URIs.

## Layout

```
src/                  UI (Preact + TS): a folder per feature; a module several features use stays here
  main.tsx            Entry: renders <App /> once web-tauri.ts is connected
  web-tauri.ts        Tauri's IPC over the socket, in a browser tab (`ide server run`) only; it answers the window's
                      commands and the pickers (a typed path) itself, and its `tab` hides what a tab can't do
  app.tsx             App shell: tray panel, or project window (top bar, editing pane, terminal pane)
  index.html          The app's page; design.html: dev-only design system page (design/design.tsx)
  tokens.css          Design tokens (colours, fonts, shapes) + local fonts; linked first
  ask.tsx             ask(): a Yes / No question in a modal <dialog>, styled like the IDE
  clipboard.ts        copyText: every copy goes through it, as the clipboard's API can refuse or be missing
  menu.tsx            showMenu: a place's right-click menu; every row, tab and text gets one, and none falls to the browser's
  remembered.ts       useRemembered: a project's state in localStorage, shared by the windows
  shell-icon.tsx      A shell's tab icon (Devicon plain, Simple Icons, drawn cmd, ">_"), a tech's icon
  ipc/                Typed `invoke` wrappers, one file per core/src/ipc module
  panel/              Tray panel: Projects (recents, search, open) | Terminals (every IDE shell: Show, Kill; restart, update the core);
                      settings.tsx: its Settings page (update lane and folder, the agents' registration: agent-tools.tsx);
                      language-server-settings.tsx: its per-project language servers (on / off, command, environment, JSON)
  window/             Project window: topbar.tsx (project tabs, "+", own buttons, drag strip), project.css (layout, panes)
  context/            Context's sidebar tabs (context.tsx): git-section.tsx (its commit-box.tsx and stashes.tsx),
                      compared-files.tsx ("Compare with"), branches-section.tsx, pull-requests-section.tsx (through `gh`),
                      change-list.tsx (files, and ± for their diff: in the editor, or editor/diff-view.tsx when its file
                      isn't the new side) and section.tsx (the rows it shares with the search tree); watches its project
                      (ipc/watcher.ts);
                      caret-history.tsx (the held-Alt box)
  editor/             Editing pane (editing-pane.tsx): the editor (editor.tsx: CodeMirror 6, 120 columns, save,
                      highlighting, git change bars and diff against the branch's base, search match marks) and its status line
                      (caret, the file's git state from Context, language, indentation, line ending) over the search bar;
                      language-servers.tsx: `@codemirror/lsp-client` per checkout and language, its keys (F12,
                      Shift+F12, Alt+Shift+F) and status part; file-uri.ts: paths ↔ `file:///` URIs;
                      review-comments.tsx: comments on the editor's and a diff's lines, kept per checkout until sent to the agent;
                      diagram.tsx: a mermaid file's Preview (mermaid loaded on first use). An agent's (MCP) highlights
                      (lines, a diagram's elements, a tooltip above) stay until a click or a key there, or their timeout,
                      then blink and go; its tour steps through them under a bar (editing-pane.tsx). The open file
                      gone from the disk: the last one the caret was in within 10 minutes that's left opens, else the
                      files tree on the nearest folder left (app.tsx leaveGone); with unsaved edits it stays open
  terminal/           Terminal pane: the sidebar beside a shell or the git outputs (terminal-pane.tsx;
                      its cards: the shell's commands, newest
                      last, pasted back on click, or its tasks while an agent runs there; snippets, copied on click;
                      bookmarks, files or URLs); terminal.tsx: xterm.js; agent-shell.ts: pastes code and
                      comments in the shown agent's prompt; program-status.tsx: Claude's dot and sounds
  sounds/             Claude finished, Claude needs input (NotificationSounds.com, CC BY 4.0: keep the credit)
  git/                git.ts: git's machine output parsed (pure; git.test.ts runs in Node); git-output.tsx: git()
                      runs and logs a git operation (ipc/git.ts), Git outputs shows each run
  search/             The search bar under the editor (search.tsx) and its results' tree (tree.tsx): modes In file
                      (Ctrl+F, matched in the page), Files (double Shift, Ctrl+Alt+F: fd | fzf), In files
                      (Ctrl+Shift+F: rg), Structure (ast-grep); each tool its own RPC (ipc/search.ts). While it
                      searches the preview goes over the tree (the line between them drags), and the command line Rust
                      runs and the modes show. The line is editable: Rust reads it back (search.rs read_search_pipeline,
                      the builders run backwards) into the query and toggles, or refuses it and nothing runs; Ctrl+Enter
                      writes it into the shown shell, a new one when there's none. A tool whose programs aren't on PATH
                      (ipc/runner.ts programs_on_path) shows its install command for a query; Esc leaves a folder's
                      search, then keeps the open file. modules.tsx: the workspaces' module toggles in the tree
                      (ipc/modules.ts); a change searches again, and marks the running language server, which only the
                      user restarts; tree-scroll.ts: the files tree opens where it was left, first on the open file.
                      The toolbar under the tree, and its Alt keys: Hide leaves rows out of the tree (never the open
                      file's), not out of the searches; new file, show the open file, collapse all. The query field keeps
                      the focus, so whatever the mouse does in the tree needs a key or a row menu item (tree-menu.tsx)
tests/ui/             Playwright UI tests; mock-tauri.ts answers `invoke` in the page
Cargo.toml            The workspace: core, cli, desktop, macros; Cargo.lock, deny.toml, rustfmt.toml beside it
core/                 ide-core: the IDE's Rust without Tauri (a library); build.rs embeds dist/ for the webapp server
  src/app.rs          App: the states every command reads, over `Pages` (native windows or browser tabs)
  src/cli.rs          The `ide` command tree (clap): `desktop`, `server`, `self`, `config`, `ide <path>`
  src/file_to_open.rs `ide desktop open-file`: a file window per file (label `file-<n>`, page `src/editor/file-window.tsx`),
                      whose commands may work in the file's git root, else its folder
  src/windows_path.rs `bin\` on the user's PATH, for the Windows installer and uninstaller
  src/linux_install.rs  The Linux install's launcher entry and `ide self uninstall`
  src/self_update.rs  `ide self update`: the lane's newer version, the question, then the desktop app or linux_update.rs
  src/linux_update.rs  Its install on Linux: the lane's tarball, verified as the updater does, swapped in
  src/windows.rs      Which projects each window shows, recent projects, `open` (`ide <path>`)
  src/webapp_server.rs  `ide server run`: the page and `Commands` over a socket to browser tabs
  src/ipc/            Webview commands, one file per module; commands.rs: `Commands`, the registry they're collected in
  shell-integration/  Loaded into each shell: OSC 133 prompt marks, OSC 7 folder
  src/runner.rs       One-shot runs (git, tasks): pipelines, output lines over pipes; a fresh environment per run
                      (the registry's over the IDE's, as new terminals get), so installs show without a restart
  src/language_servers.rs  Language servers (ty, rust-analyzer, gopls): spawned per checkout and language,
                      Content-Length frames relayed both ways, the last stderr lines kept; stopped with their tab,
                      window and the app; a project's settings per language (off, command, environment,
                      `initializationOptions`) are kept in the app data folder's `language-servers.json`, read at each start
  src/search.rs       The search's pipelines, built here and never from the webview: only these programs and
                      flags, the user's text always one option's value; Files runs fd once per project and
                      folder (`FileLists`, cleared by the watcher, a new watch and a window's focus) and fzf filters that list per keystroke
  src/modules.rs      The active modules of a project's go.work and uv workspaces, shared by its worktrees, kept in the
                      app data folder's `modules/`, never in the project: what the searches leave out, gopls's `GOWORK`,
                      ty's excludes; `modules-changed` after each change
  src/excludes.rs     The project's own exclude lists (.gitignore, .ignore, ty's, Ruff's), edited in place
  src/git.rs          Git's runs, one per operation the IDE uses, built here: paths after `--`, no optional locks
  src/herdr.rs        herdr-core's wire over an `hc connect` child: JSON-RPC calls and framed streams
  src/terminals.rs    The shells in herdr-core, labelled with their project, and which window shows each
  src/files.rs        Reads, writes and lists project files; refuses paths outside the project
  src/watcher.rs      One recursive watch per project root (notify, 200 ms debounce): `git-changed` / `files-changed`
                      events; notify drops an overflow silently, so the webview also refreshes on focus
  src/mcp_server.rs   The MCP server the shells' agents call (an endpoint per shell): project and notes tools answered
                      here, editor tools (open, highlight, tour) relayed to the project's window
  src/mcp_stdio.rs    `ide server mcp`: that server over stdio, for an agent whose MCP config expands no variables but
                      whose stdio servers inherit the shell's `IDE_MCP_*` (the Antigravity CLI, `agy`)
  src/agy.rs          agy's plugin, written to the app data folder and installed by `agy plugin install`: that stdio server,
                      and a hook (`ide server agy-hook`) that tells each user message the open file and selection when they
                      changed. Raise PLUGIN_VERSION when its files change: Settings then offers it again
  src/claude_code.rs  Claude Code's own IDE connection, a WebSocket on the MCP server's port: a `claude` in a shell finds it
                      by a lock file and the shell's environment, and is told its project's open file and selection
  src/notes.rs        A project's notes in the app data folder (`projects/<hex>.json`): snippets, bookmarks and each
                      agent shell's tasks, edited item by item by id under the file's lock; `notes-changed` after each
  src/project.rs      Project detection: the kind (Tauri app, Rust crate, Go service or workspace, Python CLI) from the manifests
cli/                  ide-cli: the `ide` command without Tauri: a terminal's (it starts the desktop app beside it), and all
                      a machine with no desktop needs (`ide server run`)
macros/               ide-macros: `#[command]` and `#[call]`, which make a function a webview command
desktop/              ide-desktop: the Tauri app on ide-core (bundled as `ide`, `mainBinaryName`)
  src/main.rs         Runs cli.rs's command; `desktop` launches application.rs
  src/application.rs  The Tauri app: tray, MCP server, single instance, updater, window events
  src/commands.rs     The desktop-only commands (pickers, updater), added to core's `Commands`; `dispatch`
  src/tray.rs         Tray icon, panel, project windows (`NativeWindows`, core's `Pages`), placements
  src/dialog.rs       Native file dialogs, on the main thread (rfd's async one, on its own thread, crashed the IDE)
  src/updater.rs      Checks, downloads and installs updates from the lane
  tauri.conf.json     Window, CSP, bundle config; tauri.<os>.conf.json over it
  installer-hooks.nsh  The Windows installer's own steps: the `ide` command and PATH
  capabilities/       Webview permissions
  icons/              Generated by `npm run tauri icon <1024px.png>`
```

## Prerequisites

- Node + npm, Rust (stable) with the MSVC toolchain and WebView2 (Windows).

## Develop

```
npm ci
npm run app          # Vite on :1420 + the native window, as com.netanelrevah.ide.dev (tauri.dev.conf.json)
npm run app:restore  # the same, reopening the windows open when it last ran (an update's --restore-session)
npm run build        # tsc --noEmit && vite build  ← must pass before pushing
npm run format       # Biome rewrites the TS to the house format (biome.json)
npm run check        # Biome: fails on unformatted code or a lint error
npm run lint         # Biome's lint findings only; add '--' --reporter=summary for counts per rule
npm test             # src/*.test.ts with Node's built-in runner (pure modules only: no Tauri, no DOM)
npm run test:ui      # tests/ui: Playwright in Edge on the Vite dev server, Rust mocked (tests/ui/mock-tauri.ts)
npm run test:server  # tests/server: Playwright on `ide server run --port --data`, the real Rust (shells, git, the
                     # watcher), with its own port, app data, herdr-core session and target directory; CI runs it on
                     # each OS and in a bare ubuntu:22.04 (no GTK, WebKit or Xvfb). Linux-only tests skip elsewhere.
npm run screenshots '--' <folder>  # the mocked window at the four sizes the views are made for (2K and FHD, full and
                     # split), once with the editor and once with the files tree open: editor-*.png and files-*.png
                     # in the folder (.scratch/... stays out of git)
npm run server       # `ide server run` from source: browser tabs on http://127.0.0.1:47310
```

`npm run app` runs under its own identifier, so it shares nothing with the installed IDE: its own app data (recents,
placements), WebView profile and single-instance lock. Both run at once; the dev one starts with no
recents. Plain `npm run tauri dev` would run as the installed app and clash with it.

A UI test sets a `Scenario` (the window's projects, files, recents, each run's stdout / stderr) and reads `window.calls` for what the UI asked
Rust; `window.emit` stands in for Rust's events. A command the mock doesn't answer resolves to undefined: add a
case to `tests/ui/mock-tauri.ts` when a test needs one. The Rust side (window registry, `open`) is `cargo test`'s.

## Install / update

The installed IDE updates itself from GitHub releases (`desktop/src/updater.rs`), in the lane picked on the tray's
Settings page. `.github/workflows/release.yml` publishes them:

- **canary**: every master push, `<package.json version>-canary.<unix time>`; only the newest is kept.
  `gh workflow run release.yml` publishes one with a macOS build too; the next master push replaces it, or cancels it
  while it still builds.
- **beta**: a `v0.2.0-beta.N` tag. **stable**: a `v0.2.0` tag, always with a macOS build.

`package.json`'s version (tauri.conf.json reads it) is the *next* one: after a stable tag,
`npm version minor --no-git-tag-version` on master. Semver orders `0.2.0-beta.1 < 0.2.0-canary.57 < 0.2.0`, so each lane
passes the one below it.

The IDE checks at startup and every 6 hours, downloads silently, and the panel offers "Restart to update". On Windows
the setup runs `/S /UPDATE /R`: a per-user install into `%LOCALAPPDATA%\ide`, no admin. It replaces only the install's two
exes (a dev IDE, herdr-core and a running `ide server run` live on) and starts it with `--restore-session`, which brings back the same windows, tabs and
stacking; the shells survive in herdr-core. The first install runs a setup by hand. `ide self update [--lane <lane>]`
(`core/src/self_update.rs`) looks in the terminal and asks `[y/N]` (`--yes` doesn't, `--check` only looks), then has the
app download and install at once, without the panel's "Restart to update": it starts the app with the hidden `--approved`.

The updater checks every download against `plugins.updater.pubkey` (tauri.conf.json). CI signs with the repo secrets
`TAURI_SIGNING_PRIVATE_KEY` / `_PASSWORD`, and a local `npm run release` needs them in the environment too. The repo's
immutable releases setting stays off: the lanes overwrite their latest.json. A dev build (`npm run app`) never checks.

To update the installed IDE from the working tree, without a push: set `folder = 'C:/ide-releases'` under `[updates]` in
the user config, and run `npm run local-release`. It signs with `TAURI_SIGNING_PRIVATE_KEY` (the key or its path),
else `~/.tauri/ide.key`, and builds the checkout as `<package.json version>-canary.<unix time>.local` into that folder,
with a latest.json naming the bundle by a file URL. The folder has no default: its latest.json's version isn't signed,
so a folder every IDE read could hold back its updates. With a folder set, the IDE reads it next to its lane, at the
usual times or the tray's "Check for updates", and takes the newer: both carry their build time, so the later of a
local build and a canary wins. An IDE older than the folder setting needs the first one installed by hand: the
folder's `ide-setup.exe`.

### The `ide` command on Windows

A GUI program can't print to its terminal or be waited for, so `ide` there is ide-cli, a console program: the install's
`bin\ide.exe`, `bin` on the user's PATH; the app is `ide.exe` above it. `tauri build` builds ide-cli into `target/cli`
(tauri.windows.conf.json: both binaries are `ide.exe`), and `installer-hooks.nsh` installs it. The command edits PATH
itself (`ide self add-to-path` / `remove-from-path`, hidden), as NSIS would cut one longer than 1024 characters.

### Linux

`scripts/pack-linux.sh` packs `target/release/bundle/linux/ide-<version>-linux-<arch>.tar.gz` after `npm run build`:
`bin/ide` (command and server, glibc only), `libexec/ide` (the desktop app, needs WebKitGTK), the launcher entry and its
icon. It builds against the running system's glibc, so pack on the oldest one supported (Ubuntu 22.04).
`site/install.sh` unpacks it into `~/.local/ide.app` and links `~/.local/bin/ide`; `IDE_TARBALL=<file>` takes a local
one, `IDE_LANE` a lane. `ide desktop install-launcher` adds the launcher entry, `ide self uninstall` removes all of it
and asks about the app data.

`release.yml`'s `linux` job packs it on Ubuntu 22.04 (x86_64 and aarch64) and signs it with the updater's key; `lanes`
uploads both and adds them to latest.json as `linux-<arch>`, by the URL `install.sh` finds them with. `site.yml` publishes
`install.sh`. Tauri updates only an AppImage on Linux, so the app doesn't update itself there: `ide self update` does
(needs `curl` and `tar`), refusing a tarball whose signature isn't ours or names another version. It then starts the new
app with `--approved`: single-instance hands that to a running app, which closes and lets the new one take its place;
where none runs it exits. Without a display (a server, a container) it isn't started.

## Config

The user config is `~/.config/ide/config.toml` on every OS (`$XDG_CONFIG_HOME` wins), like git's
`~/.config/git/config`; a project's `.ide/config.toml` will layer over it. An unknown key is an error, logged where the
setting is read. App state (the update lane, saved sessions) stays in the app data folder.

## Terminals

Shells run in herdr-core (`hc`, a prerequisite: on PATH or `%LOCALAPPDATA%\Programs\herdr-core\hc.exe`), so quitting,
crashing or rebuilding the IDE detaches them; the project reattaches when it opens again. The installed and the dev
IDE share the user's core and config with the herdr app, but each IDE shell carries the label `ide.cwd=<project>` and
no `herdr.space`, so the app hides them and the IDE lists only its own; which window shows one is kept in the IDE
process. A core restart (the tray's Restart core and Update core, `hc update`) keeps the shells running: the connection
drops, comes back, and every shown tab reattaches; after 5 minutes of failed tries Rust gives up, and the tabs offer
Reconnect (`reconnect_terminals`), which tries for 5 minutes again. Shells start with `keep: true`, so a shell lost
with its holder (or a machine restart) gets a fresh one in its last folder and the tab reattaches on `restarted`. Only
an exit, a shell tab's × or the tray's Kill end a tab. Stopping the core is hc's business (`hc server stop`), as it ends
the herdr app's terminals too. A shell several IDEs (or `hc attach`) show has the size of the one used last: typed in,
focused or resized. The others draw at that size, cut or with room left, until they're focused. Rust tests run
their own core (`HC_SESSION=ide-test-…`), never the user's.

## Adding / bumping dependencies

```
npm install --before=<today-14d> <pkg>@<range>          # 14-day cooldown, exact pin
cargo update -p <crate> --precise <x.y.z>
```

Then audit:

```
npm run audit                                     # npm audit + npm audit signatures
cargo audit                                       # RustSec; also query OSV.dev with the lockfile (adds GHSA)
```

Known, accepted advisories (all fixed only by upstream bumps):

- `glib 0.18` RUSTSEC-2024-0429, `proc-macro-error` RUSTSEC-2024-0370 — Linux-only
  GTK stack pulled by Tauri, not built on Windows.
- `zvariant`, `zvariant_derive`, `zbus_names` RUSTSEC-2026-0370/0371/0372 — unmaintained
  because merged into zbus 6; Linux-only D-Bus stack of `tauri-plugin-single-instance`.
- `block-buffer 0.10` GHSA-qwgh-2vcv-g2f7 — fix only in 0.12 (incompatible), needs
  upstream hashing crates to move.

Licenses: `npm run build` ends with `npm run notices` (`scripts/third-party-notices.ts`), which copies the license
files of every shipped npm package and linked crate into `dist/third-party-notices.txt`; the app embeds it and Settings
shows it. A crate under a license missing from `deny.toml`'s allow list fails the audit; one with copyleft
terms (mermaid's elkjs is EPL-2.0) needs a look before it ships.

## Design system

All in the repo, nothing on the web. Tokens: `src/tokens.css`. Rules:
`.research/design-summary.md` §Visual system. To look at it: `npm run app`
(or `npx vite`), then open http://localhost:1420/design.html — it shows every token
and the real components in their states. When you build or change a component, add
it to `src/design/design.tsx`.

## Before pushing

1. `npm run check`, `npm run build`, `npm test`, `npm run test:ui`, `cargo fmt --all --check`,
   `cargo clippy --locked --workspace --all-targets -- --deny warnings` and `cargo test --locked --workspace` are green.
2. `npm run audit` is clean; Cargo advisories reviewed.
3. No throwaway scripts or `.md` notes in the repo (use `.scratch/`).

CI (`.github/workflows/ci.yml`) runs step 1 on every master push and PR, the Rust half on Linux, Windows and macOS
(macOS skips PRs while the repo is private). `audit.yml` runs `npm run audit` and
`cargo deny check advisories sources licenses` (`deny.toml`) on changes and weekly. Master requires `ci-ok` and the
audit's `npm` and `cargo`: a new advisory blocks every PR until one fixes or excepts it. Actions are pinned to
commits; Dependabot (`.github/dependabot.yml`) bumps them and the packages, 14 days after a release.

## Releasing

Bump `version` in `package.json`, push, then tag `v<version>` and push the tag: `release.yml` publishes the
Windows installer, the macOS app/dmg (not notarized; not for a beta) and the Linux tarballs as a GitHub Release.
