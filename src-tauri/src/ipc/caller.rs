// The page a command came from: its window's label, which every check and state is keyed by, and the app. Tauri gives
// it from the invoking webview; a browser tab's socket will build one of its own.
use crate::tray;
use tauri::ipc::{Channel, JavaScriptChannelId};
use tauri::{AppHandle, Manager, Webview, WebviewWindow};

/// A page's channel, as its arguments name it: output a command sends back while it runs.
pub type ChannelId = JavaScriptChannelId;

pub struct Caller {
    pub label: String,
    pub app: AppHandle,
}

impl Caller {
    pub fn from_webview(webview: &Webview) -> Self {
        Self {
            label: webview.window().label().to_owned(),
            app: webview.app_handle().clone(),
        }
    }

    /// Its native window: None for a browser tab.
    pub fn window(&self) -> Option<WebviewWindow> {
        self.app.get_webview_window(&self.label)
    }

    /// Fails unless `project` is one of the caller's projects.
    pub fn check_project(&self, project: &str) -> Result<(), String> {
        self.app.state::<tray::Windows>().check_project(&self.label, project)
    }

    pub fn channel<T>(&self, id: ChannelId) -> Result<Channel<T>, String> {
        let window = self.window().ok_or_else(|| format!("{}: no such window", self.label))?;
        Ok(id.channel_on(window.as_ref().clone()))
    }
}
