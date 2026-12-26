// The desktop app's own commands, beside core's (`ide_core::ipc::commands`): native dialogs, the windows under the
// cursor and the updater, none of which a browser tab has. And the Tauri invoke handler they all dispatch through.
use crate::{dialog, updater};
use ide_core::app::App;
use ide_core::ipc::{Caller, Commands, Reply};
use ide_core::update_lane::Lane;
use serde::Deserialize;
use serde::de::IgnoredAny;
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

pub fn add(commands: Commands) -> Commands {
    commands
        .add_async("pick_project", pick_project)
        .add_async("pick_file", pick_file)
        .add("project_window_at_cursor", project_window_at_cursor)
        .add("pending_update", pending_update)
        .add_async("install_update", install_update)
        .add_async("check_for_updates", check_for_updates)
        .add_async("set_update_lane", set_update_lane)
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
async fn pick_project(caller: Caller, _: IgnoredAny) -> Result<(), Box<dyn Error + Send + Sync>> {
    let Some(window) = window_of(&caller) else {
        return Ok(());
    };
    match dialog::pick_path(&window, |dialog| dialog.pick_folder()).await {
        Some(folder) => caller.app.open(&folder, Some(&caller.label)).map(drop),
        None => Ok(()),
    }
}

#[derive(Deserialize)]
struct Root {
    root: String,
}

/// Native file picker starting in the project, parented to its window. Cancel gives `None`.
async fn pick_file(caller: Caller, Root { root }: Root) -> Result<Option<String>, Infallible> {
    let Some(window) = window_of(&caller) else {
        return Ok(None);
    };
    let file = dialog::pick_path(&window, move |dialog| dialog.set_directory(&root).pick_file()).await;
    Ok(file.map(|file| file.display().to_string()))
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
fn pending_update(_: Caller, _: IgnoredAny) -> Result<Option<String>, Infallible> {
    Ok(handle().state::<updater::PendingUpdate>().version())
}

/// Installs the downloaded update and starts the IDE again with the same windows.
async fn install_update(_: Caller, _: IgnoredAny) -> Result<(), Box<dyn Error>> {
    updater::install(handle()).await
}

/// Checks now, as the 6-hourly check does: the downloaded update's version, None when up to date. A dev build isn't
/// the installed IDE, which its update would replace.
async fn check_for_updates(_: Caller, _: IgnoredAny) -> Result<Option<String>, String> {
    if cfg!(debug_assertions) {
        return Err("A dev build doesn't update".into());
    }
    updater::download_newer(handle()).await.map_err(|e| e.to_string())?;
    Ok(handle().state::<updater::PendingUpdate>().version())
}

#[derive(Deserialize)]
struct LaneArguments {
    lane: Lane,
}

/// Drops the other lane's downloaded update, then checks the new lane.
async fn set_update_lane(caller: Caller, LaneArguments { lane }: LaneArguments) -> tauri::Result<()> {
    lane.save(&caller.app.data_folder)?;
    updater::set_pending(handle(), None)?;
    updater::check(handle()).await;
    Ok(())
}
