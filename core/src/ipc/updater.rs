// Updater commands (tray panel) a browser tab has too: the update lane, the folder beside it and the version. The
// desktop app adds the update itself (desktop/src/commands.rs).
use super::caller::Caller;
use crate::config::Config;
use crate::update_lane::Lane;
use ide_macros::command;
use serde::de::IgnoredAny;
use std::convert::Infallible;
use std::path::PathBuf;

/// `getVersion()` in a browser tab; a window's goes to Tauri's app plugin, which comes before this registry. Its name
/// there, `plugin:app|version`, can't be a function's, so `commands` adds it.
pub(super) fn version(_: Caller, _: IgnoredAny) -> Result<&'static str, String> {
    Ok(crate::VERSION)
}

#[command]
fn update_lane(caller: Caller) -> Result<Lane, Infallible> {
    Ok(Lane::load(&caller.app.data_folder))
}

/// config.toml's `[updates] folder`, read next to the lane; None: the lane alone.
#[command]
fn update_folder() -> Result<Option<PathBuf>, Infallible> {
    Ok(Config::load().ok().and_then(|config| config.updates.folder))
}
