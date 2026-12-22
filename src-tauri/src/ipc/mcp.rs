// The editor's answer to an agent's tool call that `mcp_server::Relay` sent it as `mcp-request`, and the tools'
// registration with Claude Code (the tray panel's settings).
use super::caller::Caller;
use super::commands::Commands;
use crate::mcp_server::{Relay, build_agent_lookup, build_agent_registration};
use crate::runner::{fresh_environment, spawn};
use serde::Deserialize;
use serde::de::IgnoredAny;
use serde_json::Value;
use std::collections::HashMap;
use std::convert::Infallible;
use std::process::{Child, Stdio};
use std::sync::Arc;
use tauri::Manager;

pub fn add(commands: Commands) -> Commands {
    commands
        .add_inline("answer_mcp", answer_mcp)
        .add("agent_registered", agent_registered)
        .add("register_agent", register_agent)
}

#[derive(Deserialize)]
struct AnswerArguments {
    id: u64,
    result: Value,
    error: Option<String>,
}

/// `error` set: the tool failed, saying so; else `result` is its answer.
fn answer_mcp(caller: Caller, AnswerArguments { id, result, error }: AnswerArguments) -> Result<(), Infallible> {
    caller
        .app
        .state::<Arc<Relay>>()
        .answer(id, error.map_or(Ok(result), Err));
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

fn agent_registered(_: Caller, _: IgnoredAny) -> Result<bool, Infallible> {
    Ok(run_agent_command(&build_agent_lookup()).is_ok())
}

fn register_agent(_: Caller, _: IgnoredAny) -> Result<(), String> {
    run_agent_command(&build_agent_registration())
}
