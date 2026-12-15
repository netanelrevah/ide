// Git's runs, each built here and never from the webview: only the operations the IDE uses, with these flags. A path
// comes after `--` (or inside `HEAD:./…`), so none reads as an option. `--no-optional-locks`: a status's index.lock
// would wake the watcher, which runs the status again.
use crate::runner::Event;
use std::ffi::OsStr;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};

/// Rows the Git page shows per list (src/context/git-section.tsx); the rest only need counting.
const STATUS_ROWS_KEPT: usize = 500;

/// `send`, but a status's entries stop at `STATUS_ROWS_KEPT` per list (a lost .gitignore lists tens of thousands).
/// What was seen follows, before `Exit`, as `## 3 staged, 40000 changes, 40003 files`.
pub fn cap_status(send: impl Fn(Event) + Clone + Send + 'static) -> impl Fn(Event) + Clone + Send + 'static {
    let seen = Arc::new(Mutex::new([0; 3]));
    move |event| match event {
        Event::Stdout { line } if !line.starts_with("## ") => {
            let [staged, changes, files] = &mut *seen.lock().unwrap();
            let is_staged = !matches!(line.as_bytes().first(), Some(b' ' | b'?'));
            let is_change = line.as_bytes().get(1) != Some(&b' ');
            *staged += usize::from(is_staged);
            *changes += usize::from(is_change);
            *files += 1;
            if (is_staged && *staged <= STATUS_ROWS_KEPT) || (is_change && *changes <= STATUS_ROWS_KEPT) {
                send(Event::Stdout { line });
            }
        }
        Event::Exit { .. } => {
            let [staged, changes, files] = *seen.lock().unwrap();
            send(Event::Stdout {
                line: format!("## {staged} staged, {changes} changes, {files} files"),
            });
            send(event);
        }
        _ => send(event),
    }
}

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

/// Where the checked-out branch left its base, as a hash, so a branch's change bars show all its work: the base is
/// `branch.<name>.gh-merge-base` (gh's pull request target) when set, else the remote's default branch, else main or
/// master. HEAD on a detached HEAD or with no base.
pub fn read_branch_base(cwd: &Path) -> String {
    let read = |arguments: &[&str]| {
        read_output(cwd, arguments)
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
        .unwrap_or_else(|| "HEAD".into())
}

/// Fails for a file not in the index (untracked, ignored, outside a repository).
pub fn build_ls_files_pipeline(path: &str) -> Vec<Vec<String>> {
    git(["ls-files", "--error-unmatch", "--", path])
}

/// `base`: `read_branch_base`'s; `path`: project-relative, `/`-separated.
pub fn build_show_base_pipeline(base: &str, path: &str) -> Vec<Vec<String>> {
    git(["show", &format!("{base}:./{path}")])
}

pub fn build_last_commits_pipeline(path: &str) -> Vec<Vec<String>> {
    git([
        "log",
        "--format=%H%x00%an%x00%at%x00%s",
        "--name-only",
        "--relative",
        "--max-count=1000",
        "--",
        path,
    ])
}

pub fn build_check_ignore_pipeline(paths: &[String]) -> Vec<Vec<String>> {
    git(["check-ignore", "--"]
        .into_iter()
        .chain(paths.iter().map(String::as_str)))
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

/// Commits what's staged; `--message` takes the next argument whole, so a message never reads as an option.
pub fn build_commit_pipeline(message: &str) -> Vec<Vec<String>> {
    git(["commit", "--message", message])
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

/// `arguments` (`show --patch`, `apply`, `pop`, `drop`) on the stash `index` places from the newest.
pub fn build_stash_pipeline(arguments: &[&str], index: u32) -> Vec<Vec<String>> {
    let stash = format!("stash@{{{index}}}");
    git(["stash"]
        .into_iter()
        .chain(arguments.iter().copied())
        .chain([stash.as_str()]))
}

/// A branch per line, local and remote: `*` or a space for the checked-out one, its full ref name and how far it is
/// ahead of / behind its upstream, tab-separated.
pub fn build_branch_list_pipeline() -> Vec<Vec<String>> {
    git([
        "branch",
        "--all",
        "--format=%(HEAD)%09%(refname)%09%(upstream:track,nobracket)",
    ])
}

/// `track`: a remote branch gets a local one that follows it.
pub fn build_switch_pipeline(branch: &str, track: bool) -> Vec<Vec<String>> {
    git(["switch"]
        .into_iter()
        .chain(track.then_some("--track"))
        .chain(["--end-of-options", branch]))
}

/// Pushes the checked-out branch to its upstream; `force` only where the remote still holds what was last fetched.
pub fn build_push_pipeline(force: bool) -> Vec<Vec<String>> {
    git(["push"].into_iter().chain(force.then_some("--force-with-lease")))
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

/// git refuses a checkout with changes unless `force`, which loses them.
pub fn build_worktree_remove_pipeline(path: &str, force: bool) -> Vec<Vec<String>> {
    git(["worktree", "remove"]
        .into_iter()
        .chain(force.then_some("--force"))
        .chain(["--", path]))
}

/// The paths of `cwd`'s checkouts, as git writes them (forward slashes on Windows); none outside a repository.
pub fn read_worktree_paths(cwd: &Path) -> Vec<String> {
    read_output(cwd, &build_worktree_list_pipeline()[0][1..])
        .map(|output| {
            output
                .lines()
                .filter_map(|line| line.strip_prefix("worktree "))
                .map(String::from)
                .collect()
        })
        .unwrap_or_default()
}

/// `git <arguments>` in `cwd`, run with no window, its stdout when it succeeds: for answers Rust needs itself.
pub fn read_output(cwd: &Path, arguments: &[impl AsRef<OsStr>]) -> Option<String> {
    let mut command = Command::new("git");
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    let output = command.args(arguments).current_dir(cwd).output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

fn git<'a>(arguments: impl IntoIterator<Item = &'a str>) -> Vec<Vec<String>> {
    let prefix = ["git", "--no-optional-locks", "-c", "core.quotePath=false"];
    vec![prefix.into_iter().chain(arguments).map(String::from).collect()]
}

#[cfg(test)]
#[path = "git_tests.rs"]
mod tests;
