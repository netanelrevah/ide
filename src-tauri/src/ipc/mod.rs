// IPC: every command the webview can invoke, one file per module, each adding its own to the `Commands` registry. An
// inline command runs on the main thread and one stuck there stalls them all, so commands are spawned unless order
// matters.
mod caller;
mod commands;
mod files;
mod git;
mod language_servers;
mod mcp;
mod notes;
mod projects;
mod runner;
mod search;
mod updater;
mod watcher;

pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    let commands = [
        files::add,
        projects::add,
        runner::add,
        search::add,
        git::add,
        watcher::add,
        language_servers::add,
        notes::add,
        mcp::add,
        updater::add,
    ]
    .into_iter()
    .fold(commands::Commands::default(), |commands, add| add(commands));
    move |invoke| commands.dispatch(invoke).is_none()
}
