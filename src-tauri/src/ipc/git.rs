// Git commands, one per operation the IDE uses: the webview sends the paths, Rust builds and runs git (git.rs).
use super::runner::{Started, call_command, start_in_project};
use crate::git::{
    build_add_pipeline, build_branch_list_pipeline, build_check_ignore_pipeline, build_commit_pipeline,
    build_diff_numstat_pipeline, build_diff_pipeline, build_init_pipeline, build_last_commits_pipeline,
    build_ls_files_pipeline, build_push_pipeline, build_reset_pipeline, build_show_base_pipeline,
    build_stash_list_pipeline, build_stash_pipeline, build_stash_push_pipeline, build_status_pipeline,
    build_switch_pipeline, build_worktree_add_pipeline, build_worktree_list_pipeline, build_worktree_remove_pipeline,
    cap_status, read_branch_base, read_worktree_paths,
};
use crate::tray;
use std::path::Path;
use tauri::{State, WebviewWindow};

/// `call_command!`'s shape, with the entries capped before they cross IPC (git.rs `cap_status`).
#[tauri::command(async)]
pub fn call_git_status(
    window: tauri::Window,
    windows: State<tray::Windows>,
    runs: State<crate::runner::Runs>,
    cwd: String,
    events: tauri::ipc::Channel<crate::runner::Event>,
) -> Result<Started, String> {
    start_in_project(
        &window,
        &windows,
        &runs,
        &cwd,
        build_status_pipeline(),
        cap_status(move |e| {
            let _ = events.send(e);
        }),
    )
}
call_command!(call_git_diff_numstat(staged: bool) => build_diff_numstat_pipeline(staged));
call_command!(call_git_diff_base[cwd](path: String) => build_diff_pipeline(&[&read_branch_base(Path::new(&cwd)), "HEAD"], &path));
call_command!(call_git_diff_head(path: String) => build_diff_pipeline(&["HEAD"], &path));
call_command!(call_git_ls_files(path: String) => build_ls_files_pipeline(&path));
call_command!(call_git_show_base[cwd](path: String) => build_show_base_pipeline(&read_branch_base(Path::new(&cwd)), &path));
call_command!(call_git_show_head(path: String) => build_show_base_pipeline("HEAD", &path));
call_command!(call_git_last_commits(path: String) => build_last_commits_pipeline(&path));
call_command!(call_git_check_ignore(paths: Vec<String>) => build_check_ignore_pipeline(&paths));
call_command!(call_git_init() => build_init_pipeline());
call_command!(call_git_add(path: Option<String>) => build_add_pipeline(path.as_deref()));
call_command!(call_git_reset(path: Option<String>) => build_reset_pipeline(path.as_deref()));
call_command!(call_git_commit(message: String) => build_commit_pipeline(&message));
call_command!(call_git_stash_list() => build_stash_list_pipeline());
call_command!(call_git_stash_push(message: Option<String>, untracked: bool) => build_stash_push_pipeline(message.as_deref(), untracked));
call_command!(call_git_stash_show(index: u32) => build_stash_pipeline(&["show", "--patch", "--include-untracked"], index));
call_command!(call_git_stash_apply(index: u32) => build_stash_pipeline(&["apply"], index));
call_command!(call_git_stash_pop(index: u32) => build_stash_pipeline(&["pop"], index));
call_command!(call_git_stash_drop(index: u32) => build_stash_pipeline(&["drop"], index));
call_command!(call_git_branch_list() => build_branch_list_pipeline());
call_command!(call_git_switch(branch: String, track: bool) => build_switch_pipeline(&branch, track));
call_command!(call_git_push(force: bool) => build_push_pipeline(force));
call_command!(call_git_worktree_list() => build_worktree_list_pipeline());
call_command!(call_git_worktree_add(path: String, branch: String) => build_worktree_add_pipeline(&path, &branch));
call_command!(call_git_worktree_remove(path: String, force: bool) => build_worktree_remove_pipeline(&path, force));

/// Lets the window work in `checkout` as in project `cwd` (files, git, the watcher): its editor's checkout. Taken only
/// when git lists it as one of the project's worktrees.
#[tauri::command(async)]
pub fn open_checkout(
    window: WebviewWindow,
    windows: State<tray::Windows>,
    cwd: String,
    checkout: String,
) -> Result<(), String> {
    windows.check_project(window.label(), &cwd)?;
    if !read_worktree_paths(Path::new(&cwd)).contains(&checkout) {
        return Err(format!("{checkout}: not a worktree of {cwd}"));
    }
    windows.open_checkout(&cwd, checkout);
    Ok(())
}
