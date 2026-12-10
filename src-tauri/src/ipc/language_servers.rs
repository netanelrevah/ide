use crate::language_servers::{Event, LanguageServers};
use crate::tray;
use tauri::ipc::Channel;
use tauri::{State, Window};

#[tauri::command(async)]
pub fn start_language_server(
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
    servers.start(window.label(), &cwd, &checkout, &language, move |e| {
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
