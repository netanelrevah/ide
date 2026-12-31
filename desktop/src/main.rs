// Hide the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod application;
mod commands;
mod dialog;
mod tray;
mod updater;

use clap::Parser;

fn main() {
    #[cfg(target_os = "macos")]
    {
        use ide_core::runner;
        if std::env::args().nth(1).as_deref() == Some(runner::DUMP_ENVIRONMENT) {
            return runner::dump_environment();
        }
        runner::adopt_login_environment();
    }
    ide_core::cli::Cli::parse().run(|_| application::Desktop::run())
}
