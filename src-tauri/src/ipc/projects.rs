// Project commands: open a project, manage the recent projects list (tray panel); detect a project's kind.
use crate::language_servers::LanguageServers;
use crate::terminals::Terminals;
use crate::{dialog, files, project, tray};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State, WebviewWindow};

/// Native folder picker, parented to the calling window; a project window gets the project as a new tab.
/// Cancel is not an error.
// Async: creating a window from a sync command deadlocks on Windows.
#[tauri::command]
pub async fn pick_project(app: AppHandle, window: WebviewWindow) -> tauri::Result<()> {
    match dialog::pick_path(&window, |dialog| dialog.pick_folder()).await {
        Some(dir) => tray::open(&app, &dir, Some(&window)).map(drop),
        None => Ok(()),
    }
}

/// From the panel or with `new_window`: a new window; from a project window's "+": a new tab there. `path` is a
/// recents line, so it may be a window's projects, opened together.
#[tauri::command]
pub async fn open_project(app: AppHandle, window: WebviewWindow, path: String, new_window: bool) -> tauri::Result<()> {
    tray::open_recent_line(&app, &path, Some(&window).filter(|_| !new_window))
}

/// A closed tab: the calling window no longer holds `path`, so opening it again makes a new tab; its shells detach.
#[tauri::command]
pub async fn close_project(app: AppHandle, window: WebviewWindow, path: String) -> tauri::Result<()> {
    forget_tab(&app, &window, &path);
    app.state::<Arc<Terminals>>().detach(window.label(), Some(&path));
    Ok(())
}

fn forget_tab(app: &AppHandle, window: &WebviewWindow, path: &str) {
    app.state::<tray::Windows>()
        .edit(app, |windows| windows.close(window.label(), path));
    app.state::<LanguageServers>().stop_project(window.label(), path);
}

/// Moves a tab to window `to` (a label), or to a new window, with its shells. The page leaves its editor state in
/// localStorage for the new window first. The shells are let go before the tab shows: a window that lists them while
/// this one still shows them finds none of its own and starts a fresh one.
#[tauri::command]
pub async fn move_project(
    app: AppHandle,
    window: WebviewWindow,
    path: String,
    to: Option<String>,
) -> tauri::Result<()> {
    let target = to.and_then(|label| app.get_webview_window(&label));
    app.state::<Arc<Terminals>>().detach(window.label(), Some(&path));
    forget_tab(&app, &window, &path);
    tray::open(&app, Path::new(&path), target.as_ref()).map(drop)
}

/// The project window on top under the cursor, where a dragged tab drops; None over anything else.
#[tauri::command(async)]
#[cfg_attr(not(windows), allow(unused_variables))]
pub fn project_window_at_cursor(app: AppHandle, windows: State<tray::Windows>) -> tauri::Result<Option<String>> {
    #[cfg(not(windows))]
    return Ok(None);
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::{GA_ROOT, GetAncestor, WindowFromPoint};
        let cursor = app.cursor_position()?;
        let point = POINT {
            x: cursor.x as i32,
            y: cursor.y as i32,
        };
        let on_top = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        let labels: Vec<String> = windows.0.lock().expect("windows lock").keys().cloned().collect();
        Ok(labels.into_iter().find(|label| {
            app.get_webview_window(label)
                .and_then(|window| window.hwnd().ok())
                .is_some_and(|hwnd| hwnd.0 == on_top)
        }))
    }
}

/// Project window label → its projects in tab order.
#[tauri::command(async)]
pub fn project_windows(windows: State<tray::Windows>) -> HashMap<String, Vec<String>> {
    windows.0.lock().expect("windows lock").0.clone()
}

#[tauri::command]
pub fn quit(app: AppHandle) {
    tray::quit(&app)
}

/// The calling project window's projects, in tab order.
#[tauri::command(async)]
pub fn window_projects(window: WebviewWindow, windows: State<tray::Windows>) -> Vec<String> {
    windows
        .0
        .lock()
        .expect("windows lock")
        .get(window.label())
        .cloned()
        .unwrap_or_default()
}

#[tauri::command(async)]
pub fn recent_projects(app: AppHandle) -> tauri::Result<Vec<String>> {
    tray::recent(&app)
}

#[tauri::command(async)]
pub fn forget_project(app: AppHandle, path: String) -> tauri::Result<()> {
    tray::edit_recent(&app, &path, false)
}

#[tauri::command(async)]
pub fn detect_project(path: String) -> Option<project::Project> {
    project::detect(Path::new(&path))
}

/// Explorer (Finder on a Mac) with `path` selected. Explorer exits 1 even on success, so only spawn.
#[tauri::command(async)]
#[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_variables))]
pub fn reveal_path(path: String) -> tauri::Result<()> {
    #[cfg(windows)]
    std::os::windows::process::CommandExt::raw_arg(
        &mut std::process::Command::new("explorer"),
        format!("/select,\"{path}\""),
    )
    .spawn()?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").args(["-R", &path]).spawn()?;
    Ok(())
}

#[tauri::command(async)]
#[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_variables))]
pub fn open_with(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    root: String,
    path: String,
) -> Result<(), String> {
    windows.check_project(window.label(), &root)?;
    files::inside(Path::new(&root), Path::new(&path)).map_err(|e| format!("{path}: {e}"))?;
    let file = Path::new(&root).join(&path);
    #[cfg(windows)]
    std::process::Command::new("rundll32")
        .args(["shell32.dll,OpenAs_RunDLL", &file.to_string_lossy().replace('/', "\\")])
        .spawn()
        .map_err(|e| format!("{path}: {e}"))?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("qlmanage")
        .args(["-p", &file.to_string_lossy()])
        .spawn()
        .map_err(|e| format!("{path}: {e}"))?;
    Ok(())
}
