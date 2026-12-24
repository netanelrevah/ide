// Updater commands (tray panel): the downloaded update's version, its install, the update lane and the folder beside it.
use super::caller::Caller;
use super::commands::Commands;
use crate::config::Config;
use crate::updater::{self, Lane, PendingUpdate};
use serde::Deserialize;
use serde::de::IgnoredAny;
use std::convert::Infallible;
use std::path::PathBuf;
use tauri::Manager;

pub fn add(commands: Commands) -> Commands {
    commands
        .add("pending_update", pending_update)
        .add_async("install_update", install_update)
        .add_async("check_for_updates", check_for_updates)
        .add("update_lane", update_lane)
        .add("update_folder", update_folder)
        .add_async("set_update_lane", set_update_lane)
        .add("plugin:app|version", version)
}

/// `getVersion()` in a browser tab; a window's goes to Tauri's app plugin, which comes before this registry.
fn version(_: Caller, _: IgnoredAny) -> Result<&'static str, Infallible> {
    Ok(env!("IDE_VERSION"))
}

/// The downloaded update's version, waiting for the restart; None: up to date, or not downloaded yet.
fn pending_update(caller: Caller, _: IgnoredAny) -> Result<Option<String>, Infallible> {
    Ok(caller.app.handle.state::<PendingUpdate>().version())
}

/// Installs the downloaded update and starts the IDE again with the same windows.
async fn install_update(caller: Caller, _: IgnoredAny) -> Result<(), Box<dyn std::error::Error>> {
    updater::install(&caller.app.handle).await
}

/// Checks now, as the 6-hourly check does: the downloaded update's version, None when up to date. A dev build isn't
/// the installed IDE, which its update would replace.
async fn check_for_updates(caller: Caller, _: IgnoredAny) -> Result<Option<String>, String> {
    if cfg!(debug_assertions) {
        return Err("A dev build doesn't update".into());
    }
    updater::download_newer(&caller.app.handle)
        .await
        .map_err(|e| e.to_string())?;
    Ok(caller.app.handle.state::<PendingUpdate>().version())
}

fn update_lane(caller: Caller, _: IgnoredAny) -> Result<Lane, Infallible> {
    Ok(Lane::load(&caller.app.handle))
}

/// config.toml's `[updates] folder`, read next to the lane; None: the lane alone.
fn update_folder(_: Caller, _: IgnoredAny) -> Result<Option<PathBuf>, Infallible> {
    Ok(Config::load().ok().and_then(|config| config.updates.folder))
}

#[derive(Deserialize)]
struct LaneArguments {
    lane: Lane,
}

/// Drops the other lane's downloaded update, then checks the new lane.
async fn set_update_lane(caller: Caller, LaneArguments { lane }: LaneArguments) -> tauri::Result<()> {
    let app = &caller.app.handle;
    lane.save(app)?;
    updater::set_pending(app, None)?;
    updater::check(app).await;
    Ok(())
}
