// Git's runs, each built here and never from the webview: only the operations the IDE uses, with these flags. A path
// comes after `--` (or inside `HEAD:./…`), so none reads as an option. `--no-optional-locks`: a status's index.lock
// would wake the watcher, which runs the status again.
use serde::{Deserialize, Serialize};
use std::ffi::OsStr;
use std::path::PathBuf;
use std::process::Command;

pub fn build_status_pipeline() -> Vec<Vec<String>> {
    git([
        "status",
        "--porcelain=v1",
        "--branch",
        "--untracked-files=all",
        "--no-renames",
    ])
}

pub fn build_diff_numstat_pipeline(staged: bool) -> Vec<Vec<String>> {
    git(["diff"]
        .into_iter()
        .chain(staged.then_some("--cached"))
        .chain(["--numstat", "--no-renames"]))
}

/// `revisions`: one (that revision against the worktree) or two (the first against the second), such as
/// `read_branch_base`'s and "HEAD".
pub fn build_diff_pipeline(revisions: &[&str], path: &str) -> Vec<Vec<String>> {
    git(["diff", "--no-ext-diff", "--unified=0"]
        .into_iter()
        .chain(revisions.iter().copied())
        .chain(["--", path]))
}

/// Fails for a file not in the index (untracked, ignored, outside a repository).
pub fn build_ls_files_pipeline(path: &str) -> Vec<Vec<String>> {
    git(["ls-files", "--error-unmatch", "--", path])
}

/// `base`: `read_branch_base`'s; `path`: project-relative, `/`-separated.
pub fn build_show_base_pipeline(base: &str, path: &str) -> Vec<Vec<String>> {
    git(["show", &format!("{base}:./{path}")])
}

/// 200 commits at most: an entry untouched in them makes git read them all, each listing its files.
pub fn build_last_commits_pipeline(path: &str) -> Vec<Vec<String>> {
    git([
        "log",
        "--format=%H%x00%an%x00%at%x00%s",
        "--name-only",
        "--relative",
        "--max-count=200",
        "--",
        path,
    ])
}

/// The paths to check go to its input, a line each: arguments would hit Windows' 32k command line.
pub fn build_check_ignore_pipeline() -> Vec<Vec<String>> {
    git(["check-ignore", "--stdin"])
}

pub fn build_init_pipeline() -> Vec<Vec<String>> {
    git(["init"])
}

/// `path: None` stages everything.
pub fn build_add_pipeline(path: Option<&str>) -> Vec<Vec<String>> {
    match path {
        Some(path) => git(["add", "--", path]),
        None => git(["add", "--all"]),
    }
}

/// `path: None` unstages everything; `reset` also works before the first commit.
pub fn build_reset_pipeline(path: Option<&str>) -> Vec<Vec<String>> {
    match path {
        Some(path) => git(["reset", "--quiet", "--", path]),
        None => git(["reset", "--quiet"]),
    }
}

/// Drops a file's unstaged changes: what's staged of it stays.
pub fn build_restore_pipeline(path: &str) -> Vec<Vec<String>> {
    git(["restore", "--", path])
}

/// Commits what's staged, into the last commit when `amend`; `message: None` keeps the last commit's, or the one git
/// wrote for a merge. `--message` takes the next argument whole, so a message never reads as an option.
pub fn build_commit_pipeline(message: Option<&str>, amend: bool) -> Vec<Vec<String>> {
    git(["commit"]
        .into_iter()
        .chain(amend.then_some("--amend"))
        .chain(message.map_or(vec!["--no-edit"], |message| vec!["--message", message])))
}

/// What stopped halfway for the user to settle, on conflicts mostly.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Operation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

/// Leaves the operation, back to where it started.
pub fn build_abort_pipeline(operation: Operation) -> Vec<Vec<String>> {
    let command = match operation {
        Operation::Merge => "merge",
        Operation::Rebase => "rebase",
        Operation::CherryPick => "cherry-pick",
        Operation::Revert => "revert",
    };
    git([command, "--abort"])
}

/// A stash per line: its hash, age and message, tab-separated, newest first.
pub fn build_stash_list_pipeline() -> Vec<Vec<String>> {
    git(["stash", "list", "--format=%H%x09%cr%x09%gs"])
}

/// Stashes the staged and unstaged changes; `message: None` leaves git's own ("WIP on main: …").
pub fn build_stash_push_pipeline(message: Option<&str>, untracked: bool) -> Vec<Vec<String>> {
    git(["stash", "push"]
        .into_iter()
        .chain(untracked.then_some("--include-untracked"))
        .chain(message.into_iter().flat_map(|message| ["--message", message])))
}

/// `command` (`apply`, `pop`, `drop`) on the stash `index` places from the newest.
pub fn build_stash_pipeline(command: &str, index: u32) -> Vec<Vec<String>> {
    git(["stash", command, &format!("stash@{{{index}}}")])
}

