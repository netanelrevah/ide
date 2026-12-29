// `ide` without Tauri: `ide server run` in-process; `ide desktop …` and `ide <path>` start the desktop app beside it.
use clap::Parser;
use std::env::consts::EXE_SUFFIX;
use std::path::PathBuf;
use std::process::{Command, Stdio};

fn main() {
    // Found first: Linux's `ide self update` swaps this binary's folder before starting the new app from the same path.
    let desktop = find_desktop();
    ide_core::cli::Cli::parse().run(|added| start_desktop(desktop, added))
}

/// Starts the desktop app with this launch's arguments and `added` ones and returns, the console free: it doesn't wait
/// or share stdio.
fn start_desktop(desktop: Option<PathBuf>, added: &[&str]) {
    let Some(desktop) = desktop else {
        eprintln!("ide: the desktop app isn't installed");
        std::process::exit(1)
    };
    let mut command = Command::new(desktop);
    command
        .args(std::env::args_os().skip(1))
        .args(added)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x8;
        command.creation_flags(DETACHED_PROCESS);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    if let Err(e) = command.spawn() {
        eprintln!("ide: starting the desktop app: {e}");
        std::process::exit(1)
    }
}

/// The desktop app relative to this binary, links resolved: a dev build's `ide-desktop` beside it, Windows'
/// `<install>\ide.exe` above `bin\`, Linux's `libexec/ide` beside `bin/`, macOS's `MacOS/ide` beside `MacOS/cli`.
fn find_desktop() -> Option<PathBuf> {
    let this = std::env::current_exe().ok()?.canonicalize().ok()?;
    let folder = this.parent()?;
    [
        folder.join(format!("ide-desktop{EXE_SUFFIX}")),
        folder.join(format!("../ide{EXE_SUFFIX}")),
        folder.join("../libexec/ide"),
        folder.join("ide"),
    ]
    .into_iter()
    .find(|candidate| candidate.is_file() && candidate.canonicalize().ok().as_ref() != Some(&this))
}
