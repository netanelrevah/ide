// Editor commands: pick a file of the project, read it, list a folder, write it; the git-ignored folders searched. `root` must be one of the calling
// window's projects: the files module keeps paths inside it, this keeps it one of the window's.
use crate::{dialog, files, tray};
use std::path::Path;
use tauri::{State, WebviewWindow};

/// Native file picker starting in the project, parented to its window. Cancel gives `None`.
#[tauri::command]
pub async fn pick_file(window: WebviewWindow, root: String) -> Option<String> {
    let file = dialog::pick_path(&window, move |dialog| dialog.set_directory(&root).pick_file()).await?;
    Some(file.display().to_string())
}

#[tauri::command(async)]
pub fn read_file(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    root: String,
    path: String,
) -> Result<String, String> {
    windows.check_project(window.label(), &root)?;
    files::read(Path::new(&root), Path::new(&path)).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command(async)]
pub fn delete_file(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    root: String,
    path: String,
) -> Result<(), String> {
    windows.check_project(window.label(), &root)?;
    files::delete(Path::new(&root), Path::new(&path)).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command(async)]
pub fn missing_files(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    root: String,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    windows.check_project(window.label(), &root)?;
    Ok(files::missing(Path::new(&root), paths))
}

#[tauri::command(async)]
pub fn list_dir(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    root: String,
    path: String,
) -> Result<Vec<(String, bool, u64)>, String> {
    windows.check_project(window.label(), &root)?;
    files::list(Path::new(&root), Path::new(&path)).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command(async)]
pub fn searched_folders(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    root: String,
) -> Result<Vec<String>, String> {
    windows.check_project(window.label(), &root)?;
    Ok(files::searched(Path::new(&root)))
}

#[tauri::command(async)]
pub fn set_searched(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    root: String,
    folder: String,
    searched: bool,
) -> Result<(), String> {
    windows.check_project(window.label(), &root)?;
    files::set_searched(Path::new(&root), &folder, searched).map_err(|e| format!("{folder}: {e}"))
}

#[tauri::command(async)]
pub fn write_file(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    root: String,
    path: String,
    text: String,
    expected: Option<String>,
) -> Result<(), String> {
    windows.check_project(window.label(), &root)?;
    files::write(Path::new(&root), Path::new(&path), &text, expected.as_deref()).map_err(|e| format!("{path}: {e}"))
}