/// Prints the hashes of commit `hash`'s parents, a line each. A stash's: the commit it was made on, its index, then a
/// commit of only its untracked files when it took them.
pub fn build_parents_pipeline(hash: &CommitHash) -> Vec<Vec<String>> {
    git(["rev-parse", &format!("{}^@", hash.0)])
}

/// A branch per line, the local or the `remote` ones, the latest commit's first: `*` or a space for the checked-out one,
/// its full ref name, how far it is ahead of / behind its upstream and its last commit's time, tab-separated.
pub fn build_branch_list_pipeline(remote: bool) -> Vec<Vec<String>> {
    git(["branch", "--sort=-committerdate"]
        .into_iter()
        .chain(remote.then_some("--remotes"))
        .chain(["--format=%(HEAD)%09%(refname)%09%(upstream:track,nobracket)%09%(committerdate:unix)"]))
}

/// `track`: a remote branch gets a local one that follows it.
pub fn build_switch_pipeline(branch: &str, track: bool) -> Vec<Vec<String>> {
    git(["switch"]
        .into_iter()
        .chain(track.then_some("--track"))
        .chain(["--end-of-options", branch]))
}

/// Switches to a new branch `branch` made from `start`, HEAD when none; it follows no other.
pub fn build_branch_create_pipeline(branch: &str, start: Option<&str>) -> Vec<Vec<String>> {
    git(["switch", "--no-track", "--create", branch, "--end-of-options"]
        .into_iter()
        .chain(start))
}

/// Deletes a local branch: git refuses one not merged unless `force`, which loses its commits.
pub fn build_branch_delete_pipeline(branch: &str, force: bool) -> Vec<Vec<String>> {
    git(["branch", "--delete"]
        .into_iter()
        .chain(force.then_some("--force"))
        .chain(["--end-of-options", branch]))
}

/// Deletes `branch` ("origin/fix") on its remote.
pub fn build_remote_branch_delete_pipeline(branch: &str) -> Vec<Vec<String>> {
    let (remote, name) = branch.split_once('/').unwrap_or(("origin", branch));
    let name = format!("refs/heads/{name}");
    git(["push", "--delete", "--end-of-options", remote, &name])
}

/// Fetches every remote, dropping what was deleted there.
pub fn build_fetch_pipeline() -> Vec<Vec<String>> {
    git(["fetch", "--all", "--prune"])
}

/// Merges or rebases as the user's git is set to, never opening an editor.
pub fn build_pull_pipeline() -> Vec<Vec<String>> {
    git(["pull", "--no-edit"])
}

/// Prints `revision`'s hash.
pub fn build_hash_pipeline(revision: &str) -> Vec<Vec<String>> {
    git(["rev-parse", "--verify", "--end-of-options", revision])
}

/// The files changed from `base` to `head`, the worktree when none: a `:… <status>\t<path>` line each, then a
/// `<added>\t<deleted>\t<path>` line each.
pub fn build_compare_pipeline(base: &CommitHash, head: Option<&CommitHash>) -> Vec<Vec<String>> {
    git(["diff", "--raw", "--numstat", "--no-renames", "--relative", base]
        .into_iter()
        .chain(head.map(|head| &**head))
        .chain(["--"]))
}

/// Gets commits by their hashes (a pull request's base and head) with no branch or ref made for them.
pub fn build_fetch_commits_pipeline(hashes: &[CommitHash]) -> Vec<Vec<String>> {
    git(["fetch", "--no-tags", "--no-write-fetch-head", "origin"]
        .into_iter()
        .chain(hashes.iter().map(|hash| &**hash)))
}

/// A commit's full hash, checked as it's parsed: the webview's goes where git would read an option or another revision.
#[derive(Debug, Deserialize)]
#[serde(try_from = "String")]
pub struct CommitHash(String);

impl TryFrom<String> for CommitHash {
    type Error = String;
    fn try_from(hash: String) -> Result<Self, String> {
        match hash.len() >= 40 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            true => Ok(Self(hash)),
            false => Err(format!("{hash}: not a commit's hash")),
        }
    }
}

impl std::ops::Deref for CommitHash {
    type Target = str;
    fn deref(&self) -> &str {
        &self.0
    }
}

/// Pushes the checked-out branch to its upstream, set by the first push; `force` only where the remote still holds what
/// was last fetched.
pub fn build_push_pipeline(force: bool) -> Vec<Vec<String>> {
    git(["-c", "push.autoSetupRemote=true", "push"]
        .into_iter()
        .chain(force.then_some("--force-with-lease")))
}

/// The repository's checkouts, the main one first: a `worktree <path>` line opens each, then `HEAD <hash>` and
/// `branch refs/heads/<name>` or `detached`.
pub fn build_worktree_list_pipeline() -> Vec<Vec<String>> {
    git(["worktree", "list", "--porcelain"])
}

/// A new checkout at `path` on a new branch `branch`, made from HEAD.
pub fn build_worktree_add_pipeline(path: &str, branch: &str) -> Vec<Vec<String>> {
    git(["worktree", "add", "-b", branch, "--", path])
}

