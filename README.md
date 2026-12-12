<p align="center"><img src="site/icon.svg" width="96" alt=""></p>

<h1 align="center">IDE</h1>

<p align="center">An IDE where the code never moves. A fixed 120-column editor, the terminal beside it, git and the shells
at the side, so you rely on where things are instead of finding them again.</p>

<p align="center"><a href="https://netanelrevah.github.io/ide/">Website</a> ·
<a href="../../releases/latest">Download</a> · <a href="CONTRIBUTING.md">Contributing</a></p>

![The IDE with a Python project: git changes on the left, a terminal, and the editor](site/screenshot.png)

- **The code never moves.** The editor has one place and one size. Nothing you open pushes it, resizes it or covers it,
  and movement you didn't cause is treated as a bug.
- **120 columns, everywhere.** The editor and the terminal are measured in characters, not pixels. A wider window gives
  room to the panels beside them, never stretches them.
- **No editor tabs.** You move through the code by what you did: the git changes, your caret history and search.
- **Search is a command line.** Files, text and structure through fd, ripgrep and ast-grep. The command it runs is
  shown and editable, and Ctrl+Enter sends it to your shell.
- **Shells that outlive the app.** Terminals run in [herdr-core](https://github.com/herdrdev/herdr-core). Close,
  restart or update the IDE and they keep running.
- **One colour, one meaning.** Amber is your work, blue is computed or running, green passes and red is a problem.
- **Lives in the tray**, with a window per project, CodeMirror, language servers and silent updates.

## Install

Shells run in [herdr-core](https://github.com/herdrdev/herdr-core); install `hc` first.

Download the installer for your system from [the latest release](../../releases/latest):

- **Windows**: `ide_<version>_x64-setup.exe`.
- **macOS** (Apple silicon): `ide_<version>_aarch64.dmg`. The app isn't notarized, so macOS blocks its first launch.
  After copying it to Applications, run `xattr -dr com.apple.quarantine /Applications/ide.app`.

## Build from source

Prerequisites: [Node.js](https://nodejs.org) 24, [Rust](https://rustup.rs), Tauri's
[system dependencies](https://tauri.app/start/prerequisites/), and `hc`.

```sh
npm ci
npm run app       # a dev window
npm run release   # installers under src-tauri/target/release/bundle
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout, conventions and checks.

## License

[MIT](LICENSE) · Built with [Tauri](https://tauri.app) and [Preact](https://preactjs.com)
