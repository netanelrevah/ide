// Editor commands: read a file of the project, list a folder, write it; the git-ignored folders searched. `root` is one
// of the calling window's projects, and its `ProjectFiles` keeps paths inside it.
use crate::files::ProjectFiles;
use ide_macros::command;
use std::convert::Infallible;

#[command]
fn read_file(#[project] root: String, path: String) -> Result<String, String> {
    ProjectFiles::new(root).read(&path).map_err(|e| format!("{path}: {e}"))
}

#[command]
fn delete_file(#[project] root: String, path: String) -> Result<(), String> {
    ProjectFiles::new(root)
        .delete(&path)
        .map_err(|e| format!("{path}: {e}"))
}

#[command]
fn create_path(#[project] root: String, path: String, folder: bool) -> Result<(), String> {
    ProjectFiles::new(root)
        .create(&path, folder)
        .map_err(|e| format!("{path}: {e}"))
}

#[command]
fn rename_path(#[project] root: String, from: String, to: String) -> Result<(), String> {
    ProjectFiles::new(root)
        .rename(&from, &to)
        .map_err(|e| format!("{to}: {e}"))
}

#[command]
fn missing_files(#[project] root: String, paths: Vec<String>) -> Result<Vec<String>, Infallible> {
    Ok(ProjectFiles::new(root).find_missing(paths))
}

#[command]
fn list_dir(#[project] root: String, path: String) -> Result<Vec<(String, bool, u64)>, String> {
    ProjectFiles::new(root).list(&path).map_err(|e| format!("{path}: {e}"))
}

#[command]
fn searched_folders(#[project] root: String) -> Result<Vec<String>, Infallible> {
    Ok(ProjectFiles::new(root).list_searched())
}

#[command]
fn set_searched(#[project] root: String, folder: String, searched: bool) -> Result<(), String> {
    ProjectFiles::new(root)
        .set_searched(&folder, searched)
        .map_err(|e| format!("{folder}: {e}"))
}

#[command]
fn write_file(#[project] root: String, path: String, text: String, expected: Option<String>) -> Result<(), String> {
    ProjectFiles::new(root)
        .write(&path, &text, expected.as_deref())
        .map_err(|e| format!("{path}: {e}"))
}
