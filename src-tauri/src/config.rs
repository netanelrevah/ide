// The user's IDE settings, `~/.config/ide/config.toml` on every OS, like git's `~/.config/git/config`; a project's
// `.ide/config.toml` will layer over it. Read on each use, so an edit applies without a restart.
use serde::Deserialize;
use std::env;
use std::path::PathBuf;

/// The home folder as git sees it: `HOME`, else `USERPROFILE` (Git for Windows).
pub fn home() -> Option<PathBuf> {
    env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// `$XDG_CONFIG_HOME`, else `~/.config`: where git and the IDE keep their user config.
pub fn config_home() -> Option<PathBuf> {
    env::var_os("XDG_CONFIG_HOME")
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from)
        .or_else(|| home().map(|home| home.join(".config")))
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub updates: Updates,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Updates {
    /// Replaces the lane's latest.json URL, e.g. a local folder served over http while the repo is private. The
    /// signature is still checked, so it only reaches builds signed with our key.
    pub endpoint: Option<String>,
}

impl Config {
    /// No file: the defaults. A broken one is an error, so a misspelled key doesn't pass for a setting.
    pub fn load() -> Result<Config, Box<dyn std::error::Error>> {
        let Some(file) = config_home().map(|folder| folder.join("ide").join("config.toml")) else {
            return Ok(Config::default());
        };
        match std::fs::read_to_string(file) {
            Ok(text) => Ok(toml::from_str(&text)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
            Err(e) => Err(e.into()),
        }
    }
}

#[cfg(test)]
#[path = "config_tests.rs"]
mod tests;
