// Updates from GitHub releases: checked at startup, every 6 hours and on a lane change, downloaded silently, installed
// on the panel's "Restart to update".
use crate::config::Config;
use crate::tray;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const LANE_FILE: &str = "update-lane";

/// A lane also gets the newer builds of the lanes above it: CI copies a release's latest.json to every lower lane.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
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
        tray::app_data_file(app, LANE_FILE)
            .ok()
            .and_then(|file| std::fs::read_to_string(file).ok())
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    pub fn save(self, app: &AppHandle) -> tauri::Result<()> {
        let file = tray::app_data_file(app, LANE_FILE)?;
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

pub async fn download_newer(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let endpoint = Config::load()?
        .updates
        .endpoint
        .unwrap_or_else(|| Lane::load(app).endpoint().to_owned());
    let handle = app.clone();
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint_url(&endpoint)?])?
        // The Windows installer starts with `process::exit`, which skips `RunEvent::Exit`.
        .on_before_exit(move || crate::stop_children(&handle))
        .build()?;
    let Some(update) = updater.check().await? else {
        return Ok(());
    };
    let pending = app.state::<PendingUpdate>();
    if pending.version().as_ref() == Some(&update.version) {
        return Ok(());
    }
    let bytes = update.download(|_, _| {}, || {}).await?;
    Ok(set_pending(app, Some((update, bytes)))?)
}

/// The plugin takes http (`dangerousInsecureTransportProtocol`) for `npm run local-update`; only from this machine.
fn endpoint_url(endpoint: &str) -> Result<Url, Box<dyn std::error::Error>> {
    let url = Url::parse(endpoint)?;
    if url.scheme() != "https" && !matches!(url.host_str(), Some("localhost" | "127.0.0.1")) {
        return Err(format!("update endpoint {url}: https only, or http on localhost").into());
    }
    Ok(url)
}

/// The tray icon's dot and the panel's "Restart to update" follow it; None: a lane change drops the other lane's.
pub fn set_pending(app: &AppHandle, update: Option<(Update, Vec<u8>)>) -> tauri::Result<()> {
    let pending = app.state::<PendingUpdate>();
    *pending.0.lock().expect("pending update lock") = update;
    let version = pending.version();
    tray::show_update_ready(app, version.as_deref())?;
    app.emit("update-ready", version)
}

/// Windows: the installer closes the IDE and starts it again with `--restore-session` (`installerArgs`). macOS: the
/// bundle is swapped in place; a shell waits for this process to exit, since single-instance would hand an earlier
/// launch to it, then opens the new one.
pub fn install(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let Some((update, bytes)) = app
        .state::<PendingUpdate>()
        .0
        .lock()
        .expect("pending update lock")
        .take()
    else {
        return Ok(());
    };
    update.install(bytes)?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("sh")
        .arg("-c")
        .arg(format!(
            "while kill -0 {} 2>/dev/null; do sleep 0.2; done; open -b {} --args {}",
            std::process::id(),
            app.config().identifier,
            tray::RESTORE_SESSION
        ))
        .spawn()?;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
#[path = "updater_tests.rs"]
mod tests;
