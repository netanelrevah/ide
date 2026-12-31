// The editor's answer to an agent's tool call that `mcp_server::Relay` sent it as `mcp-request`, its open file for
// Claude Code, and the tools' registration with Claude Code (the tray panel's settings).
use super::caller::Caller;
use crate::claude_code::OpenFile;
use crate::mcp_server::{build_agent_lookup, build_agent_registration};
use crate::runner::{fresh_environment, spawn};
use ide_macros::command;
use serde_json::Value;
use std::collections::HashMap;
use std::convert::Infallible;
use std::process::{Child, Stdio};

/// `error` set: the tool failed, saying so; else `result` is its answer.
#[command(inline)]
fn answer_mcp(caller: Caller, id: u64, result: Value, error: Option<String>) -> Result<(), Infallible> {
    caller.app.relay.answer(id, error.map_or(Ok(result), Err));
    Ok(())
}

/// The editor's file and selection, for the Claude Codes in the project's shells; null: none is open.
#[command(inline)]
fn share_open_file(caller: Caller, #[project] project: String, open_file: Option<OpenFile>) -> Result<(), Infallible> {
    caller.app.open_files.share(&project, open_file);
    Ok(())
}

/// Runs `argv` (a `claude` command) as a shell would find it; fails with what it printed.
fn run_agent_command(argv: &[String]) -> Result<(), String> {
    let output = spawn(argv, ".", &fresh_environment(), &HashMap::new(), Stdio::null())
        .and_then(Child::wait_with_output)
        .map_err(|e| format!("claude: {e}"))?;
    let printed = String::from_utf8_lossy(if output.stderr.is_empty() {
        &output.stdout
    } else {
        &output.stderr
    });
    output
        .status
        .success()
        .then_some(())
        .ok_or_else(|| printed.trim().into())
}

#[command]
fn agent_registered() -> Result<bool, Infallible> {
    Ok(run_agent_command(&build_agent_lookup()).is_ok())
}

#[command]
fn register_agent() -> Result<(), String> {
    run_agent_command(&build_agent_registration())
}
