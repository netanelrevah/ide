// The search bar's tools: each pipeline built here, never from the webview, so it runs only these programs with these
// flags. The user's text is always an option's `=` value, one argv entry: never a flag, even with a leading `-`, and
// no shell reads it; the bar's options come as booleans. Dot folders are searched (`.git` isn't); a git-ignored one only
// once `ProjectFiles::set_searched` lists it.

use crate::modules::Inactive;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// What `fd` listed, kept per project and its arguments until the watcher reports a change: a keystroke in Files filters
/// this list (fzf's stdin) instead of walking the tree again.
#[derive(Default)]
pub struct FileLists(Mutex<HashMap<ListKey, Slot>>);

type ListKey = (String, Vec<String>);
type Slot = Arc<Mutex<Option<Arc<Vec<u8>>>>>;

impl FileLists {
    /// The kept list, or what `list` makes of it, kept. Only the walks of the same folder wait for each other (a
    /// keystroke meanwhile waits for the walk instead of making its own); the map is locked just to find the slot. A
    /// change reported during a walk takes the slot out of the map, so the walk's list goes to no one after it.
    pub fn get_or_list(
        &self,
        cwd: &str,
        fd: &[String],
        list: impl FnOnce() -> std::io::Result<Vec<u8>>,
    ) -> std::io::Result<Arc<Vec<u8>>> {
        let key: ListKey = (cwd.to_string(), fd.to_vec());
        let slot = self.0.lock().unwrap().entry(key).or_default().clone();
        let mut kept = slot.lock().unwrap();
        if let Some(files) = &*kept {
            return Ok(files.clone());
        }
        let files = Arc::new(list()?);
        *kept = Some(files.clone());
        Ok(files)
    }

    /// Forgets the project's lists: files were added, removed or ignored.
    pub fn forget(&self, cwd: &str) {
        self.0.lock().unwrap().retain(|(root, _), _| root != cwd);
    }

    pub fn forget_all(&self) {
        self.0.lock().unwrap().clear();
    }
}

/// fd's name here: Debian and Ubuntu install it as `fdfind`.
pub fn fd_program(on_path: impl Fn(&str) -> bool) -> &'static str {
    if cfg!(target_os = "linux") && !on_path("fd") && on_path("fdfind") {
        "fdfind"
    } else {
        "fd"
    }
}

/// The bar's values, as the builders take them; `path` is the folder searched, none for the project. The page sends a
/// tool only the options it has.
#[derive(Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchValues {
    pub path: Option<String>,
    pub query: String,
    #[serde(default)]
    pub match_case: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub regex: bool,
    pub all_modules: bool,
}

pub type Build = fn(&SearchValues, Option<&Inactive>) -> Vec<Vec<String>>;

pub fn build_fd_fzf_pipeline(fd: &str, values: &SearchValues, inactive: Option<&Inactive>) -> Vec<Vec<String>> {
    // Not `--ignore-case`: Ubuntu 22.04's fzf (0.29) has the short names only.
    let case = if values.match_case { "+i" } else { "-i" };
    let mut fd = arguments(&[
        fd,
        "--type",
        "file",
        "--hidden",
        "--exclude=.git",
        "--path-separator",
        "/",
    ]);
    fd.extend(ignore_file_argument(inactive));
    fd.extend(values.path.iter().map(|path| format!("--search-path={path}")));
    vec![fd, arguments(&["fzf", case, &format!("--filter={}", values.query)])]
}

pub fn build_rg_pipeline(values: &SearchValues, inactive: Option<&Inactive>) -> Vec<Vec<String>> {
    let mut argv = arguments(&["rg", "--json", "--hidden", "--glob=!.git", "--path-separator", "/"]);
    argv.push(
        if values.match_case {
            "--case-sensitive"
        } else {
            "--ignore-case"
        }
        .into(),
    );
    if values.whole_word {
        argv.push("--word-regexp".into());
    }
    if !values.regex {
        argv.push("--fixed-strings".into());
    }
    argv.push(format!("--regexp={}", values.query));
    argv.extend(ignore_file_argument(inactive));
    argv.extend(path_arguments(values));
    vec![argv]
}

/// ast-grep takes no ignore file, so each inactive module is an argument.
pub fn build_ast_grep_pipeline(values: &SearchValues, inactive: Option<&Inactive>) -> Vec<Vec<String>> {
    let pattern = format!("--pattern={}", values.query);
    let mut argv = arguments(&["ast-grep", "run", &pattern, "--json=stream"]);
    let patterns = inactive.into_iter().flat_map(|inactive| &inactive.patterns);
    argv.extend(patterns.map(|pattern| format!("{INACTIVE_GLOB}{pattern}")));
    argv.extend(path_arguments(values));
    vec![argv]
}

const INACTIVE_GLOB: &str = "--globs=!";

fn ignore_file_argument(inactive: Option<&Inactive>) -> Option<String> {
    inactive.map(|inactive| format!("--ignore-file={}", inactive.file.display()))
}

fn path_arguments(values: &SearchValues) -> impl Iterator<Item = String> {
    values.path.iter().flat_map(|path| ["--".to_string(), path.clone()])
}

/// The values `build` builds `pipeline` from, its flags in any order: the bar's editable command line runs only a line
/// it could have shown. Tries each `=` value as the query with every option, so the builders stay the one place that
/// knows the flags.
pub fn read_search_pipeline(
    build: Build,
    pipeline: &[Vec<String>],
    path: Option<&str>,
    inactive: Option<&Inactive>,
) -> Option<SearchValues> {
    let wanted = sort_flags(pipeline);
    let queries = pipeline
        .iter()
        .flatten()
        .filter(|argument| !argument.starts_with(INACTIVE_GLOB))
        .filter_map(|argument| argument.split_once('='));
    queries
        .flat_map(|(_, query)| {
            (0..if inactive.is_some() { 16 } else { 8 }).map(move |bits| SearchValues {
                path: path.map(String::from),
                query: query.into(),
                match_case: bits & 1 != 0,
                whole_word: bits & 2 != 0,
                regex: bits & 4 != 0,
                all_modules: bits & 8 != 0,
            })
        })
        .find(|values| sort_flags(&build(values, inactive.filter(|_| !values.all_modules))) == wanted)
}

fn sort_flags(pipeline: &[Vec<String>]) -> Vec<Vec<String>> {
    let mut sorted = pipeline.to_vec();
    for argv in &mut sorted {
        if let Some(flags) = argv.get_mut(1..) {
            flags.sort();
        }
    }
    sorted
}

fn arguments(argv: &[&str]) -> Vec<String> {
    argv.iter().map(|a| a.to_string()).collect()
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod tests;
