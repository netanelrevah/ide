// Files: the editor reads and writes only files inside the project; a path that leads out of it (`..`, a symlink)
// is refused.
use std::io::{Error, ErrorKind, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// `path` (absolute, or relative to `root`) resolved, if it lies inside `root`.
pub fn inside(root: &Path, path: &Path) -> std::io::Result<PathBuf> {
    let (root, path) = (root.canonicalize()?, root.join(path).canonicalize()?);
    if path.starts_with(&root) {
        Ok(path)
    } else {
        Err(Error::new(ErrorKind::PermissionDenied, "outside the project"))
    }
}

pub fn read(root: &Path, path: &Path) -> std::io::Result<String> {
    std::fs::read_to_string(inside(root, path)?)
}

/// Removes a file for good: no trash, git keeps the tracked ones.
pub fn delete(root: &Path, path: &Path) -> std::io::Result<()> {
    std::fs::remove_file(inside(root, path)?)
}

/// Overwrites an existing file; `inside` resolves only existing paths, so it never creates one. With `expected`, only
/// while the file still holds it: a change made on disk since the editor read it is refused, not lost. The compare and
/// the write go through one locked handle, so no other locker slips a change between them (the lock is mandatory on
/// Windows, advisory on Unix: it stops only other lockers).
pub fn write(root: &Path, path: &Path, text: &str, expected: Option<&str>) -> std::io::Result<()> {
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(inside(root, path)?)?;
    file.lock()?;
    if let Some(expected) = expected {
        let mut current = String::new();
        if file.read_to_string(&mut current).is_err() || current != expected {
            return Err(Error::other(
                "changed on disk, not saved: Ctrl S saves over it, undoing your edits loads it",
            ));
        }
        file.rewind()?;
    }
    file.set_len(0)?;
    file.write_all(text.as_bytes())
}

pub fn missing(root: &Path, paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|path| !inside(root, Path::new(path)).is_ok_and(|path| path.is_file()))
        .collect()
}

/// A folder's entries as (name, is a folder, modified in Unix milliseconds): folders first, then files, each by name
/// ignoring case.
pub fn list(root: &Path, path: &Path) -> std::io::Result<Vec<(String, bool, u64)>> {
    let mut entries = std::fs::read_dir(inside(root, path)?)?
        .map(|entry| {
            entry.and_then(|entry| {
                let metadata = entry.metadata()?;
                let modified = metadata.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default();
                Ok((
                    entry.file_name().to_string_lossy().into_owned(),
                    metadata.is_dir(),
                    modified.as_millis() as u64,
                ))
            })
        })
        .collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|(name, folder, _)| (!folder, name.to_lowercase()));
    Ok(entries)
}

/// The git-ignored folders the search looks into anyway: the project's `.ignore`'s `!/<folder>/` lines. fd and rg read
/// `.ignore` before `.gitignore`, so its `!` brings the folder back while `node_modules` and the like stay out.
pub fn searched(root: &Path) -> Vec<String> {
    std::fs::read_to_string(root.join(".ignore"))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| Some(line.strip_prefix("!/")?.strip_suffix('/')?.to_string()))
        .collect()
}

/// Adds or removes `folder`'s line, keeping the rest of `.ignore`. Creating it also adds it to `.git/info/exclude`: it
/// is the user's, never a change to commit.
pub fn set_searched(root: &Path, folder: &str, searched: bool) -> std::io::Result<()> {
    if folder.contains(['\n', '\r']) || !inside(root, Path::new(folder))?.is_dir() {
        return Err(Error::new(ErrorKind::InvalidInput, "not a folder"));
    }
    let path = root.join(".ignore");
    let existing = std::fs::read_to_string(&path);
    let line = format!("!/{folder}/");
    let mut lines: Vec<&str> = existing
        .as_deref()
        .unwrap_or_default()
        .lines()
        .filter(|l| *l != line)
        .collect();
    if searched {
        lines.push(&line);
    }
    if existing.is_err() && root.join(".git/info").is_dir() {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(root.join(".git/info/exclude"))?
            .write_all(b"\n/.ignore\n")?;
    }
    std::fs::write(path, lines.iter().map(|l| format!("{l}\n")).collect::<String>())
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
