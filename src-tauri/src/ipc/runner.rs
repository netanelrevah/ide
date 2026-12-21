// Runner commands: kill a run; shells (herdr-core terminals) also take input and resizes. One-shot runs start only
// from a command that builds its own pipeline (search.rs, git.rs).
use crate::runner::{Event, Runs, on_path, start};
use crate::terminals::{Listed, ProjectTerminal, Terminals};
use crate::{files, tray};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::{Manager, State, Window};

/// A started run: its id, for `kill`, and the pipeline Rust built, for the webview to show.
#[derive(serde::Serialize)]
pub struct Started {
    id: u32,
    pub(super) pipeline: Vec<Vec<String>>,
}

/// Runs `pipeline` in `cwd`, which must be one of the calling window's projects. Output arrives on `events` in batches,
/// `Exit` last. `input` is the first command's stdin.
pub(super) fn start_in_project(
    window: &Window,
    windows: &tray::Windows,
    runs: &Runs,
    cwd: &str,
    pipeline: Vec<Vec<String>>,
    input: Option<Vec<u8>>,
    events: Channel<Vec<Event>>,
) -> Result<Started, String> {
    windows.check_project(window.label(), cwd)?;
    let id = start(runs, &pipeline, cwd, HashMap::new(), input, move |e| {
        let _ = events.send(e);
    })
    .map_err(|e| format!("{pipeline:?}: {e}"))?;
    Ok(Started { id, pipeline })
}

/// A command that runs the pipeline its body builds from its arguments, in `cwd`, as `start_in_project`.
/// `name[cwd](…)` names the project's folder for the body, which runs once it's checked. A second expression, after a
/// comma, is the first command's input (`Option<Vec<u8>>`).
macro_rules! call_command {
    ($name:ident($($argument:ident: $type:ty),*) => $pipeline:expr) => {
        super::runner::call_command!($name[cwd]($($argument: $type),*) => $pipeline);
    };
    ($name:ident[$cwd:ident]($($argument:ident: $type:ty),*) => $pipeline:expr) => {
        super::runner::call_command!($name[$cwd]($($argument: $type),*) => $pipeline, None);
    };
    ($name:ident[$cwd:ident]($($argument:ident: $type:ty),*) => $pipeline:expr, $input:expr) => {
        #[tauri::command(async)]
        #[allow(clippy::too_many_arguments)] // window, states, cwd and channel come before the tool's own
        pub fn $name(
            window: tauri::Window,
            windows: tauri::State<crate::tray::Windows>,
            runs: tauri::State<crate::runner::Runs>,
            $cwd: String,
            $($argument: $type,)*
            events: tauri::ipc::Channel<Vec<crate::runner::Event>>,
        ) -> Result<super::runner::Started, String> {
            windows.check_project(window.label(), &$cwd)?;
            super::runner::start_in_project(&window, &windows, &runs, &$cwd, $pipeline, $input, events)
        }
    };
}
pub(super) use call_command;

/// Runs the machine's shell through herdr-core in `checkout`, one of project `cwd`'s, starting in `start_in` (a folder
/// inside the checkout; the checkout itself when none), and returns its id (`t7`); never
/// another program, the webview only types into it. `shell_key` (the webview's) names it to its agent's MCP endpoint.
/// `events` gets raw output as ArrayBuffers, then the `Exit` event. It outlives the calling window.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn open_terminal(
    window: Window,
    terminals: State<'_, Arc<Terminals>>,
    cwd: String,
    checkout: String,
    start_in: Option<String>,
    shell_key: String,
    cols: u16,
    rows: u16,
    events: Channel,
) -> Result<String, String> {
    crate::mcp_server::check_shell_key(&shell_key)?;
    let mut env = window
        .state::<crate::mcp_server::Token>()
        .shell_environment(&cwd, &shell_key);
    let integration = window.state::<crate::shell_integration::ShellIntegration>();
    let argv = env
        .as_object_mut()
        .and_then(|env| integration.command(&default_shell(), env));
    let start_in = match start_in {
        Some(folder) => {
            let folder = Path::new(&checkout).join(folder);
            files::inside(Path::new(&checkout), &folder).map_err(|e| format!("{}: {e}", folder.display()))?;
            folder.to_string_lossy().into_owned()
        }
        None => checkout.clone(),
    };
    terminals
        .open(
            &cwd,
            &checkout,
            &start_in,
            &shell_key,
            argv,
            env,
            cols,
            rows,
            window.label(),
            events,
        )
        .await
        .map_err(|e| format!("shell: {e}"))
}

