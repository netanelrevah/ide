// Locators for git's own files outside a repository, where git itself looks for them: the global config and the
// global ignore rules.
use crate::config::{config_home, home};
use crate::git::Repository;
use std::path::PathBuf;

/// Git's XDG folder: `$XDG_CONFIG_HOME/git`, else `~/.config/git`.
pub fn xdg_folder() -> Option<PathBuf> {
    config_home().map(|config| config.join("git"))
}

/// The global config files git reads, present or not: `~/.gitconfig` and the XDG `config`.
pub fn global_config_files() -> Vec<PathBuf> {
    [
        home().map(|home| home.join(".gitconfig")),
        xdg_folder().map(|xdg| xdg.join("config")),
    ]
    .into_iter()
    .flatten()
    .collect()
}

impl Repository {
    /// `core.excludesFile` as git resolves it here (the repository's own config included), else its default, the XDG
    /// `ignore`.
    pub fn read_excludes_file(&self) -> Option<PathBuf> {
        self.read_output(&["config", "--path", "--get", "core.excludesFile"])
            .map(|output| PathBuf::from(output.trim_end()))
            .or_else(|| xdg_folder().map(|xdg| xdg.join("ignore")))
    }
}

#[cfg(test)]
#[path = "git_config_tests.rs"]
mod tests;
