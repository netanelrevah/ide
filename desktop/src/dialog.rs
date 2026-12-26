// Native file dialogs, run on the main thread, which owns the windows. rfd's async dialog runs on a thread of its own,
// and its parent shown, hidden and focused from the main thread meanwhile crashed the IDE on heap corruption
// (0xc0000374).
use rfd::FileDialog;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::WebviewWindow;
use tokio::sync::oneshot;

static OPEN: AtomicBool = AtomicBool::new(false);

/// `pick` on a dialog parented to `window`; `None` when cancelled.
pub async fn pick_path(
    window: &WebviewWindow,
    pick: impl FnOnce(FileDialog) -> Option<PathBuf> + Send + 'static,
) -> Option<PathBuf> {
    let (sender, receiver) = oneshot::channel();
    let parent = window.clone();
    window
        .run_on_main_thread(move || {
            OPEN.store(true, Ordering::Relaxed);
            let picked = pick(FileDialog::new().set_parent(&parent));
            OPEN.store(false, Ordering::Relaxed);
            let _ = sender.send(picked);
        })
        .ok()?;
    receiver.await.ok().flatten()
}

/// A dialog is up: its parent losing focus to it, or hiding, would leave the dialog without one.
pub fn is_open() -> bool {
    OPEN.load(Ordering::Relaxed)
}
