// The project's own exclude lists, shared with everyone who works on it: a file or folder is added to or removed from
// `.gitignore`, `.ignore`, ty's and Ruff's, and the rest of the file stays as it was. Only the entry written here is seen
// as excluding it, not a pattern that matches it.
use crate::files::ProjectFiles;
use crate::modules::escape_pattern;
use serde::{Deserialize, Serialize};
use std::io::{Error, ErrorKind, Result};
use std::path::Path;
use toml_edit::{Array, DocumentMut, Item, Table, TableLike, Value};

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum List {
    Gitignore,
    Ignore,
    Ty,
    Ruff,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Exclude {
    pub list: List,
    /// Its file's name.
    pub file: String,
    pub excluded: bool,
}

/// The lists the project can have `path` in: ty's and Ruff's only beside a file that configures them.
pub fn read_excludes(root: &Path, path: &str) -> Result<Vec<Exclude>> {
    let folder = ProjectFiles::new(root).resolve(path)?.is_dir();
    let mut excludes = Vec::new();
    for list in [List::Gitignore, List::Ignore, List::Ty, List::Ruff] {
        let Some(file) = list.file(root) else { continue };
        let text = read_or_empty(&root.join(file))?;
        let excluded = match list {
            List::Gitignore | List::Ignore => text.lines().any(|line| line == ignore_line(path, folder)),
            List::Ty | List::Ruff => {
                let Ok(document) = parse(&text) else { continue };
                let entry = list.entry(path);
                let holds_entry = |array: &Array| array.iter().any(|value| value.as_str() == Some(&entry));
                let arrays = list.keys(file);
                arrays
                    .iter()
                    .any(|keys| find_array(&document, keys).is_some_and(holds_entry))
            }
        };
        excludes.push(Exclude {
            list,
            file: file.into(),
            excluded,
        });
    }
    Ok(excludes)
}

pub fn set_excluded(root: &Path, path: &str, list: List, excluded: bool) -> Result<()> {
    if path.is_empty() || path.contains(['\n', '\r']) {
        return Err(Error::new(ErrorKind::InvalidInput, "not a file or folder"));
    }
    let folder = ProjectFiles::new(root).resolve(path)?.is_dir();
    let file = list
        .file(root)
        .ok_or_else(|| Error::new(ErrorKind::NotFound, "no pyproject.toml"))?;
    let file_path = root.join(file);
    let text = read_or_empty(&file_path)?;
    let edited = match list {
        List::Gitignore | List::Ignore => edit_lines(&text, &ignore_line(path, folder), excluded),
        List::Ty | List::Ruff => edit_arrays(&text, &list.keys(file), &list.entry(path), excluded)?,
    };
    std::fs::write(file_path, edited)
}

impl List {
    /// Its file's name, a tool's own before `pyproject.toml`, which the tool then doesn't read.
    fn file(self, root: &Path) -> Option<&'static str> {
        let names: &[&'static str] = match self {
            Self::Gitignore => return Some(".gitignore"),
            Self::Ignore => return Some(".ignore"),
            Self::Ty => &["ty.toml", "pyproject.toml"],
            Self::Ruff => &[".ruff.toml", "ruff.toml", "pyproject.toml"],
        };
        names.iter().find(|name| root.join(name).is_file()).copied()
    }

    /// The arrays in `file` that exclude, the one to add to first. Ruff's `exclude` replaces its defaults (`.venv`,
    /// `node_modules`…), `extend-exclude` adds to them.
    fn keys(self, file: &str) -> Vec<Vec<&'static str>> {
        let (table, arrays): (&[_], &[&[_]]) = match self {
            Self::Ruff => (&["tool", "ruff"], &[&["extend-exclude"], &["exclude"]]),
            _ => (&["tool", "ty"], &[&["src", "exclude"]]),
        };
        let table = if file == "pyproject.toml" { table } else { &[] };
        arrays.iter().map(|array| [table, array].concat()).collect()
    }

    /// Ruff matches a name without a `/` at any depth.
    fn entry(self, path: &str) -> String {
        match self {
            Self::Ruff if path.contains('/') => glob::Pattern::escape(path),
            Self::Ruff => format!("./{}", glob::Pattern::escape(path)),
            _ => escape_pattern(path),
        }
    }
}

fn ignore_line(path: &str, folder: bool) -> String {
    format!("/{}{}", escape_pattern(path), if folder { "/" } else { "" })
}