/// Moves a live terminal's output to `events` and the calling window: its screen first, then as `open_terminal`.
/// Fails once it exited.
#[tauri::command]
pub async fn attach_terminal(
    window: Window,
    terminals: State<'_, Arc<Terminals>>,
    id: String,
    cols: u16,
    rows: u16,
    events: Channel,
) -> Result<(), String> {
    terminals
        .attach(&id, cols, rows, window.label(), events)
        .await
        .map_err(|e| format!("terminal {id}: {e}"))
}

/// Starts reconnecting to herdr-core again, after the tabs were told it gave up.
#[tauri::command(async)]
pub fn reconnect_terminals(terminals: State<'_, Arc<Terminals>>) {
    terminals.inner().clone().reconnect();
}

/// The project's live shells to reattach, in start order: those no other window shows.
#[tauri::command]
pub async fn project_terminals(
    window: Window,
    terminals: State<'_, Arc<Terminals>>,
    cwd: String,
) -> Result<Vec<ProjectTerminal>, String> {
    terminals
        .of_project(&cwd, window.label())
        .await
        .map_err(|e| e.to_string())
}

/// Every live terminal of herdr-core, in start order, for the tray.
#[tauri::command]
pub async fn terminals(terminals: State<'_, Arc<Terminals>>) -> Result<Vec<Listed>, String> {
    terminals.list().await.map_err(|e| e.to_string())
}

/// Those of `names` the Runner finds on PATH.
#[tauri::command(async)]
pub fn programs_on_path(names: Vec<String>) -> Vec<String> {
    names.into_iter().filter(|name| on_path(name)).collect()
}

/// The shell `open_terminal` runs (hc's pick: PowerShell 7 when on PATH, else the built-in 5; Unix: $SHELL), for its
/// tab icon.
#[tauri::command(async)]
pub fn default_shell() -> String {
    if cfg!(windows) {
        (if on_path("pwsh") { "pwsh.exe" } else { "powershell.exe" }).into()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    }
}

// Input and resizes stay sync, on the main thread: async ones run concurrently, so keystrokes could land out of order.
#[tauri::command]
pub fn write_terminal(terminals: State<Arc<Terminals>>, id: String, data: String) -> Result<(), String> {
    terminals.write(&id, data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn resize_terminal(terminals: State<Arc<Terminals>>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    terminals.resize(&id, cols, rows).map_err(|e| e.to_string())
}

/// The window's cell size and colours, as hc's `Display`: what herdr-core tells a program asking the terminal.
#[tauri::command]
pub fn show_terminal_display(
    terminals: State<Arc<Terminals>>,
    id: String,
    display: serde_json::Value,
) -> Result<(), String> {
    terminals.show_display(&id, display).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn kill_terminal(terminals: State<'_, Arc<Terminals>>, id: String) -> Result<(), String> {
    terminals.kill(&id).await.map_err(|e| e.to_string())
}

/// A fresh herdr-core process; the shells keep running and their tabs reattach.
#[tauri::command]
pub async fn restart_terminal_core(terminals: State<'_, Arc<Terminals>>) -> Result<(), String> {
    terminals.restart_core().await.map_err(|e| e.to_string())
}

/// `hc update`: what it answered ("herdr-core 0.4.0 is the latest").
#[tauri::command]
pub async fn update_terminal_core(terminals: State<'_, Arc<Terminals>>) -> Result<String, String> {
    terminals.update_core().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn kill(runs: State<Runs>, id: u32) -> Result<(), String> {
    runs.kill(id).map_err(|e| e.to_string())
}
