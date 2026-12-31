// Git commands, one per operation the IDE uses: the webview sends the paths, Rust builds and runs git (git.rs).
use super::caller::Caller;
use super::runner::Pipeline;
use crate::git::{
    CommitHash, Operation, Repository, build_abort_pipeline, build_add_pipeline, build_branch_create_pipeline,
    build_branch_delete_pipeline, build_branch_list_pipeline, build_check_ignore_pipeline, build_commit_pipeline,
    build_compare_pipeline, build_diff_numstat_pipeline, build_diff_pipeline, build_fetch_commits_pipeline,
    build_fetch_pipeline, build_hash_pipeline, build_init_pipeline, build_last_commits_pipeline,
    build_ls_files_pipeline, build_parents_pipeline, build_pull_pipeline, build_push_pipeline,
    build_remote_branch_delete_pipeline, build_reset_pipeline, build_restore_pipeline, build_show_base_pipeline,
    build_stash_list_pipeline, build_stash_pipeline, build_stash_push_pipeline, build_status_pipeline,
    build_switch_pipeline, build_worktree_add_detached_pipeline, build_worktree_add_pipeline,
    build_worktree_list_pipeline, build_worktree_remove_pipeline,
};
use crate::github::{
    PullRequests, build_branch_pull_request_list_pipeline, build_pull_request_base_pipeline,
    build_pull_request_checkout_pipeline, build_pull_request_create_pipeline, build_pull_request_list_pipeline,
};
use ide_macros::{call, command};
use std::convert::Infallible;

#[call]
fn call_git_status() -> Pipeline {
    build_status_pipeline()
}

#[call]
fn call_git_diff_numstat(staged: bool) -> Pipeline {
    build_diff_numstat_pipeline(staged)
}

#[call]
fn call_git_diff_base(cwd: &str, path: String) -> Pipeline {
    let repository = Repository::new(cwd);
    build_diff_pipeline(&[&repository.read_branch_base(), &repository.read_head()], &path)
}

#[call]
fn call_git_diff_head(cwd: &str, path: String) -> Pipeline {
    build_diff_pipeline(&[&Repository::new(cwd).read_head()], &path)
}

#[call]
fn call_git_ls_files(path: String) -> Pipeline {
    build_ls_files_pipeline(&path)
}

#[call]
fn call_git_show_base(cwd: &str, path: String) -> Pipeline {
    build_show_base_pipeline(&Repository::new(cwd).read_branch_base(), &path)
}

#[call]
fn call_git_show_head(path: String) -> Pipeline {
    build_show_base_pipeline("HEAD", &path)
}

#[call]
fn call_git_last_commits(path: String) -> Pipeline {
    build_last_commits_pipeline(&path)
}

#[call]
fn call_git_check_ignore(paths: Vec<String>) -> (Pipeline, Vec<u8>) {
    (build_check_ignore_pipeline(), paths.join("\n").into_bytes())
}

#[call]
fn call_git_init() -> Pipeline {
    build_init_pipeline()
}

/// Every change when no `path`.
#[call]
fn call_git_add(path: Option<String>) -> Pipeline {
    build_add_pipeline(path.as_deref())
}

/// Every change when no `path`.
#[call]
fn call_git_reset(path: Option<String>) -> Pipeline {
    build_reset_pipeline(path.as_deref())
}

#[call]
fn call_git_commit(message: Option<String>, amend: bool) -> Pipeline {
    build_commit_pipeline(message.as_deref(), amend)
}

#[call]
fn call_git_restore(path: String) -> Pipeline {
    build_restore_pipeline(&path)
}

#[call]
fn call_git_abort(operation: Operation) -> Pipeline {
    build_abort_pipeline(operation)
}

#[command]
fn read_git_operation(#[project] cwd: String) -> Result<Option<Operation>, Infallible> {
    Ok(Repository::new(cwd).read_operation())
}

#[call]
fn call_git_stash_list() -> Pipeline {
    build_stash_list_pipeline()
}

#[call]
fn call_git_stash_push(message: Option<String>, untracked: bool) -> Pipeline {
    build_stash_push_pipeline(message.as_deref(), untracked)
}

#[call]
fn call_git_parents(hash: CommitHash) -> Pipeline {
    build_parents_pipeline(&hash)
}

