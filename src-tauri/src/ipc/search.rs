// Search bar commands, one per tool: the webview sends the text and the options, Rust builds and runs the pipeline.
use super::runner::call_command;
use crate::search::{
    Build, SearchValues, build_ast_grep_pipeline, build_fd_fzf_pipeline, build_rg_pipeline, read_search_pipeline,
};

call_command!(
    call_fd_fzf(query: String, match_case: bool, path: Option<String>) =>
        build_fd_fzf_pipeline(&query, match_case, path.as_deref())
);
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
