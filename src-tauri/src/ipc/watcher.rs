// Watcher commands: the Context watches its project while it's mounted (see `crate::watcher`). Sync, so a watch and
// an unwatch run in the order sent. A watch is of one of the window's projects; an unwatch drops only the window's
// own watch, unchecked, since a closed tab's project has already left the window when its Context unmounts.
use crate::tray;
use crate::watcher::Watchers;
use tauri::{AppHandle, State, WebviewWindow};

#[tauri::command]
pub fn watch(
    app: AppHandle,
    window: WebviewWindow,
    windows: State<tray::Windows>,
    watchers: State<Watchers>,
    cwd: String,
) -> Result<(), String> {
    windows.check_project(window.label(), &cwd)?;
    watchers.watch(app, window.label(), cwd).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn unwatch(window: WebviewWindow, watchers: State<Watchers>, cwd: String) {
    watchers.unwatch(window.label(), &cwd)
}
