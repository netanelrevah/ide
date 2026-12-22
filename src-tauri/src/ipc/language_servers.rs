use super::caller::{Caller, ChannelId};
use super::commands::{Commands, Id};
use crate::language_servers::{Event, LanguageServers, Settings};
use crate::tray;
use serde::Deserialize;
use std::convert::Infallible;
use std::path::PathBuf;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

const SETTINGS_FILE: &str = "language-servers.json";

pub fn add(commands: Commands) -> Commands {
    commands
        .add("language_server_settings", language_server_settings)
        .add("set_language_server_settings", set_language_server_settings)
        .add("start_language_server", start_language_server)
        .add_inline("write_language_server", write_language_server)
        .add("language_server_stderr", language_server_stderr)
        .add("stop_language_server", stop_language_server)
}

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    tray::app_data_file(app, SETTINGS_FILE).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct Language {
    project: String,
    language: String,
}

/// The project's settings for the language's server, the defaults filled in. The tray's settings page names the project
/// (any it lists), so no window check; starting a server does check.
fn language_server_settings(caller: Caller, Language { project, language }: Language) -> Result<Settings, String> {
    Ok(Settings::load(&settings_file(&caller.app)?, &project, &language)?.with_defaults(&language))
}

#[derive(Deserialize)]
struct Setting {
    project: String,
    language: String,
    settings: Settings,
}

/// Only for the tray panel: a project's window, which shows its files, can't change the command Rust runs.
fn set_language_server_settings(
    caller: Caller,
    Setting {
        project,
        language,
        settings,
    }: Setting,
) -> Result<(), String> {
    if !crate::tray::is_panel(&caller.label) {
        return Err("language servers are set in the tray panel's settings".into());
    }
    settings.save(&settings_file(&caller.app)?, &project, &language)
}

#[derive(Deserialize)]
struct Start {
    cwd: String,
    checkout: String,
    language: String,
    events: ChannelId,
}

fn start_language_server(
    caller: Caller,
    Start {
        cwd,
        checkout,
        language,
        events,
    }: Start,
) -> Result<u32, String> {
    caller.check_project(&cwd)?;
    caller.check_project(&checkout)?;
    let settings = Settings::load(&settings_file(&caller.app)?, &cwd, &language)?;
    let events: Channel<Event> = caller.channel(events)?;
    caller
        .app
        .state::<LanguageServers>()
        .start(&caller.label, &cwd, &checkout, &language, settings, move |e| {
            let _ = events.send(e);
        })
}

#[derive(Deserialize)]
struct Message {
    id: u32,
    message: String,
}

fn write_language_server(caller: Caller, Message { id, message }: Message) -> Result<(), String> {
    caller.app.state::<LanguageServers>().write(id, message)
}

fn language_server_stderr(caller: Caller, Id { id }: Id<u32>) -> Result<Vec<String>, Infallible> {
    Ok(caller.app.state::<LanguageServers>().stderr(id))
}

fn stop_language_server(caller: Caller, Id { id }: Id<u32>) -> Result<(), Infallible> {
    caller.app.state::<LanguageServers>().stop(id);
    Ok(())
}
