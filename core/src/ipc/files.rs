// Editor commands: read a file of the project, list a folder, write it; the git-ignored folders searched. `root` must be
// one of the calling window's projects: `open_project_files` checks it, and what it returns keeps paths inside it.
use super::caller::Caller;
use super::commands::Commands;
use serde::Deserialize;

pub fn add(commands: Commands) -> Commands {
    commands
        .add("read_file", read_file)
        .add("delete_file", delete_file)
        .add("create_path", create_path)
        .add("rename_path", rename_path)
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

fn read_file(caller: Caller, File { root, path }: File) -> Result<String, String> {
    let files = caller.open_project_files(&root)?;
    files.read(&path).map_err(|e| format!("{path}: {e}"))
}

fn delete_file(caller: Caller, File { root, path }: File) -> Result<(), String> {
    let files = caller.open_project_files(&root)?;
    files.delete(&path).map_err(|e| format!("{path}: {e}"))
}

#[derive(Deserialize)]
struct Create {
    root: String,
    path: String,
    folder: bool,
}

fn create_path(caller: Caller, Create { root, path, folder }: Create) -> Result<(), String> {
    let files = caller.open_project_files(&root)?;
    files.create(&path, folder).map_err(|e| format!("{path}: {e}"))
}

#[derive(Deserialize)]
struct Rename {
    root: String,
    from: String,
    to: String,
}

fn rename_path(caller: Caller, Rename { root, from, to }: Rename) -> Result<(), String> {
    let files = caller.open_project_files(&root)?;
    files.rename(&from, &to).map_err(|e| format!("{to}: {e}"))
}

#[derive(Deserialize)]
struct Files {
    root: String,
    paths: Vec<String>,
}

fn missing_files(caller: Caller, Files { root, paths }: Files) -> Result<Vec<String>, String> {
    Ok(caller.open_project_files(&root)?.find_missing(paths))
}

fn list_dir(caller: Caller, File { root, path }: File) -> Result<Vec<(String, bool, u64)>, String> {
    let files = caller.open_project_files(&root)?;
    files.list(&path).map_err(|e| format!("{path}: {e}"))
}

fn searched_folders(caller: Caller, Root { root }: Root) -> Result<Vec<String>, String> {
    Ok(caller.open_project_files(&root)?.list_searched())
}

#[derive(Deserialize)]
struct Searched {
    root: String,
    folder: String,
    searched: bool,
}

fn set_searched(caller: Caller, Searched { root, folder, searched }: Searched) -> Result<(), String> {
    let files = caller.open_project_files(&root)?;
    files
        .set_searched(&folder, searched)
        .map_err(|e| format!("{folder}: {e}"))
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
    let files = caller.open_project_files(&root)?;
    files
        .write(&path, &text, expected.as_deref())
        .map_err(|e| format!("{path}: {e}"))
}
