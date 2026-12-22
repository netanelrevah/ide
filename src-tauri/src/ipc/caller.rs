// The page a command came from: its window's label, which every check and state is keyed by, and the app. Tauri gives
// it from the invoking webview; a browser tab's socket builds one of its own.
use crate::{tray, webapp_server};
use serde::Deserialize;
use std::str::FromStr;
use tauri::ipc::{Channel, JavaScriptChannelId};
use tauri::{AppHandle, Manager, Webview, WebviewWindow};

/// How the page's `Channel` serializes: `__CHANNEL__:<id>`.
const CHANNEL_PREFIX: &str = "__CHANNEL__:";

/// A page's channel, as its arguments name it: output a command sends back while it runs. Our own, since Tauri's
/// `JavaScriptChannelId` keeps its id from a socket.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(try_from = "String")]
pub struct ChannelId(pub u32);

impl TryFrom<String> for ChannelId {
    type Error = String;
    fn try_from(value: String) -> Result<Self, String> {
        value
            .strip_prefix(CHANNEL_PREFIX)
            .and_then(|id| id.parse().ok())
            .map(Self)
            .ok_or_else(|| format!("invalid channel {value:?}, expected {CHANNEL_PREFIX}<id>"))
    }
}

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

    /// A window's channel goes through Tauri's IPC, a tab's through its socket.
    pub fn channel<T>(&self, id: ChannelId) -> Result<Channel<T>, String> {
        if let Some(window) = self.window() {
            let id = JavaScriptChannelId::from_str(&format!("{CHANNEL_PREFIX}{}", id.0)).expect("a channel id");
            return Ok(id.channel_on(window.as_ref().clone()));
        }
        self.app
            .try_state::<webapp_server::Sockets>()
            .and_then(|sockets| sockets.channel(&self.label, id))
            .ok_or_else(|| format!("{}: no such window or tab", self.label))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_pages_channel_string() {
        assert_eq!(ChannelId::try_from("__CHANNEL__:42".to_owned()), Ok(ChannelId(42)));
        assert!(ChannelId::try_from("42".to_owned()).is_err());
        assert!(ChannelId::try_from("__CHANNEL__:x".to_owned()).is_err());
    }
}
