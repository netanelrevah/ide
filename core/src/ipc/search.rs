// Search bar commands, one per tool: the webview sends the text and the options, Rust builds and runs the pipeline.
use super::caller::Caller;
use super::commands::Commands;
use super::runner::{Run, Started};
use crate::modules::{Checkout, Inactive};
use crate::runner::{on_path, read_output};
use crate::search::{
    Build, SearchValues, build_ast_grep_pipeline, build_fd_fzf_pipeline, build_rg_pipeline, fd_program,
    read_search_pipeline,
};
use serde::Deserialize;

pub fn add(commands: Commands) -> Commands {
    commands
        .add("call_fd_fzf", call_fd_fzf)
        .add("call_rg", |caller, run| start_search(caller, run, build_rg_pipeline))
        .add("call_ast_grep", |caller, run| {
            start_search(caller, run, build_ast_grep_pipeline)
        })
        .add("read_search_command_line", read_search_command_line)
}

fn start_search(caller: Caller, run: Run<SearchValues>, build: Build) -> Result<Started, String> {
    let inactive = read_inactive(&caller, &run.cwd, run.arguments.all_modules)?;
    run.start(caller, |_, values| build(&values, inactive.as_ref()))
}

/// What the search leaves out, `cwd` checked first: reading it writes a file for the tools.
fn read_inactive(caller: &Caller, cwd: &str, all_modules: bool) -> Result<Option<Inactive>, String> {
    caller.check_project(cwd)?;
    if all_modules {
        return Ok(None);
    }
    caller.app.modules.inactive(&Checkout::new(cwd))
}

fn build_installed_fd_fzf_pipeline(values: &SearchValues, inactive: Option<&Inactive>) -> Vec<Vec<String>> {
    build_fd_fzf_pipeline(fd_program(on_path), values, inactive)
}

/// Files: fzf filters the project's file list, which fd makes once and the watcher's changes clear (`FileLists`). Only
/// fzf runs, reading the list; the webview is shown the whole `fd | fzf` pipeline, which gives the same results and is
/// what its command line edits and writes into the shell.
fn call_fd_fzf(caller: Caller, run: Run<SearchValues>) -> Result<Started, String> {
    let inactive = read_inactive(&caller, &run.cwd, run.arguments.all_modules)?;
    let pipeline = build_installed_fd_fzf_pipeline(&run.arguments, inactive.as_ref());
    let app = caller.app.clone();
    let mut started = run.start_with_input(caller, |cwd, _| {
        let files = app
            .file_lists
            .get_or_list(cwd, &pipeline[0], || read_output(&pipeline[0], cwd))
            .map_err(|e| format!("{:?}: {e}", pipeline[0]))?;
        Ok((pipeline[1..].to_vec(), Some(files.to_vec())))
    })?;
    started.pipeline = pipeline;
    Ok(started)
}

#[derive(Deserialize)]
struct CommandLine {
    cwd: String,
    command: String,
    pipeline: Vec<Vec<String>>,
    path: Option<String>,
}

/// The values `command` (one of the above) takes to run the edited command line's `pipeline` in folder `path`; none
/// when it doesn't build it. It runs nothing.
fn read_search_command_line(
    caller: Caller,
    CommandLine {
        cwd,
        command,
        pipeline,
        path,
    }: CommandLine,
) -> Result<Option<SearchValues>, String> {
    let inactive = read_inactive(&caller, &cwd, false)?;
    let build: Build = match command.as_str() {
        "call_fd_fzf" => build_installed_fd_fzf_pipeline,
        "call_rg" => build_rg_pipeline,
        "call_ast_grep" => build_ast_grep_pipeline,
        _ => return Ok(None),
    };
    Ok(read_search_pipeline(
        build,
        &pipeline,
        path.as_deref(),
        inactive.as_ref(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_runs_folder_channel_and_only_the_options_its_tool_has() {
        let run: Run<SearchValues> = serde_json::from_value(serde_json::json!({
            "cwd": "C:/project", "events": "__CHANNEL__:3",
            "query": "fn", "matchCase": true, "allModules": false, "path": null,
        }))
        .unwrap();
        assert_eq!(run.cwd, "C:/project");
        let expected = SearchValues {
            query: "fn".into(),
            match_case: true,
            ..Default::default()
        };
        assert_eq!(run.arguments, expected);
    }
}