/// A new checkout at `path` of the commit `hash`, on no branch.
pub fn build_worktree_add_detached_pipeline(path: &str, hash: &CommitHash) -> Vec<Vec<String>> {
    git(["worktree", "add", "--detach", "--", path, hash])
}

/// git refuses a checkout with changes unless `force`, which loses them.
pub fn build_worktree_remove_pipeline(path: &str, force: bool) -> Vec<Vec<String>> {
    git(["worktree", "remove"]
        .into_iter()
        .chain(force.then_some("--force"))
        .chain(["--", path]))
}

/// The repository `folder` is in, if any: for answers Rust needs itself.
pub struct Repository {
    folder: PathBuf,
}

impl Repository {
    pub fn new(folder: impl Into<PathBuf>) -> Self {
        Self { folder: folder.into() }
    }

    /// `git <arguments>` in the folder, run with no window, its stdout when it succeeds.
    pub fn read_output(&self, arguments: &[impl AsRef<OsStr>]) -> Option<String> {
        let mut command = Command::new("git");
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
        let output = command.args(arguments).current_dir(&self.folder).output().ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /// "HEAD", or in a repository with no commit yet (a branch HEAD names, which holds nothing) the empty tree, so a
    /// diff against it reads each staged file as new. Any other failure stays "HEAD": git's own error. The empty tree's
    /// hash follows the repository's object format; a git too old to name it is SHA-1.
    pub fn read_head(&self) -> String {
        let succeeds = |arguments: &[&str]| self.read_output(arguments).is_some();
        if succeeds(&["rev-parse", "--verify", "--quiet", "HEAD"]) || !succeeds(&["symbolic-ref", "--quiet", "HEAD"]) {
            return "HEAD".into();
        }
        match self
            .read_output(&["rev-parse", "--show-object-format"])
            .as_deref()
            .map(str::trim)
        {
            Some("sha256") => "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
            _ => "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
        }
        .into()
    }

    /// Where the checked-out branch left its base, as a hash, so a branch's change bars show all its work: the base is
    /// `branch.<name>.gh-merge-base` (gh's pull request target) when set, else the remote's default branch, else main
    /// or master. `read_head`'s on a detached HEAD or with no base.
    pub fn read_branch_base(&self) -> String {
        let read = |arguments: &[&str]| {
            self.read_output(arguments)
                .map(|output| output.trim_end().to_string())
                .filter(|output| !output.is_empty())
        };
        read(&["symbolic-ref", "--quiet", "--short", "HEAD"])
            .and_then(|branch| {
                read(&["config", &format!("branch.{branch}.gh-merge-base")])
                    .or_else(|| read(&["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]))
                    .or_else(|| {
                        ["main", "master"]
                            .into_iter()
                            .find(|name| read(&["rev-parse", "--verify", "--quiet", name]).is_some())
                            .map(String::from)
                    })
            })
            .and_then(|base| read(&["merge-base", "--end-of-options", "HEAD", &base]))
            .unwrap_or_else(|| self.read_head())
    }

    /// Where `head` left `against` (a branch, any revision); `read_branch_base`'s when none.
    pub fn read_compare_base(&self, against: Option<&str>, head: &str) -> Result<String, String> {
        let Some(against) = against else {
            return Ok(self.read_branch_base());
        };
        self.read_output(&["merge-base", "--end-of-options", head, against])
            .map(|base| base.trim_end().to_string())
            .ok_or_else(|| format!("{against}: not found, or it shares no commit with this branch"))
    }

    /// Read from the git folder's own marks, as `git status` does: its porcelain format doesn't tell.
    pub fn read_operation(&self) -> Option<Operation> {
        let folder = PathBuf::from(self.read_output(&["rev-parse", "--absolute-git-dir"])?.trim_end());
        [
            ("rebase-merge", Operation::Rebase),
            ("rebase-apply", Operation::Rebase),
            ("MERGE_HEAD", Operation::Merge),
            ("CHERRY_PICK_HEAD", Operation::CherryPick),
            ("REVERT_HEAD", Operation::Revert),
        ]
        .into_iter()
        .find_map(|(mark, operation)| folder.join(mark).exists().then_some(operation))
    }

    /// The paths of its checkouts, as git writes them (forward slashes on Windows); none outside a repository.
    pub fn read_worktree_paths(&self) -> Vec<String> {
        self.read_output(&build_worktree_list_pipeline()[0][1..])
            .map(|output| {
                output
                    .lines()
                    .filter_map(|line| line.strip_prefix("worktree "))
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default()
    }
}

fn git<'a>(arguments: impl IntoIterator<Item = &'a str>) -> Vec<Vec<String>> {
    let prefix = ["git", "--no-optional-locks", "-c", "core.quotePath=false"];
    vec![prefix.into_iter().chain(arguments).map(String::from).collect()]
}

#[cfg(test)]
#[path = "git_tests.rs"]
mod tests;
