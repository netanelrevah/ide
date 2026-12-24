// Hide the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
use std::sync::Arc;
use tauri::{AppHandle, Manager};

/// On quit, and before the updater's installer, whose `process::exit` skips `RunEvent::Exit`.
pub fn stop_children(app: &AppHandle) {
    app.state::<runner::Runs>().kill_all();
    app.state::<language_servers::LanguageServers>().kill_all();
}

/// A closed window or tab. Its shells live on in herdr-core until its projects open again.
pub fn forget_window(app: &AppHandle, label: &str) {
    app.state::<tray::Windows>().edit(app, |windows| windows.remove(label));
    app.state::<Arc<terminals::Terminals>>().detach(label, None);
    app.state::<language_servers::LanguageServers>().stop_window(label);
}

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
