<p align="center"><img src="site/icon.svg" width="96" alt=""></p>

<h1 align="center">IDE</h1>

<p align="center">An IDE where the code never moves. A fixed 120-column editor, the terminal beside it, git and the shells
at the side, so you rely on where things are instead of finding them again.</p>

<p align="center"><a href="https://netanelrevah.github.io/ide/">Website</a> ·
<a href="#install">Download</a> · <a href="CONTRIBUTING.md">Contributing</a></p>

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
- **Claude Code sees your editor.** In the IDE's shells it can read your open file and selection, point at lines in the
  editor instead of quoting them, and keep its task list beside the shell. Add it once, in the tray panel's Settings.
- **Antigravity CLI too.** An `agy` in the IDE's shells gets the same: your open file, the editor tools, a task list.
- **Review the agent's work.** Comment on lines of a file or a diff, or select code, and send it to the agent's prompt.
- **In a browser too.** `ide server run` serves the IDE to browser tabs, from a Linux machine or a container.
- **Lives in the tray**, with a window per project, CodeMirror, language servers and silent updates.

## Install

Shells run in [herdr-core](https://github.com/herdrdev/herdr-core); install `hc` first.

There is no stable release yet, only canary builds, one for every change. Download yours from
[the releases](../../releases):

- **Windows**: `ide_<version>_x64-setup.exe`.
- **macOS** (Apple silicon): from the first stable release, `ide_<version>_aarch64.dmg`; until then,
  [build it](#build-from-source). The app isn't notarized, so macOS blocks its first launch. After copying it to
  Applications, run `xattr -dr com.apple.quarantine /Applications/ide.app`.
- **Linux** (x86_64 and aarch64): `curl -fsSL https://netanelrevah.github.io/ide/install.sh | IDE_LANE=canary sh`. Then
  `ide server run` for a browser, or `ide desktop install-launcher` and `ide desktop run` for the desktop app, which
  needs WebKitGTK.

To keep getting canary builds, pick "Canary updates" in the tray panel's Settings; on Linux run
`ide self update --lane canary`.

## Command line

Windows' installer puts `ide` on your PATH, Linux's in `~/.local/bin`; on macOS it isn't on PATH yet.
`ide <group> --help` lists a group's commands and options.

```sh
ide .                                     # open this folder as a project
ide desktop open-file notes.md:12         # edit one file in a small window of its own, at line 12
ide desktop run                           # start the app, or show the running one's panel

ide server run                            # serve browser tabs; open the URL it prints
ide server run --port 8080                # on a port of your choice (47310 by default)

ide self version
ide self update                           # look for a newer version, and ask before updating
ide self update --check                   # only look
ide self update --yes                     # don't ask, for scripts
ide self update --lane canary             # switch lanes: stable, beta or canary
ide self uninstall                        # Linux only
```

The server listens on this machine only. To use one running elsewhere, forward its port, then open the URL it prints:

```sh
ssh -L 47310:127.0.0.1:47310 you@server
```

In a container, run it with `--listen 0.0.0.0` and publish the port. Its URL holds the sign-in token and gives access to
your shells, so don't share it or put the port on an open network.

## Build from source

Prerequisites: [Node.js](https://nodejs.org) 24, [Rust](https://rustup.rs), Tauri's
[system dependencies](https://tauri.app/start/prerequisites/), and `hc`.

```sh
npm ci
npm run app       # a dev window
npm run release   # installers under target/release/bundle
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout, conventions and checks.

## License

[MIT](LICENSE) · Built with [Tauri](https://tauri.app) and [Preact](https://preactjs.com)
