// File watcher: one recursive OS watch per project root (ReadDirectoryChangesW on Windows), plus the repository's
// folder when outside it (a worktree's main `.git`) and the folders of git's global files (`crate::git_config`), its debounced batches sorted here into events for the webview: `git-changed`
// (payload: the root), `files-changed` (the folders whose entries changed) and `ignore-changed` (the folders whose
// ignore rules changed). notify drops a buffer overflow silently, so the webview also refreshes on window focus.
use crate::app::App;
use crate::git::Repository;
use crate::git_config;
use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEventBatch, Debouncer, new_debouncer};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A watched root: the windows watching it, once per watch (a project moving windows shows in both for a moment), its
/// watch, and git's files outside it that decide what's ignored in it, with the folders watched for them.
struct Watched {
    windows: Vec<String>,
    /// None while its thread starts it: inotify watches a tree folder by folder, seconds for a large one.
    debouncer: Option<Debouncer<RecommendedWatcher>>,
    outside_files: Vec<PathBuf>,
    outside_folders: HashSet<PathBuf>,
    /// The repository's folder when outside the root: a worktree's HEAD, index and refs are in its main checkout's
    /// `.git`, a project's in a repository above it in the repository's; a reset changes only those.
    outside_repository: Option<PathBuf>,
}

impl Watched {
    fn watch_folders_of(&mut self, files: Vec<PathBuf>) {
        let Some(debouncer) = &mut self.debouncer else { return };
        for folder in files
            .iter()
            .filter_map(|file| file.parent()?.ancestors().find(|ancestor| ancestor.is_dir()))
        {
            if !self.outside_folders.contains(folder)
                && debouncer.watcher().watch(folder, RecursiveMode::NonRecursive).is_ok()
            {
                self.outside_folders.insert(folder.to_path_buf());
            }
        }
        self.outside_files = files;
    }
}

#[derive(Default)]
pub struct Watchers(Mutex<HashMap<String, Watched>>);

/// `folders: None`: every folder may have changed. For `ignore-changed`, "" means every folder.
#[derive(Clone, Serialize)]
struct FoldersChanged {
    cwd: String,
    folders: Option<Vec<String>>,
}

impl Watchers {
    /// Counts `window`'s watch of `cwd` now, so an unwatch sent after it finds it, and starts a new root's on a thread
    /// of its own: a slow start holds neither the caller nor the lock.
    pub fn watch(&self, app: &Arc<App>, window: &str, cwd: String) {
        let mut watched = self.0.lock().unwrap();
        if let Some(Watched { windows, .. }) = watched.get_mut(&cwd) {
            return windows.push(window.into());
        }
        watched.insert(
            cwd.clone(),
            Watched {
                windows: vec![window.into()],
                debouncer: None,
                outside_files: vec![],
                outside_folders: HashSet::new(),
                outside_repository: None,
            },
        );
        let app = app.clone();
        std::thread::spawn(move || {
            if let Err(e) = app.watchers.start(&app, &cwd) {
                eprintln!("watch {cwd}: {e}");
            }
        });
    }

    /// Starts root `cwd`'s watch, kept if it's still watched and not started already (a watch, an unwatch and a
    /// watch again start two).
    fn start(&self, app: &Arc<App>, cwd: &str) -> notify_debouncer_mini::notify::Result<()> {
        let root = cwd.to_owned();
        // Weak: the app holds this watch.
        let weak_app = Arc::downgrade(app);
        let mut debouncer = new_debouncer(Duration::from_millis(200), move |batch: DebounceEventResult| {
            let Some(state) = weak_app.upgrade() else { return };
            let emit = |event: &str, folders: Option<Vec<String>>| {
                let changed = FoldersChanged {
                    cwd: root.clone(),
                    folders,
                };
                state.notify(None, event, changed);
            };
            let files = &state.file_lists; // forgotten on a change: the next Files search lists them again
            let Ok(DebouncedEventBatch::Events(events)) = batch else {
                files.forget(&root);
                emit("files-changed", None);
                emit("ignore-changed", Some(vec!["".into()]));
                state.notify(None, "git-changed", &root);
                return;
            };
            let paths: Vec<_> = events.into_iter().map(|event| event.path).collect();
            let mut sorted = sort(Path::new(&root), &paths);
            let watchers = &state.watchers;
            if watchers.changed_outside(&root, &paths) && !sorted.ignores.contains(&String::new()) {
                sorted.ignores.push("".into());
            }
            if sorted.ignores.contains(&String::new()) {
                watchers.watch_outside(&root); // a config change may have moved core.excludesFile
            }
            if !sorted.folders.is_empty() || !sorted.ignores.is_empty() {
                files.forget(&root);
            }
            if !sorted.folders.is_empty() {
                emit("files-changed", Some(sorted.folders));
            }
            if !sorted.ignores.is_empty() {
                emit("ignore-changed", Some(sorted.ignores));
            }
            if sorted.git || watchers.changed_repository_outside(&root, &paths) {
                state.notify(None, "git-changed", &root);
            }
        })?;
        debouncer.watcher().watch(Path::new(cwd), RecursiveMode::Recursive)?;
        app.file_lists.forget(cwd); // a list kept while nothing watched may be stale
        let common = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
        let outside_repository = Repository::new(cwd)
            .read_output(&common)
            .map(|output| PathBuf::from(output.trim_end()))
            .filter(|folder| {
                !folder.starts_with(cwd) && debouncer.watcher().watch(folder, RecursiveMode::Recursive).is_ok()
            });
        // Dropped outside the lock, when not kept: the debouncer's thread takes it too.
        let _unkept = {
            let mut watched = self.0.lock().unwrap();
            match watched.get_mut(cwd) {
                Some(entry) if entry.debouncer.is_none() => {
                    entry.debouncer = Some(debouncer);
                    entry.outside_repository = outside_repository;
                    None
                }
                _ => Some(debouncer),
            }
        };
        self.watch_outside(cwd);
        Ok(())
    }

