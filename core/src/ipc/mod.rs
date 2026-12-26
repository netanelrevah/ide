// IPC: every command the webview can invoke, one file per module, each adding its own to the `Commands` registry. An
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
pub use commands::{Answer, Commands, Reply};
pub use notes::open_url;

/// Every command both front ends have, for Tauri's invoke handler and the webapp's sockets alike; the desktop app adds
/// its own.
pub fn commands() -> Commands {
    [
        files::add,
        projects::add,
        runner::add,
        search::add,
        modules::add,
        git::add,
        watcher::add,
        language_servers::add,
        notes::add,
        mcp::add,
        updater::add,
    ]
    .into_iter()
    .fold(Commands::default(), |commands, add| add(commands))
}
