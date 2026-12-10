# IDE

A small desktop IDE that lives in the tray: a window per project with a CodeMirror editor, language servers, git, search,
and shells that outlive the app. Built with Tauri 2 (Rust) and Preact.

## Install

Shells run in [herdr-core](https://github.com/herdrdev/herdr-core); install `hc` first.

Download the installer for your system from [Releases](../../releases):

- **Windows**: `ide_<version>_x64-setup.exe`.
- **macOS** (Apple silicon): `ide_<version>_aarch64.dmg`. The app isn't notarized, so macOS blocks its first launch. After copying it to
  Applications, run `xattr -dr com.apple.quarantine /Applications/ide.app`.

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

[MIT](LICENSE)
