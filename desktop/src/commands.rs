// The desktop app's own commands, beside core's (`ide_core::ipc::commands`): native dialogs, the windows under the
// cursor and the updater, none of which a browser tab has. And the Tauri invoke handler they all dispatch through.
use crate::{dialog, updater};
use ide_core::app::App;
use ide_core::ipc::{Caller, Commands, Reply, command};
use ide_core::update_lane::Lane;
use std::convert::Infallible;
use std::error::Error;
use std::sync::{Arc, OnceLock};
use tauri::ipc::{Invoke, InvokeBody, InvokeError, InvokeResponseBody};
use tauri::{AppHandle, Manager, WebviewWindow};

/// Set once the app is set up, before any page can invoke.
pub static HANDLE: OnceLock<AppHandle> = OnceLock::new();

fn handle() -> &'static AppHandle {
    HANDLE.get().expect("the app is set up")
}

fn window_of(caller: &Caller) -> Option<WebviewWindow> {
    handle().get_webview_window(&caller.label)
}

/// Core's, and the ones here.
pub fn commands() -> Commands {
    ide_core::ipc::commands().collect(env!("CARGO_PKG_NAME"))
}

/// Answers a window's `invoke` when its command is here, else hands it back to Tauri's plugins.
pub fn dispatch(commands: &Commands, invoke: Invoke) -> Option<Invoke> {
    if !commands.contains(invoke.message.command()) {
        return Some(invoke);
    }
    let webview = invoke.message.webview_ref();
    let caller = Caller {
        label: webview.window().label().to_owned(),
        app: webview.state::<Arc<App>>().inner().clone(),
    };
    let InvokeBody::Json(arguments) = invoke.message.payload() else {
        invoke.resolver.reject("a command's arguments are JSON");
        return None;
    };
    match commands.call(invoke.message.command(), caller, arguments.clone())? {
        Reply::Pending(task) => invoke.resolver.respond_async_serialized(async move {
            task.await
                .map(|value| InvokeResponseBody::Json(value.to_string()))
                .map_err(InvokeError::from)
        }),
        Reply::Ready(answer) => invoke.resolver.respond(answer.map_err(InvokeError::from)),
    }
    None
}

/// Native folder picker, parented to the calling window; a project window gets the project as a new tab.
/// Cancel is not an error.
// Async: creating a window from a sync command deadlocks on Windows.
#[command]
async fn pick_project(caller: Caller) -> Result<(), Box<dyn Error + Send + Sync>> {
    let Some(window) = window_of(&caller) else {
        return Ok(());
    };
    match dialog::pick_path(&window, |dialog| dialog.pick_folder()).await {
        Some(folder) => caller.app.open(&folder, Some(&caller.label)).map(drop),
        None => Ok(()),
    }
}

/// Native file picker starting in the project, parented to its window. Cancel gives `None`.
#[command]
async fn pick_file(caller: Caller, #[project] root: String) -> Result<Option<String>, Infallible> {
    let Some(window) = window_of(&caller) else {
        return Ok(None);
    };
    let file = dialog::pick_path(&window, move |dialog| dialog.set_directory(&root).pick_file()).await;
    Ok(file.map(|file| file.display().to_string()))
}

/// The project window on top under the cursor, where a dragged tab drops; None over anything else.
#[command]
#[cfg_attr(not(windows), allow(unused_variables))]
fn project_window_at_cursor(caller: Caller) -> tauri::Result<Option<String>> {
    #[cfg(not(windows))]
    return Ok(None);
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::{GA_ROOT, GetAncestor, WindowFromPoint};
        let cursor = handle().cursor_position()?;
        let point = POINT {
            x: cursor.x as i32,
            y: cursor.y as i32,
        };
        let on_top = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        let labels: Vec<String> = caller
            .app
            .windows
            .0
            .lock()
            .expect("windows lock")
            .keys()
            .cloned()
            .collect();
        Ok(labels.into_iter().find(|label| {
            handle()
                .get_webview_window(label)
                .and_then(|window| window.hwnd().ok())
                .is_some_and(|hwnd| hwnd.0 == on_top)
        }))
    }
}

/// The downloaded update's version, waiting for the restart; None: up to date, or not downloaded yet.
#[command]
fn pending_update() -> Result<Option<String>, Infallible> {
    Ok(handle().state::<updater::PendingUpdate>().version())
}

/// Installs the downloaded update and starts the IDE again with the same windows.
#[command]
async fn install_update() -> Result<(), Box<dyn Error>> {
    updater::install(handle()).await
}

/// Checks now, as the 6-hourly check does: the downloaded update's version, None when up to date. A dev build isn't
/// the installed IDE, which its update would replace.
#[command]
async fn check_for_updates() -> Result<Option<String>, String> {
    if cfg!(debug_assertions) {
        return Err("A dev build doesn't update".into());
    }
    updater::download_newer(handle()).await.map_err(|e| e.to_string())?;
    Ok(handle().state::<updater::PendingUpdate>().version())
}

/// Drops the other lane's downloaded update, then checks the new lane.
#[command]
async fn set_update_lane(caller: Caller, lane: Lane) -> tauri::Result<()> {
    lane.save(&caller.app.data_folder)?;
    updater::set_pending(handle(), None)?;
    updater::check(handle()).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names in `src/ipc/*.ts`: each `invoke("name"` and `call("name"`.
    fn read_names_the_page_calls() -> Vec<String> {
        let mut names = Vec::new();
        for file in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/ipc")).unwrap() {
            let text = std::fs::read_to_string(file.unwrap().path()).unwrap();
            let parts: Vec<&str> = text.split('"').collect();
            for pair in parts.windows(2) {
                let calls = pair[0].trim_end().strip_suffix('(').is_some_and(|before| {
                    ["invoke", "call"].iter().any(|function| {
                        before
                            .rfind(function)
                            .is_some_and(|start| !before[start..].contains('('))
                    })
                });
                if calls {
                    names.push(pair[1].to_owned());
                }
            }
        }
        names
    }

    #[test]
    fn has_every_command_the_page_calls() {
        let commands = commands();
        let names = read_names_the_page_calls();
        assert!(names.len() > 100, "{names:?}");
        let missing: Vec<_> = names.iter().filter(|name| !commands.contains(name)).collect();
        assert!(missing.is_empty(), "{missing:?}");
    }

    #[test]
    fn a_browser_tab_has_no_command_of_the_desktop_apps() {
        assert!(!ide_core::ipc::commands().contains("pick_file"));
    }
}
