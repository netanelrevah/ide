use super::caller::{Caller, ChannelId};
use super::commands::{Commands, Id};
use crate::language_servers::{Event, Settings};
use crate::modules::Checkout;
use serde::Deserialize;
use std::convert::Infallible;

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

#[derive(Deserialize)]
struct Language {
    project: String,
    language: String,
    checkout: Option<String>,
}

/// The project's settings for the language's server, the defaults filled in; for a server of `checkout`, with its
/// inactive modules left out. The tray's settings page names the project (any it lists), so no window check there.
fn language_server_settings(
    caller: Caller,
    Language {
        project,
        language,
        checkout,
    }: Language,
) -> Result<Settings, String> {
    let file = caller.app.data_file(SETTINGS_FILE);
    let mut settings = Settings::load(&file, &project, &language)?.with_defaults(&language);
    if let Some(checkout) = checkout.filter(|_| language == "python") {
        caller.check_project(&checkout)?;
        let checkout = Checkout::new(checkout);
        settings.options = caller.app.modules.ty_options(&checkout, settings.options)?;
    }
    Ok(settings)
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
    if !crate::windows::is_panel(&caller.label) {
        return Err("language servers are set in the tray panel's settings".into());
    }
    settings.save(&caller.app.data_file(SETTINGS_FILE), &project, &language)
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
    let mut settings = Settings::load(&caller.app.data_file(SETTINGS_FILE), &cwd, &language)?;
    if language == "go"
        && !settings.environment.contains_key("GOWORK")
        && let Some(file) = caller.app.modules.go_work(&Checkout::new(&checkout))?
    {
        let file = file.to_string_lossy().into_owned();
        settings.environment.insert("GOWORK".into(), file);
    }
    let events = caller.channel(events)?;
    caller
        .app
        .language_servers
        .start(&caller.label, &cwd, &checkout, &language, settings, move |e: Event| {
            events.send(&e)
        })
}

#[derive(Deserialize)]
struct Message {
    id: u32,
    message: String,
}

fn write_language_server(caller: Caller, Message { id, message }: Message) -> Result<(), String> {
    caller.app.language_servers.write(id, message)
}

fn language_server_stderr(caller: Caller, Id { id }: Id<u32>) -> Result<Vec<String>, Infallible> {
    Ok(caller.app.language_servers.stderr(id))
}

fn stop_language_server(caller: Caller, Id { id }: Id<u32>) -> Result<(), Infallible> {
    caller.app.language_servers.stop(id);
    Ok(())
}
