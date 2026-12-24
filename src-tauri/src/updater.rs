// Updates from GitHub releases: checked at startup, every 6 hours and on a lane change, downloaded silently, installed
// on the panel's "Restart to update".
use crate::app::App;
use crate::config::Config;
use crate::tray;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const LANE_FILE: &str = "update-lane";

/// A lane also gets the newer builds of the lanes above it: CI copies a release's latest.json to every lower lane.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Lane {
    #[default]
    Stable,
    Beta,
    Canary,
}

impl Lane {
    /// Stable is GitHub's latest release, which skips prereleases; beta and canary are fixed-tag prereleases holding
    /// only their latest.json.
    fn endpoint(self) -> &'static str {
        match self {
            Lane::Stable => "https://github.com/netanelrevah/ide/releases/latest/download/latest.json",
            Lane::Beta => "https://github.com/netanelrevah/ide/releases/download/beta/latest.json",
            Lane::Canary => "https://github.com/netanelrevah/ide/releases/download/canary/latest.json",
        }
    }

    pub fn load(app: &AppHandle) -> Lane {
        std::fs::read_to_string(tray::app_data_file(app, LANE_FILE))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    pub fn save(self, app: &AppHandle) -> tauri::Result<()> {
        let file = tray::app_data_file(app, LANE_FILE);
        std::fs::create_dir_all(file.parent().expect("file in app data dir"))?;
        Ok(std::fs::write(file, serde_json::to_string(&self)?)?)
    }
}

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
    let handle = app.clone();
    let updater = app
        .updater_builder()
        .endpoints(vec![Url::parse(Lane::load(app).endpoint())?])?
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
    let newest = [updater.check().await?, from_folder]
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
/// bundle is swapped in place; a shell waits for this process to exit, since single-instance would hand an earlier
/// launch to it, then opens the new one.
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
    #[cfg(target_os = "macos")]
    std::process::Command::new("sh")
        .arg("-c")
        .arg(format!(
            "while kill -0 {} 2>/dev/null; do sleep 0.2; done; open -b {} --args --restore-session",
            std::process::id(),
            app.config().identifier,
        ))
        .spawn()?;
    app.exit(0);
    Ok(())
}
