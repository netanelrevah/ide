use crate::app::{App, BoxError};
use crate::git::Repository;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Place {
    pub line: u32,
    pub column: u32,
}

/// A file window's file. `folder`: the root its page's commands work in, the file's git root, else its own folder.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowFile {
    pub folder: String,
    in_repository: bool,
    path: String,
    place: Option<Place>,
}

pub fn split_place(argument: &str) -> (&str, Option<Place>) {
    let Some((before_last, last)) = split_number(argument) else {
        return (argument, None);
    };
    match split_number(before_last) {
        Some((path, line)) => (path, Some(Place { line, column: last })),
        None => (before_last, Some(Place { line: last, column: 1 })),
    }
}

fn split_number(text: &str) -> Option<(&str, u32)> {
    let (before, number) = text.rsplit_once(':')?;
    Some((before, number.parse().ok().filter(|number| *number > 0)?))
}

impl App {
    /// A window of the file's editor alone; the file's window, when it has one, comes forward at the new place.
    pub fn open_file(&self, file: &Path, place: Option<Place>) -> Result<(), BoxError> {
        static NEXT_WINDOW: AtomicUsize = AtomicUsize::new(0);
        let file = find_window_file(file, place).map_err(|e| format!("{}: {e}", file.display()))?;
        // The lock isn't held while the window is built: that needs the main thread, where a page's command may wait.
        let mut files = self.window_files.lock().expect("window files lock");
        let open = files.iter_mut().find(|(_, open)| open.path == file.path);
        if let Some((label, open)) = open {
            open.place = place;
            let label = label.clone();
            drop(files);
            self.notify(Some(&label), "window-file-changed", ());
            return self.pages.show(&label);
        }
        let label = format!("file-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
        let title = file.path.clone();
        files.insert(label.clone(), file);
        drop(files);
        self.pages
            .open_file_window(&label, &title)
            .inspect_err(|_| self.forget_window_file(&label))
    }

    pub fn window_file(&self, label: &str) -> Option<WindowFile> {
        self.window_files.lock().expect("window files lock").get(label).cloned()
    }

    pub fn forget_window_file(&self, label: &str) {
        let forgotten = self.window_files.lock().expect("window files lock").remove(label);
        if let Some(file) = forgotten {
            self.watchers.unwatch(label, &file.folder)
        }
    }
}

fn find_window_file(file: &Path, place: Option<Place>) -> Result<WindowFile, BoxError> {
    // A link into a repository opens there. Not on Windows, whose canonical paths (`\\?\`) git doesn't take.
    let file = if cfg!(windows) {
        std::path::absolute(file)?
    } else {
        file.canonicalize()?
    };
    let own_folder = file.parent().ok_or("not a file")?;
    let git_root = Repository::new(own_folder).read_output(&["rev-parse", "--show-toplevel"]);
    let in_repository = git_root.is_some();
    let folder = git_root.map_or_else(|| own_folder.to_owned(), |root| PathBuf::from(root.trim_end()));
    let folder = std::path::absolute(folder)?;
    let path_in_folder = file.canonicalize()?.strip_prefix(folder.canonicalize()?)?.to_owned();
    Ok(WindowFile {
        path: folder.join(path_in_folder).to_string_lossy().into_owned(),
        folder: folder.to_string_lossy().into_owned(),
        in_repository,
        place,
    })
}

#[cfg(test)]
#[path = "file_to_open_tests.rs"]
mod tests;
