// The pages' projects: which window (or browser tab) holds which projects, in tab order, and the recent projects. Every
// change goes through `App::edit_windows`, to be remembered as it happens.
use crate::app::{App, BoxError};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;

/// A recents line holds one project, or the projects a window had together, in tab order, separated by this (no
/// Windows path holds a tab).
const WINDOW_PROJECTS_SEPARATOR: char = '\t';

const RECENT_FILE: &str = "recent-projects.txt";
const RECENT_KEPT: usize = 200;

/// The tray panel's window ("main"), or a browser tab showing the panel (`panel-<n>`).
pub fn is_panel(label: &str) -> bool {
    label == "main" || label.starts_with("panel-")
}

/// A recents line's projects, in tab order.
pub fn projects_of_line(line: &str) -> Vec<&str> {
    line.split(WINDOW_PROJECTS_SEPARATOR).collect()
}

/// The recents edits (line, on top) that a change of the windows makes: drop each changed window's old line, add its
/// new one. A window of two projects or more is one recents line; one that shrinks to a single project drops out, a
/// closed window's stays.
fn recent_lines_changed(before: &ProjectsByWindow, after: &ProjectsByWindow) -> Vec<(String, bool)> {
    let line = |paths: &[String]| paths.join(&WINDOW_PROJECTS_SEPARATOR.to_string());
    after
        .iter()
        .flat_map(|(label, paths)| {
            let old = before.get(label).map_or(&[][..], Vec::as_slice);
            let changed = old != paths.as_slice();
            [(old, false), (paths.as_slice(), true)]
                .into_iter()
                .filter(move |(p, _)| changed && p.len() > 1)
                .map(move |(p, on_top)| (line(p), on_top))
        })
        .collect()
}

impl App {
    /// Recent projects, newest first, one line each in the app data dir.
    pub fn recent_projects(&self) -> Vec<String> {
        let text = std::fs::read_to_string(self.data_file(RECENT_FILE)).unwrap_or_default();
        text.lines().map(String::from).collect()
    }

    /// Drops `path` from the recents, and puts it back on top when `on_top`.
    pub fn edit_recent(&self, path: &str, on_top: bool) -> std::io::Result<()> {
        let mut recent = self.recent_projects();
        recent.retain(|p| p != path);
        if on_top {
            recent.insert(0, path.to_owned())
        }
        recent.truncate(RECENT_KEPT);
        let file = self.data_file(RECENT_FILE);
        std::fs::create_dir_all(file.parent().expect("file in app data dir"))?;
        std::fs::write(file, recent.join("\n"))
    }

    /// Every change to the windows' projects, remembered then rather than when a window closes, which a crash or a kill
    /// skips: the recents, and whatever the pages keep (`Pages::windows_changed`).
    pub fn edit_windows<T>(&self, edit: impl FnOnce(&mut ProjectsByWindow) -> T) -> T {
        let mut windows = self.windows.0.lock().expect("windows lock");
        let before = windows.clone();
        let result = edit(&mut windows);
        for (line, on_top) in recent_lines_changed(&before, &windows) {
            if let Err(e) = self.edit_recent(&line, on_top) {
                eprintln!("remember {line:?}: {e}")
            }
        }
        self.open_files.forget_closed_projects(&windows);
        self.pages.windows_changed(&windows);
        result
    }

    /// The first of `projects` as `open` does, the rest as tabs of its window.
    pub fn open_projects(&self, projects: &[&str], into: Option<&str>) -> Result<(), BoxError> {
        let label = self.open(Path::new(projects[0]), into)?;
        for path in &projects[1..] {
            self.open(Path::new(path), Some(&label))?;
        }
        Ok(())
    }

