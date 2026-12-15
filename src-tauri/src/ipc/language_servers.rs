use crate::language_servers::{Event, LanguageServers, Settings};
use crate::tray;
use std::path::PathBuf;
use tauri::ipc::Channel;
use tauri::{AppHandle, State, Window};

const SETTINGS_FILE: &str = "language-servers.json";

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    tray::app_data_file(app, SETTINGS_FILE).map_err(|e| e.to_string())
}

/// The project's settings for the language's server, the defaults filled in. The tray's settings page names the project
/// (any it lists), so no window check; starting a server does check.
#[tauri::command(async)]
pub fn language_server_settings(app: AppHandle, project: String, language: String) -> Result<Settings, String> {
    Ok(Settings::load(&settings_file(&app)?, &project, &language)?.with_defaults(&language))
}

/// Only for the tray panel: a project's window, which shows its files, can't change the command Rust runs.
#[tauri::command(async)]
pub fn set_language_server_settings(
    app: AppHandle,
    window: Window,
    project: String,
    language: String,
    settings: Settings,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("language servers are set in the tray panel's settings".into());
    }
    settings.save(&settings_file(&app)?, &project, &language)
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn start_language_server(
    app: AppHandle,
    window: Window,
    windows: State<tray::Windows>,
    servers: State<LanguageServers>,
    cwd: String,
    checkout: String,
    language: String,
    events: Channel<Event>,
) -> Result<u32, String> {
    windows.check_project(window.label(), &cwd)?;
    windows.check_project(window.label(), &checkout)?;
    let settings = Settings::load(&settings_file(&app)?, &cwd, &language)?;
    servers.start(window.label(), &cwd, &checkout, &language, settings, move |e| {
        let _ = events.send(e);
    })
}

#[tauri::command]
pub fn write_language_server(servers: State<LanguageServers>, id: u32, message: String) -> Result<(), String> {
    servers.write(id, message)
}

#[tauri::command(async)]
pub fn language_server_stderr(servers: State<LanguageServers>, id: u32) -> Vec<String> {
    servers.stderr(id)
}

#[tauri::command(async)]
pub fn stop_language_server(servers: State<LanguageServers>, id: u32) {
    servers.stop(id)
}
