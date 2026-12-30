// Updates from GitHub releases: checked at startup, every 6 hours and on a lane change, downloaded silently, installed
// on the panel's "Restart to update".
use crate::tray;
use ide_core::app::App;
use ide_core::config::Config;
use ide_core::update_lane::Lane;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// The downloaded, verified update, waiting for the restart.
#[derive(Default)]
pub struct PendingUpdate(pub Mutex<Option<(Update, Vec<u8>)>>);

impl PendingUpdate {
    pub fn version(&self) -> Option<String> {
        self.0
            .lock()
            .expect("pending update lock")
            .as_ref()
            .map(|(update, _)| update.version.clone())
    }
}

pub fn check_periodically(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            check(&app).await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

/// Silent: a failed check waits for the next one.
pub async fn check(app: &AppHandle) {
    if let Err(e) = download_newer(app).await {
        eprintln!("update check: {e}")
    }
}

/// The lane's update, or `[updates] folder`'s (`npm run local-release`) when newer: its latest.json names the bundle by
/// a file URL.
pub async fn download_newer(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if cfg!(target_os = "linux") {
        return Err("On Linux, run `ide self update`".into());
    }
    let handle = app.clone();
    let updater = app
        .updater_builder()
        .endpoints(vec![Url::parse(
            Lane::load(&app.state::<Arc<App>>().data_folder).endpoint(),
        )?])?
        // The Windows installer starts with `process::exit`, which skips `RunEvent::Exit`.
        .on_before_exit(move || handle.state::<Arc<App>>().stop_children())
        .build()?;
    let from_folder = match Config::load()?.updates.folder {
        Some(folder) => {
            let manifest = std::fs::read(folder.join("latest.json"))?;
            updater.restore_update(serde_json::from_slice(&manifest)?)?
        }
        None => None,
    };
    let from_lane = match updater.check().await {
        // A canary often has no macOS build.
        Err(tauri_plugin_updater::Error::TargetsNotFound(_)) => None,
        checked => checked?,
    };
    let newest = [from_lane, from_folder]
        .into_iter()
        .flatten()
        .max_by_key(|update| semver::Version::parse(&update.version).ok());
    let Some(update) = newest else {
        return Ok(());
    };
    let pending = app.state::<PendingUpdate>();
    if pending.version().as_ref() == Some(&update.version) {
        return Ok(());
    }
    let bytes = match update.download_url.to_file_path() {
        Ok(file) => std::fs::read(file)?,
        Err(()) => update.download(|_, _| {}, || {}).await?,
    };
    update.verify(&bytes)?;
    Ok(set_pending(app, Some((update, bytes)))?)
}

pub async fn update_now(app: &AppHandle, lane: Option<Lane>) -> Result<(), Box<dyn std::error::Error>> {
    if cfg!(debug_assertions) {
        return Err("A dev build doesn't update".into());
    }
    if let Some(lane) = lane {
        lane.save(&app.state::<Arc<App>>().data_folder)?;
        set_pending(app, None)?;
    }
    download_newer(app).await?;
    if app.state::<PendingUpdate>().version().is_some() {
        return install(app).await;
    }
    Ok(tray::open_panel(app)?)
}

/// The tray icon's dot and the panel's "Restart to update" follow it; None: a lane change drops the other lane's.
pub fn set_pending(app: &AppHandle, update: Option<(Update, Vec<u8>)>) -> tauri::Result<()> {
    let pending = app.state::<PendingUpdate>();
    *pending.0.lock().expect("pending update lock") = update;
    let version = pending.version();
    tray::show_update_ready(app, version.as_deref())?;
    app.state::<Arc<App>>().notify(None, "update-ready", version);
    Ok(())
}

/// Windows: the installer closes the IDE and starts it again with `--restore-session` (`installerArgs`). macOS: the
/// bundle is swapped in place, then opened.
pub async fn install(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let Some((update, bytes)) = app
        .state::<PendingUpdate>()
        .0
        .lock()
        .expect("pending update lock")
        .take()
    else {
        return Ok(());
    };
    tray::close_project_windows(app).await;
    if let Err(e) = update.install(bytes) {
        tray::reopen_project_windows(app)?;
        return Err(e.into());
    }
    if cfg!(target_os = "macos") {
        start_after_exit(&["open", "-b", &app.config().identifier, "--args"])?;
    }
    app.exit(0);
    Ok(())
}

/// Linux: `ide self update` swapped the installation, and its new desktop app, `program`, takes this one's place.
pub async fn restart_updated(app: &AppHandle, program: &Path) -> Result<(), Box<dyn std::error::Error>> {
    tray::close_project_windows(app).await;
    if let Err(e) = start_after_exit(&[&program.to_string_lossy()]) {
        tray::reopen_project_windows(app)?;
        return Err(e.into());
    }
    app.exit(0);
    Ok(())
}

/// A shell waits for this process to exit, since single-instance would hand an earlier launch to it.
fn start_after_exit(command: &[&str]) -> std::io::Result<()> {
    std::process::Command::new("sh")
        .args(["-c", r#"while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; exec "$@""#])
        .arg(std::process::id().to_string())
        .args(command)
        .arg("--restore-session")
        .spawn()?;
    Ok(())
}
