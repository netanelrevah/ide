// The app's states, one of each per process, which every command reaches through its caller. The desktop app and
// `ide server run` build the same one, each with its own pages.
use crate::claude_code::OpenFiles;
use crate::file_to_open::WindowFile;
use crate::ipc::{Channel, ChannelId};
use crate::language_servers::LanguageServers;
use crate::mcp_server::{Relay, Server, Token};
use crate::modules::Modules;
use crate::notes::Notes;
use crate::runner::Runs;
use crate::search::FileLists;
use crate::shell_integration::ShellIntegration;
use crate::terminals::Terminals;
use crate::watcher::Watchers;
use crate::windows::{ProjectsByWindow, Windows};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::error::Error;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub type BoxError = Box<dyn Error + Send + Sync>;

/// The front end the pages show in: the desktop app's windows, or `ide server run`'s browser tabs. A page is known by
/// its label.
pub trait Pages: Send + Sync {
    /// Rust's event `event` for page `target`, or for every page.
    fn notify(&self, target: Option<&str>, event: &str, payload: Value);
    /// Channel `id` of page `label`; None: no such page.
    fn channel(&self, label: &str, id: ChannelId) -> Option<Channel>;
    /// A new window of `projects`, in tab order, which page `opener` asked for.
    fn open(&self, opener: &str, projects: Vec<&str>) -> Result<(), BoxError>;
    /// A new window for project `path`, shown; its label.
    fn open_window(&self, path: &str) -> Result<String, BoxError>;
    /// A new window `label` for one file (`App::window_file`), shown.
    fn open_file_window(&self, _label: &str, _title: &str) -> Result<(), BoxError> {
        Err("only the desktop app has file windows".into())
    }
    /// Brings window `label` forward.
    fn show(&self, label: &str) -> Result<(), BoxError>;
    /// The windows' projects changed (`App::edit_windows`), with the windows' lock held.
    fn windows_changed(&self, _: &ProjectsByWindow) {}
    /// The panel's Quit.
    fn quit(&self, app: &App);
}

pub struct App {
    pub pages: Arc<dyn Pages>,
    pub windows: Arc<Windows>,
    /// File window label → its file. Apart from `windows`: a file window holds no project, so agents, the recents and the
    /// restored session don't see it.
    pub window_files: Mutex<HashMap<String, WindowFile>>,
    pub runs: Runs,
    pub file_lists: FileLists,
    pub modules: Modules,
    pub language_servers: LanguageServers,
    pub terminals: Arc<Terminals>,
    pub watchers: Watchers,
    /// The agents' MCP token, which the shells' tools carry.
    pub token: Token,
    pub relay: Arc<Relay>,
    pub notes: Arc<Notes>,
    pub open_files: Arc<OpenFiles>,
    pub shell_integration: ShellIntegration,
    pub data_folder: PathBuf,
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
pub const IDENTIFIER: &str = "com.netanelrevah.ide";

impl App {
    /// Its files in `data_folder`.
    pub fn new(pages: Arc<dyn Pages>, data_folder: PathBuf) -> Result<Self, Box<dyn Error>> {
        let windows = Arc::new(Windows::default());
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
            pages,
            windows,
            window_files: Mutex::default(),
            runs: Runs::default(),
            file_lists: FileLists::default(),
            modules: Modules::new(data_folder.join("modules")),
            language_servers: LanguageServers::default(),
            terminals: Arc::default(),
            watchers: Watchers::default(),
            token: Token::load(&data_folder.join("mcp-token"))?,
            relay: Arc::new(relay),
            notes: Arc::new(notes),
            open_files: Arc::default(),
            shell_integration: ShellIntegration::install(data_folder.join("shell-integration"))?,
            data_folder,
        })
    }

    pub fn build_mcp_server(&self) -> Server {
        Server {
            token: self.token.0.clone(),
            relay: self.relay.clone(),
            notes: self.notes.clone(),
            open_files: self.open_files.clone(),
        }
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
        self.edit_windows(|windows| windows.remove(label));
        self.forget_window_file(label);
        self.terminals.detach(label, None);
        self.language_servers.stop_window(label);
    }
}