#[call]
fn call_git_stash_apply(index: u32) -> Pipeline {
    build_stash_pipeline("apply", index)
}

#[call]
fn call_git_stash_pop(index: u32) -> Pipeline {
    build_stash_pipeline("pop", index)
}

#[call]
fn call_git_stash_drop(index: u32) -> Pipeline {
    build_stash_pipeline("drop", index)
}

#[call]
fn call_git_branch_list(remote: bool) -> Pipeline {
    build_branch_list_pipeline(remote)
}

#[call]
fn call_git_switch(branch: String, track: bool) -> Pipeline {
    build_switch_pipeline(&branch, track)
}

#[call]
fn call_git_push(force: bool) -> Pipeline {
    build_push_pipeline(force)
}

#[call]
fn call_git_fetch() -> Pipeline {
    build_fetch_pipeline()
}

#[call]
fn call_git_pull() -> Pipeline {
    build_pull_pipeline()
}

#[call]
fn call_git_branch_create(branch: String, start: Option<String>) -> Pipeline {
    build_branch_create_pipeline(&branch, start.as_deref())
}

#[call]
fn call_git_branch_delete(branch: String, force: bool) -> Pipeline {
    build_branch_delete_pipeline(&branch, force)
}

#[call]
fn call_git_remote_branch_delete(branch: String) -> Pipeline {
    build_remote_branch_delete_pipeline(&branch)
}

/// `against`: a branch or a hash, the branch's own base when none; `head`: a hash, HEAD when none.
#[call]
fn call_git_compare_base(cwd: &str, against: Option<String>, head: Option<CommitHash>) -> Result<Pipeline, String> {
    let base = Repository::new(cwd).read_compare_base(against.as_deref(), head.as_deref().unwrap_or("HEAD"))?;
    Ok(build_hash_pipeline(&base))
}

/// The last commit when no `head`.
#[call]
fn call_git_compare(base: CommitHash, head: Option<CommitHash>) -> Pipeline {
    build_compare_pipeline(&base, head.as_deref().unwrap_or("HEAD"))
}

#[call]
fn call_git_show_commit(hash: CommitHash, path: String) -> Pipeline {
    build_show_base_pipeline(&hash, &path)
}

#[call]
fn call_git_fetch_commits(hashes: Vec<CommitHash>) -> Pipeline {
    build_fetch_commits_pipeline(&hashes)
}

#[call]
fn call_gh_pull_request_list(group: PullRequests) -> Pipeline {
    build_pull_request_list_pipeline(group)
}

#[call]
fn call_gh_branch_pull_request_list(branch: String) -> Pipeline {
    build_branch_pull_request_list_pipeline(&branch)
}

#[call]
fn call_gh_pull_request_create() -> Pipeline {
    build_pull_request_create_pipeline()
}

#[call]
fn call_gh_pull_request_base() -> Pipeline {
    build_pull_request_base_pipeline()
}

#[call]
fn call_gh_pull_request_checkout(number: u32) -> Pipeline {
    build_pull_request_checkout_pipeline(number)
}

#[call]
fn call_git_worktree_list() -> Pipeline {
    build_worktree_list_pipeline()
}

#[call]
fn call_git_worktree_add(path: String, branch: String) -> Pipeline {
    build_worktree_add_pipeline(&path, &branch)
}

#[call]
fn call_git_worktree_add_detached(path: String, hash: CommitHash) -> Pipeline {
    build_worktree_add_detached_pipeline(&path, &hash)
}

#[call]
fn call_git_worktree_remove(path: String, force: bool) -> Pipeline {
    build_worktree_remove_pipeline(&path, force)
}

/// Lets the window work in `checkout` as in project `cwd` (files, git, the watcher): its editor's checkout. Taken only
/// when git lists it as one of the project's worktrees.
#[command]
fn open_checkout(caller: Caller, #[project] cwd: String, checkout: String) -> Result<(), String> {
    if !Repository::new(&cwd).read_worktree_paths().contains(&checkout) {
        return Err(format!("{checkout}: not a worktree of {cwd}"));
    }
    caller.app.windows.open_checkout(&cwd, checkout);
    Ok(())
}
