// Locators for git's own files outside a repository, where git itself looks for them: the global config and the
// global ignore rules.
use std::env;
use std::path::{Path, PathBuf};

/// The home folder as git sees it: `HOME`, else `USERPROFILE` (Git for Windows).
pub fn home() -> Option<PathBuf> {
    env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// Git's XDG folder: `$XDG_CONFIG_HOME/git`, else `~/.config/git`.
pub fn xdg_folder() -> Option<PathBuf> {
    env::var_os("XDG_CONFIG_HOME")
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from)
        .or_else(|| home().map(|home| home.join(".config")))
        .map(|config| config.join("git"))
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

/// `core.excludesFile` as git resolves it in `cwd` (a repository's own config included), else its default, the XDG
/// `ignore`.
pub fn excludes_file(cwd: &Path) -> Option<PathBuf> {
    crate::git::read_output(cwd, &["config", "--path", "--get", "core.excludesFile"])
        .map(|output| PathBuf::from(output.trim_end()))
        .or_else(|| xdg_folder().map(|xdg| xdg.join("ignore")))
}

#[cfg(test)]
#[path = "git_config_tests.rs"]
mod tests;
