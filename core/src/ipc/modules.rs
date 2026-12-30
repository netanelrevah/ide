// The file tree's module toggles, private to this machine, and its rows' excludes, in the project's own files.
use super::caller::Caller;
use super::commands::Commands;
use crate::excludes::{self, Exclude, List};
use crate::modules::{Checkout, Kind, Workspace};
use serde::Deserialize;
use std::path::Path;

pub fn add(commands: Commands) -> Commands {
    commands
        .add("workspaces", workspaces)
        .add("set_active_modules", set_active_modules)
        .add("excludes", read_excludes)
        .add("set_excluded", set_excluded)
}

#[derive(Deserialize)]
struct Root {
    root: String,
}

fn workspaces(caller: Caller, Root { root }: Root) -> Result<Vec<Workspace>, String> {
    caller.check_project(&root)?;
    caller.app.modules.workspaces(&Checkout::new(root))
}

#[derive(Deserialize)]
struct Active {
    root: String,
    kind: Kind,
    modules: Option<Vec<String>>,
}

/// For the project and its worktrees: every page hears `modules-changed`. Searches follow at once; a language server at
/// its next start. `modules` none: all.
fn set_active_modules(caller: Caller, Active { root, kind, modules }: Active) -> Result<(), String> {
    caller.check_project(&root)?;
    caller.app.modules.set_active(&Checkout::new(root), kind, modules)?;
    caller.app.file_lists.forget_all();
    caller.app.notify(None, "modules-changed", ());
    Ok(())
}

#[derive(Deserialize)]
struct Row {
    root: String,
    path: String,
}

fn read_excludes(caller: Caller, Row { root, path }: Row) -> Result<Vec<Exclude>, String> {
    caller.check_project(&root)?;
    excludes::read_excludes(Path::new(&root), &path).map_err(|e| format!("{path}: {e}"))
}

#[derive(Deserialize)]
struct Excluded {
    root: String,
    path: String,
    list: List,
    excluded: bool,
}

fn set_excluded(
    caller: Caller,
    Excluded {
        root,
        path,
        list,
        excluded,
    }: Excluded,
) -> Result<(), String> {
    caller.check_project(&root)?;
    excludes::set_excluded(Path::new(&root), &path, list, excluded).map_err(|e| format!("{path}: {e}"))?;
    caller.app.file_lists.forget(&root);
    Ok(())
}
