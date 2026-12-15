// Search bar commands, one per tool: the webview sends the text and the options, Rust builds and runs the pipeline.
use super::runner::{Started, call_command, start_in_project};
use crate::runner::{Runs, read_output};
use crate::search::{
    Build, FileLists, SearchValues, build_ast_grep_pipeline, build_fd_fzf_pipeline, build_rg_pipeline,
    read_search_pipeline,
};

/// Files: fzf filters the project's file list, which fd makes once and the watcher's changes clear (`FileLists`). Only
/// fzf runs, reading the list; the webview is shown the whole `fd | fzf` pipeline, which gives the same results and is
/// what its command line edits and writes into the shell.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)] // window, states, cwd and channel come before the tool's own
pub fn call_fd_fzf(
    window: tauri::Window,
    windows: tauri::State<crate::tray::Windows>,
    runs: tauri::State<Runs>,
    lists: tauri::State<FileLists>,
    cwd: String,
    query: String,
    match_case: bool,
    path: Option<String>,
    events: tauri::ipc::Channel<Vec<crate::runner::Event>>,
) -> Result<Started, String> {
    windows.check_project(window.label(), &cwd)?;
    let pipeline = build_fd_fzf_pipeline(&query, match_case, path.as_deref());
    let files = lists
        .get_or_list(&cwd, path.as_deref(), || read_output(&pipeline[0], &cwd))
        .map_err(|e| format!("{:?}: {e}", pipeline[0]))?;
    let run = pipeline[1..].to_vec();
    let mut started = start_in_project(&window, &windows, &runs, &cwd, run, Some(files.to_vec()), events)?;
    started.pipeline = pipeline;
    Ok(started)
}

call_command!(
    call_rg(query: String, match_case: bool, whole_word: bool, regex: bool, path: Option<String>) =>
        build_rg_pipeline(&query, match_case, whole_word, regex, path.as_deref())
);
call_command!(
    call_ast_grep(query: String, path: Option<String>) => build_ast_grep_pipeline(&query, path.as_deref())
);

/// The values `command` (one of the above) takes to run the edited command line's `pipeline` in folder `path`; none
/// when it doesn't build it. It runs nothing.
#[tauri::command(async)]
pub fn read_search_command_line(
    command: String,
    pipeline: Vec<Vec<String>>,
    path: Option<String>,
) -> Option<SearchValues> {
    let build: Build = match command.as_str() {
        "call_fd_fzf" => |v| build_fd_fzf_pipeline(&v.query, v.match_case, v.path.as_deref()),
        "call_rg" => |v| build_rg_pipeline(&v.query, v.match_case, v.whole_word, v.regex, v.path.as_deref()),
        "call_ast_grep" => |v| build_ast_grep_pipeline(&v.query, v.path.as_deref()),
        _ => return None,
    };
    read_search_pipeline(build, &pipeline, path.as_deref())
}
