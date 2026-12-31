// The editor's answer to an agent's tool call that `mcp_server::Relay` sent it as `mcp-request`, its open file for
// Claude Code, and the tools' registration with Claude Code (the tray panel's settings).
use super::caller::Caller;
use crate::agy;
use crate::claude_code::OpenFile;
use crate::mcp_server::{Agent, find_ide_command};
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

fn run_agent_command(argv: &[String]) -> Result<String, String> {
    let output = spawn(argv, ".", &fresh_environment(), &HashMap::new(), Stdio::null())
        .and_then(Child::wait_with_output)
        .map_err(|e| format!("{}: {e}", argv[0]))?;
    let printed = String::from_utf8_lossy(if output.stderr.is_empty() || output.status.success() {
        &output.stdout
    } else {
        &output.stderr
    });
    let printed = printed.trim().to_owned();
    if output.status.success() {
        Ok(printed)
    } else {
        Err(printed)
    }
}

#[command]
fn agent_registered(agent: Agent) -> Result<bool, Infallible> {
    Ok(run_agent_command(&agent.build_lookup()).is_ok_and(|printed| agent.is_registered(&printed)))
}

#[command]
fn register_agent(caller: Caller, agent: Agent) -> Result<(), String> {
    let plugin = caller.app.data_file("agy-plugin");
    if matches!(agent, Agent::Agy) {
        let running = std::env::current_exe().map_err(|e| e.to_string())?;
        agy::write_plugin(&plugin, &find_ide_command(&running).to_string_lossy()).map_err(|e| e.to_string())?;
    }
    run_agent_command(&agent.build_registration(&plugin.to_string_lossy())).map(drop)
}
