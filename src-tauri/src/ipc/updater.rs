// Updater commands (tray panel): the downloaded update's version, its install, the update lane.
use crate::updater::{self, Lane, PendingUpdate};
use tauri::{AppHandle, State};

/// The downloaded update's version, waiting for the restart; None: up to date, or not downloaded yet.
#[tauri::command(async)]
pub fn pending_update(pending: State<PendingUpdate>) -> Option<String> {
    pending.version()
}

/// Installs the downloaded update and starts the IDE again with the same windows.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    updater::install(&app).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn update_lane(app: AppHandle) -> Lane {
    Lane::load(&app)
}

/// Drops the other lane's downloaded update, then checks the new lane.
#[tauri::command]
pub async fn set_update_lane(app: AppHandle, lane: Lane) -> tauri::Result<()> {
    lane.save(&app)?;
    updater::set_pending(&app, None)?;
    updater::check(&app).await;
    Ok(())
}
