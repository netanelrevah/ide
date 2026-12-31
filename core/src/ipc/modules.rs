// The file tree's module toggles, private to this machine, and its rows' excludes, in the project's own files.
use super::caller::Caller;
use crate::excludes::{self, Exclude, List};
use crate::modules::{Checkout, Kind, Workspace};
use ide_macros::command;
use std::path::Path;

#[command]
fn workspaces(caller: Caller, #[project] root: String) -> Result<Vec<Workspace>, String> {
    caller.app.modules.workspaces(&Checkout::new(root))
}

/// For the project and its worktrees: every page hears `modules-changed`. Searches follow at once; a language server at
/// its next start. `modules` none: all.
#[command]
fn set_active_modules(
    caller: Caller,
    #[project] root: String,
    kind: Kind,
    modules: Option<Vec<String>>,
) -> Result<(), String> {
    caller.app.modules.set_active(&Checkout::new(root), kind, modules)?;
    caller.app.file_lists.forget_all();
    caller.app.notify(None, "modules-changed", ());
    Ok(())
}

#[command]
fn excludes(#[project] root: String, path: String) -> Result<Vec<Exclude>, String> {
    excludes::read_excludes(Path::new(&root), &path).map_err(|e| format!("{path}: {e}"))
}

#[command]
fn set_excluded(
    caller: Caller,
    #[project] root: String,
    path: String,
    list: List,
    excluded: bool,
) -> Result<(), String> {
    excludes::set_excluded(Path::new(&root), &path, list, excluded).map_err(|e| format!("{path}: {e}"))?;
    caller.app.file_lists.forget(&root);
    Ok(())
}