    /// Locates git's global files for `root` again and watches the folders of the ones outside it (non-recursive, so
    /// a home folder costs one folder's events). A folder that doesn't exist yet is replaced by its nearest existing
    /// ancestor: that one's new child, the folder or one above it, is a change, and finds the folder again.
    fn watch_outside(&self, root: &str) {
        let files: Vec<_> = git_config::global_config_files()
            .into_iter()
            .chain(Repository::new(root).read_excludes_file())
            .filter(|file| !file.starts_with(root))
            .collect();
        let mut watched = self.0.lock().unwrap();
        if let Some(entry) = watched.get_mut(root) {
            entry.watch_folders_of(files);
        }
    }

    fn changed_outside(&self, root: &str, paths: &[PathBuf]) -> bool {
        self.0.lock().unwrap().get(root).is_some_and(|entry| {
            paths
                .iter()
                .any(|path| entry.outside_files.iter().any(|file| file.starts_with(path)))
        })
    }

    fn changed_repository_outside(&self, root: &str, paths: &[PathBuf]) -> bool {
        self.0.lock().unwrap().get(root).is_some_and(|entry| {
            entry
                .outside_repository
                .as_ref()
                .is_some_and(|folder| paths.iter().any(|path| path.starts_with(folder)))
        })
    }

    /// Drops one of `window`'s watches of `cwd`; another window's stay.
    pub fn unwatch(&self, window: &str, cwd: &str) {
        // Dropped outside the lock: the debouncer's thread takes it too.
        let _gone = {
            let mut watched = self.0.lock().unwrap();
            if watched.get_mut(cwd).is_some_and(|Watched { windows, .. }| {
                if let Some(index) = windows.iter().position(|label| label == window) {
                    windows.swap_remove(index);
                }
                windows.is_empty()
            }) {
                watched.remove(cwd)
            } else {
                None
            }
        };
    }
}

/// A batch's paths inside the root, by what they change. Paths through `target` or `node_modules` change nothing.
#[derive(Debug, Default, PartialEq)]
struct Sorted {
    /// The folders whose entries changed: project-relative, `/`-separated, "" for the root.
    folders: Vec<String>,
    /// Git's view: `.git/` or the working tree.
    git: bool,
    /// The folders whose ignore rules changed: one holding a changed `.gitignore`, "" for every folder
    /// (`.git/info/exclude`, or `.git/config`, which may set `core.excludesFile`).
    ignores: Vec<String>,
}

fn sort(root: &Path, paths: &[PathBuf]) -> Sorted {
    let mut sorted = Sorted::default();
    let add_once = |list: &mut Vec<String>, folder: &str| {
        if !list.iter().any(|known| known == folder) {
            list.push(folder.into());
        }
    };
    for path in paths {
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        let names: Vec<_> = relative
            .components()
            .map(|name| name.as_os_str().to_string_lossy())
            .collect();
        if names.first().is_some_and(|name| name == ".git") {
            sorted.git = true;
            if names[1..] == ["config"] || names[1..] == ["info", "exclude"] {
                add_once(&mut sorted.ignores, "");
            }
        } else if !names.iter().any(|name| name == "target" || name == "node_modules") {
            sorted.git = true;
            let folder = names[..names.len().saturating_sub(1)].join("/");
            if names.last().is_some_and(|name| name == ".gitignore") {
                add_once(&mut sorted.ignores, &folder);
            }
            add_once(&mut sorted.folders, &folder);
        }
    }
    sorted
}

#[cfg(test)]
#[path = "watcher_tests.rs"]
mod tests;
