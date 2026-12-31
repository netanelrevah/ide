// The project's notes (notes.rs) as its window reads and edits them, and a bookmark's URL opened in the browser. `list`
// is one of the project's lists: a shell's tasks, the project's bookmarks…
use super::caller::Caller;
use crate::notes::{Edit, Item, check_url};
use ide_macros::command;

#[command]
fn read_notes(caller: Caller, #[project] project: String, list: String) -> Result<Vec<Item>, String> {
    caller.app.notes.read(&project, &list)
}

/// Gives the list after the edit; every window holding the project hears `notes-changed`.
#[command]
fn edit_notes(caller: Caller, #[project] project: String, list: String, edit: Edit) -> Result<Vec<Item>, String> {
    caller.app.notes.edit(&project, &list, edit)
}

/// A closed shell's tasks.
#[command]
fn forget_notes(caller: Caller, #[project] project: String, list: String) -> Result<(), String> {
    caller.app.notes.forget(&project, &list)
}

#[cfg(windows)]
const OPEN_URL: &[&str] = &["rundll32", "url.dll,FileProtocolHandler"];
#[cfg(target_os = "macos")]
const OPEN_URL: &[&str] = &["open"];
#[cfg(not(any(windows, target_os = "macos")))]
const OPEN_URL: &[&str] = &["xdg-open"];

#[command]
pub fn open_url(url: String) -> Result<(), String> {
    check_url(&url)?;
    std::process::Command::new(OPEN_URL[0])
        .args(&OPEN_URL[1..])
        .arg(&url)
        .spawn()
        .map(drop)
        .map_err(|e| format!("{url}: {e}"))
}
