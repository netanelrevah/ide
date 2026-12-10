// Files: the editor reads and writes only files inside the project; a path that leads out of it (`..`, a symlink)
// is refused.
use std::io::{Error, ErrorKind, Write};
use std::path::{Path, PathBuf};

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

/// Overwrites an existing file; `inside` resolves only existing paths, so it never creates one. With `expected`, only
/// while the file still holds it: a change made on disk since the editor read it is refused, not lost.
pub fn write(root: &Path, path: &Path, text: &str, expected: Option<&str>) -> std::io::Result<()> {
    let path = inside(root, path)?;
    if expected.is_some_and(|expected| std::fs::read_to_string(&path).ok().as_deref() != Some(expected)) {
        return Err(Error::other(
            "changed on disk, not saved: Ctrl S saves over it, undoing your edits loads it",
        ));
    }
    std::fs::write(path, text)
}

pub fn missing(root: &Path, paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|path| !inside(root, Path::new(path)).is_ok_and(|path| path.is_file()))
        .collect()
}

/// A folder's entries as (name, is a folder): folders first, then files, each by name ignoring case.
pub fn list(root: &Path, path: &Path) -> std::io::Result<Vec<(String, bool)>> {
    let mut entries = std::fs::read_dir(inside(root, path)?)?
        .map(|entry| {
            entry.and_then(|entry| {
                Ok((
                    entry.file_name().to_string_lossy().into_owned(),
                    entry.file_type()?.is_dir(),
                ))
            })
        })
        .collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|(name, folder)| (!folder, name.to_lowercase()));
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
