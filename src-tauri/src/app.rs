// The app's states, one of each per process, which every command reaches through its caller. The desktop app and
// `ide server run` build the same one, each with its own pages.
use crate::ipc::{Channel, ChannelId};
use crate::language_servers::LanguageServers;
use crate::mcp_server::{Relay, Token};
use crate::notes::Notes;
use crate::runner::Runs;
use crate::search::FileLists;
use crate::shell_integration::ShellIntegration;
use crate::terminals::Terminals;
use crate::tray;
use crate::watcher::Watchers;
use serde::Serialize;
use serde_json::{Value, json};
use std::error::Error;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::AppHandle;

/// The front end the pages show in: the desktop app's windows, or `ide server run`'s browser tabs. A page is known by
/// its label.
pub trait Pages: Send + Sync {
    /// Rust's event `event` for page `target`, or for every page.
    fn notify(&self, target: Option<&str>, event: &str, payload: Value);
    /// Channel `id` of page `label`; None: no such page.
    fn channel(&self, label: &str, id: ChannelId) -> Option<Channel>;
    /// A new window of `projects`, in tab order, which page `opener` asked for.
    fn open(&self, opener: &str, projects: Vec<&str>) -> Result<(), Box<dyn Error + Send + Sync>>;
}

pub struct App {
    /// Tauri's, until the pages are a front end of their own.
    pub handle: AppHandle,
    pub pages: Arc<dyn Pages>,
    pub windows: Arc<tray::Windows>,
    pub runs: Runs,
    pub file_lists: FileLists,
    pub language_servers: LanguageServers,
    pub terminals: Arc<Terminals>,
    pub watchers: Watchers,
    /// The agents' MCP token, which the shells' tools carry.
    pub token: Token,
    pub relay: Arc<Relay>,
    pub notes: Arc<Notes>,
    pub shell_integration: ShellIntegration,
    data_folder: PathBuf,
}

/// The app's data folder as Tauri's `app_data_dir`, so the desktop app and `ide server run` share it: the OS's data
/// folder (`%APPDATA%`, `~/Library/Application Support`, `$XDG_DATA_HOME` or `~/.local/share`) and the identifier.
pub fn data_folder() -> Option<PathBuf> {
    let home = std::env::home_dir();
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        home.map(|home| home.join("Library/Application Support"))
    } else {
        let xdg = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|folder| folder.is_absolute());
        xdg.or_else(|| home.map(|home| home.join(".local/share")))
    };
    Some(base?.join(IDENTIFIER))
}

/// tauri.conf.json's.
const IDENTIFIER: &str = "com.netanelrevah.ide";

impl App {
    /// Its files in `data_folder`.
    pub fn new(handle: &AppHandle, pages: Arc<dyn Pages>, data_folder: PathBuf) -> Result<Self, Box<dyn Error>> {
        let windows = Arc::new(tray::Windows::default());
        let (relaying, holding) = (pages.clone(), windows.clone());
        let relay = Relay::new(move |project, request| {
            let window = holding.0.lock().expect("windows lock").window_holding(project);
            let window = window.ok_or_else(|| format!("{project} is open in no IDE window"))?;
            relaying.notify(Some(&window), "mcp-request", request);
            Ok(())
        });
        let notifying = pages.clone();
        let notes = Notes::new(data_folder.join("projects"), move |project, list| {
            notifying.notify(None, "notes-changed", json!({"project": project, "list": list}))
        });
        Ok(Self {
            handle: handle.clone(),
            pages,
            windows,
            runs: Runs::default(),
            file_lists: FileLists::default(),
            language_servers: LanguageServers::default(),
            terminals: Arc::default(),
            watchers: Watchers::default(),
            token: Token::load(&data_folder.join("mcp-token"))?,
            relay: Arc::new(relay),
            notes: Arc::new(notes),
            shell_integration: ShellIntegration::install(data_folder.join("shell-integration"))?,
            data_folder,
        })
    }

    pub fn data_file(&self, name: &str) -> PathBuf {
        self.data_folder.join(name)
    }

    pub fn notify(&self, target: Option<&str>, event: &str, payload: impl Serialize) {
        match serde_json::to_value(payload) {
            Ok(payload) => self.pages.notify(target, event, payload),
            Err(e) => eprintln!("{event}: {e}"),
        }
    }

    /// On quit, and before the updater's installer, whose `process::exit` skips `RunEvent::Exit`.
    pub fn stop_children(&self) {
        self.runs.kill_all();
        self.language_servers.kill_all();
    }

    /// A closed window or tab. Its shells live on in herdr-core until its projects open again.
    pub fn forget_window(&self, label: &str) {
        self.windows.edit(&self.handle, |windows| windows.remove(label));
        self.terminals.detach(label, None);
        self.language_servers.stop_window(label);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_data_folder_is_tauris() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let identifier = config["identifier"].as_str().unwrap();
        assert_eq!(
            super::data_folder(),
            dirs::data_dir().map(|folder| folder.join(identifier))
        );
    }
}
