// IPC: every `#[tauri::command]` the webview can invoke, one file per module, registered here. A sync command runs
// on the main thread and one stuck there stalls them all, so commands are `async` or `(async)` unless order matters.
mod files;
mod git;
mod language_servers;
mod mcp;
mod projects;
mod runner;
mod search;
mod updater;
mod watcher;

pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        files::pick_file,
        files::read_file,
        files::missing_files,
        files::list_dir,
        files::searched_folders,
        files::set_searched,
        files::write_file,
        projects::pick_project,
        projects::open_project,
        projects::recent_projects,
        projects::forget_project,
        projects::reveal_path,
        projects::open_with,
        projects::detect_project,
        projects::window_projects,
        projects::project_windows,
        projects::project_window_at_cursor,
        projects::close_project,
        projects::move_project,
        projects::quit,
        runner::open_terminal,
        runner::attach_terminal,
        runner::project_terminals,
        runner::terminals,
        runner::kill_terminal,
        runner::restart_terminal_core,
        runner::update_terminal_core,
        runner::programs_on_path,
        runner::default_shell,
        runner::write_terminal,
        runner::resize_terminal,
        runner::kill,
        search::call_fd_fzf,
        search::call_rg,
        search::call_ast_grep,
        search::read_search_command_line,
        git::call_git_status,
        git::call_git_diff_numstat,
        git::call_git_diff_head,
        git::call_git_ls_files,
        git::call_git_show_head,
        git::call_git_last_commits,
        git::call_git_check_ignore,
        git::call_git_init,
        git::call_git_add,
        git::call_git_reset,
        git::call_git_commit,
        git::call_git_stash_list,
        git::call_git_stash_push,
        git::call_git_stash_show,
        git::call_git_stash_apply,
        git::call_git_stash_pop,
        git::call_git_stash_drop,
        git::call_git_worktree_list,
        git::call_git_worktree_add,
        git::call_git_worktree_remove,
        git::open_checkout,
        watcher::watch,
        watcher::unwatch,
        language_servers::start_language_server,
        language_servers::write_language_server,
        language_servers::language_server_stderr,
        language_servers::stop_language_server,
        mcp::answer_mcp,
        updater::pending_update,
        updater::install_update,
        updater::update_lane,
        updater::set_update_lane,
    ]
}
