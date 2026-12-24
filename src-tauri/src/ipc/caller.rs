// The page a command came from: its window's label, which every check and state is keyed by, and the app. Tauri gives
// it from the invoking webview; a browser tab's socket builds one of its own.
use crate::app::App;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{Manager, Webview, WebviewWindow};

/// How the page's `Channel` serializes: `__CHANNEL__:<id>`.
pub const CHANNEL_PREFIX: &str = "__CHANNEL__:";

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

/// What a channel carries: a JSON message, or raw bytes (a terminal's output, an ArrayBuffer in the page).
pub enum Body {
    Json(String),
    Raw(Vec<u8>),
}

/// A command's output while it runs, to the page that called it; a window's Tauri channel or a tab's socket fills
/// it in. A page gone drops what's sent.
#[derive(Clone)]
pub struct Channel(Arc<dyn Fn(Body) + Send + Sync>);

impl Channel {
    pub fn new(send: impl Fn(Body) + Send + Sync + 'static) -> Self {
        Self(Arc::new(send))
    }

    pub fn send(&self, message: &impl Serialize) {
        if let Ok(json) = serde_json::to_string(message) {
            (self.0)(Body::Json(json));
        }
    }

    pub fn send_raw(&self, bytes: Vec<u8>) {
        (self.0)(Body::Raw(bytes));
    }

    /// The same channel, cloned: a reattach keeps its tab's.
    pub fn is_same_as(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

pub struct Caller {
    pub label: String,
    pub app: Arc<App>,
}

impl Caller {
    pub fn from_webview(webview: &Webview) -> Self {
        Self {
            label: webview.window().label().to_owned(),
            app: webview.state::<Arc<App>>().inner().clone(),
        }
    }

    /// Its native window: None for a browser tab.
    pub fn window(&self) -> Option<WebviewWindow> {
        self.app.handle.get_webview_window(&self.label)
    }

    /// Fails unless `project` is one of the caller's projects.
    pub fn check_project(&self, project: &str) -> Result<(), String> {
        self.app.windows.check_project(&self.label, project)
    }

    pub fn channel(&self, id: ChannelId) -> Result<Channel, String> {
        self.app
            .pages
            .channel(&self.label, id)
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
