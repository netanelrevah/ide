// Editor commands: pick a file of the project, read it, list a folder, write it; the git-ignored folders searched. `root` must be one of the calling
// window's projects: the files module keeps paths inside it, this keeps it one of the window's.
use super::caller::Caller;
use super::commands::Commands;
use crate::{dialog, files};
use serde::Deserialize;
use std::convert::Infallible;
use std::path::Path;

pub fn add(commands: Commands) -> Commands {
    commands
        .add_async("pick_file", pick_file)
        .add("read_file", read_file)
        .add("delete_file", delete_file)
        .add("missing_files", missing_files)
        .add("list_dir", list_dir)
        .add("searched_folders", searched_folders)
        .add("set_searched", set_searched)
        .add("write_file", write_file)
}

#[derive(Deserialize)]
struct Root {
    root: String,
}

/// A file of project `root`, `path` relative to it.
#[derive(Deserialize)]
pub(super) struct File {
    pub root: String,
    pub path: String,
}

/// Native file picker starting in the project, parented to its window. Cancel gives `None`.
async fn pick_file(caller: Caller, Root { root }: Root) -> Result<Option<String>, Infallible> {
    let Some(window) = caller.window() else { return Ok(None) };
    let file = dialog::pick_path(&window, move |dialog| dialog.set_directory(&root).pick_file()).await;
    Ok(file.map(|file| file.display().to_string()))
}

fn read_file(caller: Caller, File { root, path }: File) -> Result<String, String> {
    caller.check_project(&root)?;
    files::read(Path::new(&root), Path::new(&path)).map_err(|e| format!("{path}: {e}"))
}

fn delete_file(caller: Caller, File { root, path }: File) -> Result<(), String> {
    caller.check_project(&root)?;
    files::delete(Path::new(&root), Path::new(&path)).map_err(|e| format!("{path}: {e}"))
}

#[derive(Deserialize)]
struct Files {
    root: String,
    paths: Vec<String>,
}

fn missing_files(caller: Caller, Files { root, paths }: Files) -> Result<Vec<String>, String> {
    caller.check_project(&root)?;
    Ok(files::missing(Path::new(&root), paths))
}

fn list_dir(caller: Caller, File { root, path }: File) -> Result<Vec<(String, bool, u64)>, String> {
    caller.check_project(&root)?;
    files::list(Path::new(&root), Path::new(&path)).map_err(|e| format!("{path}: {e}"))
}

fn searched_folders(caller: Caller, Root { root }: Root) -> Result<Vec<String>, String> {
    caller.check_project(&root)?;
    Ok(files::searched(Path::new(&root)))
}

#[derive(Deserialize)]
struct Searched {
    root: String,
    folder: String,
    searched: bool,
}

fn set_searched(caller: Caller, Searched { root, folder, searched }: Searched) -> Result<(), String> {
    caller.check_project(&root)?;
    files::set_searched(Path::new(&root), &folder, searched).map_err(|e| format!("{folder}: {e}"))
}

#[derive(Deserialize)]
struct Write {
    root: String,
    path: String,
    text: String,
    expected: Option<String>,
}

fn write_file(
    caller: Caller,
    Write {
        root,
        path,
        text,
        expected,
    }: Write,
) -> Result<(), String> {
    caller.check_project(&root)?;
    files::write(Path::new(&root), Path::new(&path), &text, expected.as_deref()).map_err(|e| format!("{path}: {e}"))
}
