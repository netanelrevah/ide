use crate::app::{App, BoxError};
use crate::git;
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Place {
    pub line: u32,
    pub column: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileToOpen {
    path_in_project: String,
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
    pub fn open_file(&self, file: &Path, place: Option<Place>) -> Result<(), BoxError> {
        let open_projects: Vec<String> = self
            .windows
            .0
            .lock()
            .expect("windows lock")
            .values()
            .flatten()
            .cloned()
            .collect();
        let (project, path_in_project) = match find_project_holding(file, open_projects) {
            Some(found) => found,
            None => find_project_holding(file, [find_project_folder(file)?])
                .ok_or_else(|| format!("{}: no such file", file.display()))?,
        };
        self.files_to_open
            .lock()
            .expect("files to open lock")
            .insert(project.clone(), FileToOpen { path_in_project, place });
        let label = self.open(Path::new(&project), None)?;
        self.notify(Some(&label), "file-to-open", ());
        Ok(())
    }

    pub fn take_file_to_open(&self, project: &str) -> Option<FileToOpen> {
        self.files_to_open.lock().expect("files to open lock").remove(project)
    }
}

fn find_project_holding(file: &Path, projects: impl IntoIterator<Item = String>) -> Option<(String, String)> {
    let file = file.canonicalize().ok()?;
    projects
        .into_iter()
        .filter_map(|project| {
            let folder = Path::new(&project).canonicalize().ok()?;
            let path_in_project = join_with_slashes(file.strip_prefix(folder).ok()?);
            Some((project, path_in_project))
        })
        .min_by_key(|(_, path_in_project)| path_in_project.len())
}

fn join_with_slashes(path: &Path) -> String {
    let names: Vec<_> = path.iter().map(|name| name.to_string_lossy()).collect();
    names.join("/")
}

fn find_project_folder(file: &Path) -> std::io::Result<String> {
    let file = std::path::absolute(file)?;
    let folder = file.parent().unwrap_or(&file);
    let git_root = git::read_output(folder, &["rev-parse", "--show-toplevel"]);
    let project = git_root.map_or_else(|| folder.to_owned(), |root| PathBuf::from(root.trim_end()));
    Ok(std::path::absolute(project)?.to_string_lossy().into_owned())
}

#[cfg(test)]
#[path = "file_to_open_tests.rs"]
mod tests;
