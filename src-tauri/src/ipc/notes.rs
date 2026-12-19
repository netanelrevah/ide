// The project's notes (notes.rs) as its window reads and edits them, and a bookmark's URL opened in the browser.
use crate::notes::{Edit, Item, Notes, check_url};
use crate::tray;
use std::sync::Arc;
use tauri::{State, WebviewWindow};

#[tauri::command(async)]
pub fn read_notes(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    notes: State<Arc<Notes>>,
    project: String,
    list: String,
) -> Result<Vec<Item>, String> {
    windows.check_project(window.label(), &project)?;
    notes.read(&project, &list)
}

/// Gives the list after the edit; every window holding the project hears `notes-changed`.
#[tauri::command(async)]
pub fn edit_notes(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    notes: State<Arc<Notes>>,
    project: String,
    list: String,
    edit: Edit,
) -> Result<Vec<Item>, String> {
    windows.check_project(window.label(), &project)?;
    notes.edit(&project, &list, edit)
}

/// A closed shell's tasks.
#[tauri::command(async)]
pub fn forget_notes(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    notes: State<Arc<Notes>>,
    project: String,
    list: String,
) -> Result<(), String> {
    windows.check_project(window.label(), &project)?;
    notes.forget(&project, &list)
}

#[cfg(windows)]
const OPEN_URL: &[&str] = &["rundll32", "url.dll,FileProtocolHandler"];
#[cfg(target_os = "macos")]
const OPEN_URL: &[&str] = &["open"];
#[cfg(not(any(windows, target_os = "macos")))]
const OPEN_URL: &[&str] = &["xdg-open"];

#[tauri::command(async)]
pub fn open_url(url: String) -> Result<(), String> {
    check_url(&url)?;
    std::process::Command::new(OPEN_URL[0])
        .args(&OPEN_URL[1..])
        .arg(&url)
        .spawn()
        .map(drop)
        .map_err(|e| format!("{url}: {e}"))
}
