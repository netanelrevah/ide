// Project commands: open a project, manage the recent projects list (tray panel); detect a project's kind.
use super::caller::Caller;
use super::commands::Commands;
use super::files::File;
use crate::language_servers::LanguageServers;
use crate::terminals::Terminals;
use crate::{dialog, files, project, tray};
use serde::Deserialize;
use serde::de::IgnoredAny;
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::Path;
use std::sync::Arc;
use tauri::Manager;

pub fn add(commands: Commands) -> Commands {
    commands
        .add_async("pick_project", pick_project)
        .add_async("open_project", open_project)
        .add_async("close_project", close_project)
        .add_async("move_project", move_project)
        .add("project_window_at_cursor", project_window_at_cursor)
        .add("project_windows", project_windows)
        .add_inline("quit", quit)
        .add("window_projects", window_projects)
        .add("recent_projects", recent_projects)
        .add("forget_project", forget_project)
        .add("detect_project", detect_project)
        .add("reveal_path", reveal_path)
        .add("open_with", open_with)
}

#[derive(Deserialize)]
struct Folder {
    path: String,
}

/// Native folder picker, parented to the calling window; a project window gets the project as a new tab.
/// Cancel is not an error.
// Async: creating a window from a sync command deadlocks on Windows.
async fn pick_project(caller: Caller, _: IgnoredAny) -> tauri::Result<()> {
    let Some(window) = caller.window() else { return Ok(()) };
    match dialog::pick_path(&window, |dialog| dialog.pick_folder()).await {
        Some(dir) => tray::open(&caller.app, &dir, Some(&caller.label)).map(drop),
        None => Ok(()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Opening {
    path: String,
    new_window: bool,
}

/// From the panel or with `new_window`: a new window; from a project window's "+": a new tab there. `path` is a
/// recents line, so it may be a window's projects, opened together. A browser tab's new window is a tab it opens. A
/// tab's typed path may start with `~`; a path that's no folder is refused (a typo, a deleted project).
async fn open_project(caller: Caller, Opening { path, new_window }: Opening) -> tauri::Result<()> {
    let path = match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            format!("{}{rest}", caller.app.path().home_dir()?.display())
        }
        _ => path,
    };
    if let Some(missing) = tray::projects_of_line(&path)
        .into_iter()
        .find(|project| !Path::new(project).is_dir())
    {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, format!("{missing} is no folder")).into());
    }
    let into = Some(caller.label.as_str()).filter(|_| !new_window);
    if caller.window().is_none() && tray::needs_new_window(&caller.app, &path, into) {
        return tray::open_page(&caller.app, &caller.label, tray::projects_of_line(&path));
    }
    tray::open_recent_line(&caller.app, &path, into)
}

/// A closed tab: the calling window no longer holds `path`, so opening it again makes a new tab; its shells detach.
async fn close_project(caller: Caller, Folder { path }: Folder) -> tauri::Result<()> {
    forget_tab(&caller, &path);
    caller.app.state::<Arc<Terminals>>().detach(&caller.label, Some(&path));
    Ok(())
}

fn forget_tab(Caller { label, app }: &Caller, path: &str) {
    app.state::<tray::Windows>()
        .edit(app, |windows| windows.close(label, path));
    app.state::<LanguageServers>().stop_project(label, path);
}

#[derive(Deserialize)]
struct Moving {
    path: String,
    to: Option<String>,
}

/// Moves a tab to window `to` (a label), or to a new window, with its shells. The page leaves its editor state in
/// localStorage for the new window first. The shells are let go before the tab shows: a window that lists them while
/// this one still shows them finds none of its own and starts a fresh one.
async fn move_project(caller: Caller, Moving { path, to }: Moving) -> tauri::Result<()> {
    let windows = caller.app.state::<tray::Windows>();
    let target = to.filter(|label| windows.0.lock().expect("windows lock").contains_key(label));
    caller.app.state::<Arc<Terminals>>().detach(&caller.label, Some(&path));
    forget_tab(&caller, &path);
    match target {
        None if caller.window().is_none() => tray::open_page(&caller.app, &caller.label, vec![&path]),
        _ => tray::open(&caller.app, Path::new(&path), target.as_deref()).map(drop),
    }
}

/// The project window on top under the cursor, where a dragged tab drops; None over anything else.
#[cfg_attr(not(windows), allow(unused_variables))]
fn project_window_at_cursor(caller: Caller, _: IgnoredAny) -> tauri::Result<Option<String>> {
    #[cfg(not(windows))]
    return Ok(None);
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::{GA_ROOT, GetAncestor, WindowFromPoint};
        let app = &caller.app;
        let cursor = app.cursor_position()?;
        let point = POINT {
            x: cursor.x as i32,
            y: cursor.y as i32,
        };
        let on_top = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        let labels: Vec<String> = app
            .state::<tray::Windows>()
            .0
            .lock()
            .expect("windows lock")
            .keys()
            .cloned()
            .collect();
        Ok(labels.into_iter().find(|label| {
            app.get_webview_window(label)
                .and_then(|window| window.hwnd().ok())
                .is_some_and(|hwnd| hwnd.0 == on_top)
        }))
    }
}

/// Project window label → its projects in tab order.
fn project_windows(caller: Caller, _: IgnoredAny) -> Result<HashMap<String, Vec<String>>, Infallible> {
    Ok(caller
        .app
        .state::<tray::Windows>()
        .0
        .lock()
        .expect("windows lock")
        .0
        .clone())
}

fn quit(caller: Caller, _: IgnoredAny) -> Result<(), Infallible> {
    tray::quit(&caller.app);
    Ok(())
}

/// The calling project window's projects, in tab order.
fn window_projects(caller: Caller, _: IgnoredAny) -> Result<Vec<String>, Infallible> {
    let windows = caller.app.state::<tray::Windows>();
    let projects = windows.0.lock().expect("windows lock").get(&caller.label).cloned();
    Ok(projects.unwrap_or_default())
}

fn recent_projects(caller: Caller, _: IgnoredAny) -> tauri::Result<Vec<String>> {
    tray::recent(&caller.app)
}

fn forget_project(caller: Caller, Folder { path }: Folder) -> tauri::Result<()> {
    tray::edit_recent(&caller.app, &path, false)
}

fn detect_project(_: Caller, Folder { path }: Folder) -> Result<Option<project::Project>, Infallible> {
    Ok(project::detect(Path::new(&path)))
}

/// Explorer (Finder on a Mac) with `path` selected. Explorer exits 1 even on success, so only spawn.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_variables))]
fn reveal_path(_: Caller, Folder { path }: Folder) -> tauri::Result<()> {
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

#[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_variables))]
fn open_with(caller: Caller, File { root, path }: File) -> Result<(), String> {
    caller.check_project(&root)?;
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
