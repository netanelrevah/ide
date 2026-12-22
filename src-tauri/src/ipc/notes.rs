// The project's notes (notes.rs) as its window reads and edits them, and a bookmark's URL opened in the browser.
use super::caller::Caller;
use super::commands::Commands;
use crate::notes::{Edit, Item, Notes, check_url};
use serde::Deserialize;
use std::sync::Arc;
use tauri::Manager;

pub fn add(commands: Commands) -> Commands {
    commands
        .add("read_notes", read_notes)
        .add("edit_notes", edit_notes)
        .add("forget_notes", forget_notes)
        .add("open_url", open_url)
}

/// The notes list `list` (a shell's tasks, the project's bookmarks…) of `project`.
#[derive(Deserialize)]
struct List {
    project: String,
    list: String,
}

fn read_notes(caller: Caller, List { project, list }: List) -> Result<Vec<Item>, String> {
    caller.check_project(&project)?;
    caller.app.state::<Arc<Notes>>().read(&project, &list)
}

#[derive(Deserialize)]
struct Editing {
    project: String,
    list: String,
    edit: Edit,
}

/// Gives the list after the edit; every window holding the project hears `notes-changed`.
fn edit_notes(caller: Caller, Editing { project, list, edit }: Editing) -> Result<Vec<Item>, String> {
    caller.check_project(&project)?;
    caller.app.state::<Arc<Notes>>().edit(&project, &list, edit)
}

/// A closed shell's tasks.
fn forget_notes(caller: Caller, List { project, list }: List) -> Result<(), String> {
    caller.check_project(&project)?;
    caller.app.state::<Arc<Notes>>().forget(&project, &list)
}

#[cfg(windows)]
const OPEN_URL: &[&str] = &["rundll32", "url.dll,FileProtocolHandler"];
#[cfg(target_os = "macos")]
const OPEN_URL: &[&str] = &["open"];
#[cfg(not(any(windows, target_os = "macos")))]
const OPEN_URL: &[&str] = &["xdg-open"];

#[derive(Deserialize)]
struct Url {
    url: String,
}

fn open_url(_: Caller, Url { url }: Url) -> Result<(), String> {
    check_url(&url)?;
    std::process::Command::new(OPEN_URL[0])
        .args(&OPEN_URL[1..])
        .arg(&url)
        .spawn()
        .map(drop)
        .map_err(|e| format!("{url}: {e}"))
}
