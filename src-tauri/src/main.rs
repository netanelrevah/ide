// Hide the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod application;
mod cli;
mod config;
mod dialog;
mod files;
mod git;
mod git_config;
mod herdr;
mod ipc;
mod language_servers;
mod mcp_server;
mod notes;
mod project;
mod runner;
mod search;
mod shell_integration;
mod terminals;
mod tray;
mod updater;
mod watcher;
mod webapp_server;

use clap::Parser;

fn main() {
    #[cfg(target_os = "macos")]
    {
        if std::env::args().nth(1).as_deref() == Some(runner::DUMP_ENVIRONMENT) {
            return runner::dump_environment();
        }
        runner::adopt_login_environment();
    }
    cli::Cli::parse().run()
}
