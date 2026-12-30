// Files: the editor reads and writes only files inside the project; a path that leads out of it (`..`, a symlink)
// is refused.
use std::io::{Error, ErrorKind, Read, Result, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// The files inside `root`; every path is absolute or relative to it.
pub struct ProjectFiles {
    root: PathBuf,
}

impl ProjectFiles {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// `path` resolved, if it exists inside the root.
    pub fn resolve(&self, path: impl AsRef<Path>) -> Result<PathBuf> {
        let (root, path) = (self.root.canonicalize()?, self.root.join(path).canonicalize()?);
        if path.starts_with(&root) {
            Ok(path)
        } else {
            Err(Error::new(ErrorKind::PermissionDenied, "outside the project"))
        }
    }

    /// `path`'s place in its folder, which exists inside the root; its name needn't exist. A `:` in a name leads to
    /// another drive or to a file's alternate stream on Windows.
    fn resolve_place(&self, path: impl AsRef<Path>) -> Result<PathBuf> {
        let path = path.as_ref();
        let name = path
            .file_name()
            .filter(|name| !cfg!(windows) || !name.to_string_lossy().contains(':'))
            .ok_or_else(|| Error::new(ErrorKind::InvalidInput, "not a file name"))?;
        Ok(self.resolve(path.parent().unwrap_or(Path::new("")))?.join(name))
    }

    pub fn read(&self, path: impl AsRef<Path>) -> Result<String> {
        std::fs::read_to_string(self.resolve(path)?)
    }

    /// Removes a file for good: no trash, git keeps the tracked ones.
    pub fn delete(&self, path: impl AsRef<Path>) -> Result<()> {
        std::fs::remove_file(self.resolve(path)?)
    }

    /// Creates an empty file or folder; refused when something is there.
    pub fn create(&self, path: impl AsRef<Path>, folder: bool) -> Result<()> {
        let path = self.resolve_place(path)?;
        if folder {
            std::fs::create_dir(path)
        } else {
            std::fs::File::create_new(path).map(drop)
        }
    }

    /// Refused when `to` exists, unless it's `from` in another case (one file where the disk ignores case).
    pub fn rename(&self, from: impl AsRef<Path>, to: impl AsRef<Path>) -> Result<()> {
        let (from, to) = (self.resolve_place(from)?, self.resolve_place(to)?);
        let only_case_differs = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase()
            && from.canonicalize()? == to.canonicalize().unwrap_or_default();
        if to.symlink_metadata().is_ok() && !only_case_differs {
            return Err(Error::new(ErrorKind::AlreadyExists, "already exists"));
        }
        std::fs::rename(from, to)
    }

    /// Overwrites an existing file; `resolve` takes only existing paths, so it never creates one. With `expected`, only
    /// while the file still holds it: a change made on disk since the editor read it is refused, not lost. The compare
    /// and the write go through one locked handle, so no other locker slips a change between them (the lock is mandatory
    /// on Windows, advisory on Unix: it stops only other lockers).
    pub fn write(&self, path: impl AsRef<Path>, text: &str, expected: Option<&str>) -> Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(self.resolve(path)?)?;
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

    /// Those of `paths` that aren't files inside the root.
    pub fn find_missing(&self, paths: Vec<String>) -> Vec<String> {
        paths
            .into_iter()
            .filter(|path| !self.resolve(path).is_ok_and(|path| path.is_file()))
            .collect()
    }

    /// A folder's entries as (name, is a folder, modified in Unix milliseconds): folders first, then files, each by name
    /// ignoring case.
    pub fn list(&self, path: impl AsRef<Path>) -> Result<Vec<(String, bool, u64)>> {
        let mut entries = std::fs::read_dir(self.resolve(path)?)?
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
            .collect::<Result<Vec<_>>>()?;
        entries.sort_by_key(|(name, folder, _)| (!folder, name.to_lowercase()));
        Ok(entries)
    }

    /// The git-ignored folders the search looks into anyway: the project's `.ignore`'s `!/<folder>/` lines. fd and rg
    /// read `.ignore` before `.gitignore`, so its `!` brings the folder back while `node_modules` and the like stay out.
    pub fn list_searched(&self) -> Vec<String> {
        std::fs::read_to_string(self.root.join(".ignore"))
            .unwrap_or_default()
            .lines()
            .filter_map(|line| Some(line.strip_prefix("!/")?.strip_suffix('/')?.to_string()))
            .collect()
    }

    /// Adds or removes `folder`'s line, keeping the rest of `.ignore`. Creating it also adds it to `.git/info/exclude`:
    /// it is the user's, never a change to commit.
    pub fn set_searched(&self, folder: &str, searched: bool) -> Result<()> {
        if folder.contains(['\n', '\r']) || !self.resolve(folder)?.is_dir() {
            return Err(Error::new(ErrorKind::InvalidInput, "not a folder"));
        }
        let path = self.root.join(".ignore");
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
        if existing.is_err() && self.root.join(".git/info").is_dir() {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.root.join(".git/info/exclude"))?
                .write_all(b"\n/.ignore\n")?;
        }
        std::fs::write(path, lines.iter().map(|l| format!("{l}\n")).collect::<String>())
    }
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
