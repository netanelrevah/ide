// The IDE without its front end: the app's states, the commands and what they run, and `ide server run`. The desktop
// app (Tauri) and the `ide` command build on it; nothing here depends on Tauri.

// The commands' attributes name this crate the same way in here and in the desktop app.
extern crate self as ide_core;

pub mod agy;
pub mod app;
mod checked_command;
pub mod claude_code;
pub mod cli;
pub mod config;
pub mod excludes;
pub mod file_to_open;
pub mod files;
pub mod git;
pub mod git_config;
pub mod github;
pub mod herdr;
pub mod ipc;
pub mod language_servers;
#[cfg(target_os = "linux")]
mod linux_install;
#[cfg(target_os = "linux")]
mod linux_update;
pub mod mcp_server;
pub mod mcp_stdio;
pub mod modules;
pub mod notes;
pub mod project;
pub mod runner;
pub mod search;
mod self_update;
pub mod shell_integration;
pub mod terminals;
pub mod update_lane;
pub mod watcher;
pub mod webapp_server;
pub mod windows;
#[cfg(windows)]
mod windows_path;

/// package.json's, or `IDE_VERSION` as the build was given it.
pub const VERSION: &str = env!("IDE_VERSION");
