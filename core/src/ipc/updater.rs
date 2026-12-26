// Updater commands (tray panel) a browser tab has too: the update lane, the folder beside it and the version. The
// desktop app adds the update itself (desktop/src/commands.rs).
use super::caller::Caller;
use super::commands::Commands;
use crate::config::Config;
use crate::update_lane::Lane;
use serde::de::IgnoredAny;
use std::convert::Infallible;
use std::path::PathBuf;

pub fn add(commands: Commands) -> Commands {
    commands
        .add("update_lane", update_lane)
        .add("update_folder", update_folder)
        .add("plugin:app|version", version)
}

/// `getVersion()` in a browser tab; a window's goes to Tauri's app plugin, which comes before this registry.
fn version(_: Caller, _: IgnoredAny) -> Result<&'static str, Infallible> {
    Ok(crate::VERSION)
}

fn update_lane(caller: Caller, _: IgnoredAny) -> Result<Lane, Infallible> {
    Ok(Lane::load(&caller.app.data_folder))
}

/// config.toml's `[updates] folder`, read next to the lane; None: the lane alone.
fn update_folder(_: Caller, _: IgnoredAny) -> Result<Option<PathBuf>, Infallible> {
    Ok(Config::load().ok().and_then(|config| config.updates.folder))
}
