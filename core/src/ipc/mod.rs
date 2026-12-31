// IPC: every command the webview can invoke, one file per module, each a function with `#[command]` or `#[call]`. An
// inline command runs on the main thread and one stuck there stalls them all, so commands are spawned unless order
// matters.
mod caller;
mod commands;
mod files;
mod git;
mod language_servers;
mod mcp;
mod modules;
mod notes;
mod projects;
mod runner;
mod search;
mod updater;
mod watcher;

pub use caller::{Body, CHANNEL_PREFIX, Caller, Channel, ChannelId};
pub use commands::{Answer, Commands, Registration, Reply};
pub use ide_macros::command;
pub use inventory;
pub use notes::open_url;

/// Every command both front ends have, for Tauri's invoke handler and the webapp's sockets alike; the desktop app adds
/// its own.
pub fn commands() -> Commands {
    Commands::default()
        .collect(env!("CARGO_PKG_NAME"))
        .add("plugin:app|version", updater::version)
}
