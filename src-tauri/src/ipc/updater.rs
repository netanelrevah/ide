// Updater commands (tray panel): the downloaded update's version, its install, the update lane and the folder beside it.
use crate::config::Config;
use crate::updater::{self, Lane, PendingUpdate};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

/// The downloaded update's version, waiting for the restart; None: up to date, or not downloaded yet.
#[tauri::command(async)]
pub fn pending_update(pending: State<PendingUpdate>) -> Option<String> {
    pending.version()
}

/// Installs the downloaded update and starts the IDE again with the same windows.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    updater::install(&app).await.map_err(|e| e.to_string())
}

/// Checks now, as the 6-hourly check does: the downloaded update's version, None when up to date. A dev build isn't
/// the installed IDE, which its update would replace.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<Option<String>, String> {
    if cfg!(debug_assertions) {
        return Err("A dev build doesn't update".into());
    }
    updater::download_newer(&app).await.map_err(|e| e.to_string())?;
    Ok(app.state::<PendingUpdate>().version())
}

#[tauri::command(async)]
pub fn update_lane(app: AppHandle) -> Lane {
    Lane::load(&app)
}

/// config.toml's `[updates] folder`, read next to the lane; None: the lane alone.
#[tauri::command(async)]
pub fn update_folder() -> Option<PathBuf> {
    Config::load().ok()?.updates.folder
}

/// Drops the other lane's downloaded update, then checks the new lane.
#[tauri::command]
pub async fn set_update_lane(app: AppHandle, lane: Lane) -> tauri::Result<()> {
    lane.save(&app)?;
    updater::set_pending(&app, None)?;
    updater::check(&app).await;
    Ok(())
}
