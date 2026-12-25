// `ide` without Tauri: `ide server run` in-process; the desktop app's subcommands aren't here yet.
use clap::Parser;

fn main() {
    ide_core::cli::Cli::parse().run(|| ide_core::cli::not_implemented_yet())
}
