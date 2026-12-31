// Project commands: open a project, manage the recent projects list (tray panel); detect a project's kind.
use super::caller::Caller;
use crate::app::BoxError;
use crate::file_to_open::WindowFile;
use crate::files::ProjectFiles;
use crate::project;
use crate::windows::projects_of_line;
use ide_macros::command;
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::Path;

/// From the panel or with `new_window`: a new window; from a project window's "+": a new tab there. `path` is a
/// recents line, so it may be a window's projects, opened together. A browser tab's new window is a tab it opens. A
/// tab's typed path may start with `~`; a path that's no folder is refused (a typo, a deleted project).
#[command]
async fn open_project(caller: Caller, path: String, new_window: bool) -> Result<(), BoxError> {
    let path = match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            format!("{}{rest}", std::env::home_dir().ok_or("no home folder")?.display())
        }
        _ => path,
    };
    let projects = projects_of_line(&path);
    if let Some(missing) = projects.iter().find(|project| !Path::new(project).is_dir()) {
        return Err(format!("{missing} is no folder").into());
    }
    let into = Some(caller.label.as_str()).filter(|_| !new_window);
    if caller.app.windows.needs_new_window(&projects, into) {
        return caller.app.pages.open(&caller.label, projects);
    }
    caller.app.open_projects(&projects, into)
}

/// A closed tab: the calling window no longer holds `path`, so opening it again makes a new tab; its shells detach.
#[command]
async fn close_project(caller: Caller, path: String) -> Result<(), Infallible> {
    forget_tab(&caller, &path);
    caller.app.terminals.detach(&caller.label, Some(&path));
    Ok(())
}

fn forget_tab(Caller { label, app }: &Caller, path: &str) {
    app.edit_windows(|windows| windows.close(label, path));
    app.language_servers.stop_project(label, path);
}

/// Moves a tab to window `to` (a label), or to a new window, with its shells. The page leaves its editor state in
/// localStorage for the new window first. The shells are let go before the tab shows: a window that lists them while
/// this one still shows them finds none of its own and starts a fresh one.
#[command]
async fn move_project(caller: Caller, path: String, to: Option<String>) -> Result<(), BoxError> {
    let target = to.filter(|label| caller.app.windows.0.lock().expect("windows lock").contains_key(label));
    caller.app.terminals.detach(&caller.label, Some(&path));
    forget_tab(&caller, &path);
    match target {
        None => caller.app.pages.open(&caller.label, vec![&path]),
        Some(target) => caller.app.open(Path::new(&path), Some(&target)).map(drop),
    }
}

/// Project window label → its projects in tab order.
#[command]
fn project_windows(caller: Caller) -> Result<HashMap<String, Vec<String>>, Infallible> {
    Ok(caller.app.windows.0.lock().expect("windows lock").0.clone())
}

#[command(inline)]
fn quit(caller: Caller) -> Result<(), Infallible> {
    caller.app.pages.quit(&caller.app);
    Ok(())
}

/// The calling project window's projects, in tab order.
#[command]
fn window_projects(caller: Caller) -> Result<Vec<String>, Infallible> {
    let projects = caller
        .app
        .windows
        .0
        .lock()
        .expect("windows lock")
        .get(&caller.label)
        .cloned();
    Ok(projects.unwrap_or_default())
}

/// The calling file window's file.
#[command]
fn window_file(caller: Caller) -> Result<Option<WindowFile>, Infallible> {
    Ok(caller.app.window_file(&caller.label))
}

#[command]
fn recent_projects(caller: Caller) -> Result<Vec<String>, Infallible> {
    Ok(caller.app.recent_projects())
}

#[command]
fn forget_project(caller: Caller, path: String) -> std::io::Result<()> {
    caller.app.edit_recent(&path, false)
}

#[command]
fn detect_project(path: String) -> Result<Option<project::Project>, Infallible> {
    Ok(project::detect(Path::new(&path)))
}

/// Explorer (Finder on a Mac) with `path` selected. Explorer exits 1 even on success, so only spawn.
#[command]
#[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_variables))]
fn reveal_path(path: String) -> std::io::Result<()> {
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

#[command]
#[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_variables))]
fn open_with(#[project] root: String, path: String) -> Result<(), String> {
    ProjectFiles::new(&root)
        .resolve(&path)
        .map_err(|e| format!("{path}: {e}"))?;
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