fn read_or_empty(file: &Path) -> Result<String> {
    match std::fs::read_to_string(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(String::new()),
        read => read,
    }
}

fn edit_lines(text: &str, line: &str, present: bool) -> String {
    let mut edited: String = text
        .split_inclusive('\n')
        .filter(|existing| existing.trim_end_matches(['\r', '\n']) != line)
        .collect();
    if present {
        let end = if text.contains("\r\n") { "\r\n" } else { "\n" };
        if !edited.is_empty() && !edited.ends_with('\n') {
            edited += end;
        }
        edited += &format!("{line}{end}");
    }
    edited
}

fn parse(text: &str) -> Result<DocumentMut> {
    text.parse().map_err(|e| Error::new(ErrorKind::InvalidData, e))
}

fn find_array<'a>(document: &'a DocumentMut, keys: &[&str]) -> Option<&'a Array> {
    keys.iter()
        .try_fold(document.as_item(), |item, key| item.get(key))?
        .as_array()
}

fn edit_arrays(text: &str, arrays: &[Vec<&str>], entry: &str, present: bool) -> Result<String> {
    let mut document = parse(text)?;
    for (index, keys) in arrays.iter().enumerate() {
        let adding = present && index == 0;
        if !adding && find_array(&document, keys).is_none() {
            continue;
        }
        let array = find_or_add_array(document.as_table_mut(), keys)
            .ok_or_else(|| Error::new(ErrorKind::InvalidData, format!("{} isn't a list", keys.join("."))))?;
        remove(array, entry);
        if adding {
            push(array, entry);
        }
    }
    let edited = document.to_string();
    Ok(if text.contains("\r\n") {
        edited.replace("\r\n", "\n").replace('\n', "\r\n")
    } else {
        edited
    })
}

fn find_or_add_array<'a>(root: &'a mut Table, keys: &[&str]) -> Option<&'a mut Array> {
    let (array, tables) = keys.split_last()?;
    let mut table: &mut dyn TableLike = root;
    for key in tables {
        let added = || {
            let mut table = Table::new();
            table.set_implicit(true);
            Item::Table(table)
        };
        table = table.entry(key).or_insert_with(added).as_table_like_mut()?;
    }
    table
        .entry(array)
        .or_insert_with(|| Item::Value(Array::new().into()))
        .as_array_mut()
}

// toml_edit keeps the comment after an entry's comma in what comes before the next entry, or in the array's trailing: both
// edits below leave it on its line.

fn remove(array: &mut Array, entry: &str) {
    let find = |array: &Array| array.iter().position(|value| value.as_str() == Some(entry));
    while let Some(index) = find(array) {
        let removed = array.remove(index);
        let Some((comment, _)) = split_last_line(prefix(&removed)) else {
            continue;
        };
        match array.get_mut(index) {
            Some(next) => {
                let next_prefix = format!("{comment}{}", prefix(next));
                next.decor_mut().set_prefix(next_prefix);
            }
            None => {
                let trailing = format!("{comment}{}", array.trailing().as_str().unwrap_or_default());
                array.set_trailing(trailing);
            }
        }
    }
}

/// Adds `entry` on its own line where the last one is.
fn push(array: &mut Array, entry: &str) {
    let last_line = array.iter().last().and_then(|last| split_last_line(prefix(last)));
    let Some(indent) = last_line.map(|(_, indent)| indent.to_string()) else {
        return array.push(entry);
    };
    let trailing = array.trailing().as_str().unwrap_or_default().to_string();
    let suffix = array.iter().last().and_then(|last| last.decor().suffix()?.as_str());
    let after = format!("{}{trailing}", suffix.unwrap_or_default());
    let (comment, end) = split_last_line(&after).unwrap_or(("", "\n"));
    if let Some(last) = array.iter_mut().last() {
        last.decor_mut().set_suffix("");
    }
    array.push_formatted(Value::from(entry).decorated(format!("{comment}{indent}"), ""));
    array.set_trailing(end);
    array.set_trailing_comma(true);
}

fn prefix(value: &Value) -> &str {
    value
        .decor()
        .prefix()
        .and_then(|prefix| prefix.as_str())
        .unwrap_or_default()
}

/// The lines before the last, and the last with its newline.
fn split_last_line(space: &str) -> Option<(&str, &str)> {
    space.rfind('\n').map(|at| space.split_at(at))
}

#[cfg(test)]
#[path = "excludes_tests.rs"]
mod tests;
