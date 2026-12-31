use super::caller::{Caller, ChannelId};
use crate::language_servers::{Event, Settings};
use crate::modules::Checkout;
use ide_macros::command;
use std::convert::Infallible;

const SETTINGS_FILE: &str = "language-servers.json";

/// The project's settings for the language's server, the defaults filled in; for a server of `checkout`, with its
/// inactive modules left out. The tray's settings page names the project (any it lists), so no window check there.
#[command]
fn language_server_settings(
    caller: Caller,
    #[project(unchecked)] project: String,
    language: String,
    checkout: Option<String>,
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

/// Only for the tray panel: a project's window, which shows its files, can't change the command Rust runs.
#[command]
fn set_language_server_settings(
    caller: Caller,
    #[project(unchecked)] project: String,
    language: String,
    settings: Settings,
) -> Result<(), String> {
    if !crate::windows::is_panel(&caller.label) {
        return Err("language servers are set in the tray panel's settings".into());
    }
    settings.save(&caller.app.data_file(SETTINGS_FILE), &project, &language)
}

#[command]
fn start_language_server(
    caller: Caller,
    #[project] cwd: String,
    #[project] checkout: String,
    language: String,
    events: ChannelId,
) -> Result<u32, String> {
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

#[command(inline)]
fn write_language_server(caller: Caller, id: u32, message: String) -> Result<(), String> {
    caller.app.language_servers.write(id, message)
}

#[command]
fn language_server_stderr(caller: Caller, id: u32) -> Result<Vec<String>, Infallible> {
    Ok(caller.app.language_servers.stderr(id))
}

#[command]
fn stop_language_server(caller: Caller, id: u32) -> Result<(), Infallible> {
    caller.app.language_servers.stop(id);
    Ok(())
}