    /// An open project focuses its window and tab; otherwise it becomes a new tab of `into` (a project window's "+"),
    /// or a new window. Returns the window's label.
    pub fn open(&self, path: &Path, into: Option<&str>) -> Result<String, BoxError> {
        let path = std::path::absolute(path)?.to_string_lossy().into_owned();
        self.edit_recent(&path, true)?;
        // The lock is held while a new window is built, so two opens of one project don't make two windows.
        let (label, new_window) = self.edit_windows(|windows| -> Result<(String, bool), BoxError> {
            if let Some(label) = windows.existing_window_to_show(&path, into) {
                return Ok((label, false));
            }
            let label = self.pages.open_window(&path)?;
            windows.insert(label.clone(), vec![path.clone()]);
            Ok((label, true))
        })?;
        if !new_window {
            self.notify(Some(&label), "show-project", &path);
            self.pages.show(&label)?;
        }
        Ok(label)
    }
}

/// Project window label → its projects in tab order. The webview reads its list from here, so a reload keeps it. Beside
/// it, per project, the worktrees opened as its editor's checkout: roots its window works in too.
#[derive(Default)]
pub struct Windows(pub Mutex<ProjectsByWindow>, Mutex<Checkouts>);

impl Windows {
    /// Whether opening `projects` from `into` takes a new window: no window holds the first, and `into` is no project
    /// window to take it as a tab.
    pub fn needs_new_window(&self, projects: &[&str], into: Option<&str>) -> bool {
        into.is_none_or(is_panel)
            && self
                .0
                .lock()
                .expect("windows lock")
                .window_holding(projects[0])
                .is_none()
    }

    pub fn check_project(&self, window: &str, root: &str) -> Result<(), String> {
        let checkouts = self.1.lock().expect("checkouts lock");
        self.0
            .lock()
            .expect("windows lock")
            .check_project(window, root, &checkouts)
    }

    /// `checkout`, a worktree of `project`, is a root of the windows that hold `project` from now on.
    pub fn open_checkout(&self, project: &str, checkout: String) {
        self.1
            .lock()
            .expect("checkouts lock")
            .entry(project.to_owned())
            .or_default()
            .insert(checkout);
    }
}

/// Project → the worktrees opened as its editor's checkout. Kept per project, not per window, so a project moving to
/// another window keeps them; only the windows holding the project use them.
pub type Checkouts = HashMap<String, HashSet<String>>;

#[derive(Clone, Default)]
pub struct ProjectsByWindow(pub HashMap<String, Vec<String>>);

impl std::ops::Deref for ProjectsByWindow {
    type Target = HashMap<String, Vec<String>>;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl std::ops::DerefMut for ProjectsByWindow {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

impl ProjectsByWindow {
    /// The window already holding `path`; else `into`, a project window (not the panel, "main"), which takes it as its
    /// last tab. None: no window takes it, a new one has to.
    pub fn existing_window_to_show(&mut self, path: &str, into: Option<&str>) -> Option<String> {
        if let Some(label) = self.window_holding(path) {
            return Some(label);
        }
        let into = into.filter(|label| !is_panel(label))?;
        self.entry(into.to_owned()).or_default().push(path.to_owned());
        Some(into.to_owned())
    }

    pub fn window_holding(&self, path: &str) -> Option<String> {
        self.iter()
            .find(|(_, paths)| paths.iter().any(|p| p == path))
            .map(|(label, _)| label.clone())
    }

    /// The webview names the root its files and tools work in; Rust takes only a project open in that window, or one of
    /// its opened checkouts.
    pub fn check_project(&self, label: &str, root: &str, checkouts: &Checkouts) -> Result<(), String> {
        let holds = |p: &String| p == root || checkouts.get(p).is_some_and(|paths| paths.contains(root));
        match self.get(label) {
            Some(projects) if projects.iter().any(holds) => Ok(()),
            _ => Err(format!("{root}: not a project of this window")),
        }
    }

    /// A closed tab: window `label` no longer holds `path`, so opening it again makes a new tab.
    pub fn close(&mut self, label: &str, path: &str) {
        self.entry(label.to_owned()).or_default().retain(|p| p != path);
    }
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
