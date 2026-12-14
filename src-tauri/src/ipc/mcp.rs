// The editor's answer to an agent's tool call that `mcp_server::Relay` sent it as `mcp-request`, and the tools'
// registration with Claude Code (the tray panel's settings).
use crate::mcp_server::{Relay, build_agent_lookup, build_agent_registration};
use crate::runner::{fresh_environment, spawn};
use serde_json::Value;
use std::collections::HashMap;
use std::process::{Child, Stdio};
use std::sync::Arc;
use tauri::State;

/// `error` set: the tool failed, saying so; else `result` is its answer.
#[tauri::command]
pub fn answer_mcp(relay: State<Arc<Relay>>, id: u64, result: Value, error: Option<String>) {
    relay.answer(id, error.map_or(Ok(result), Err));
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

#[tauri::command(async)]
pub fn agent_registered() -> bool {
    run_agent_command(&build_agent_lookup()).is_ok()
}

#[tauri::command(async)]
pub fn register_agent() -> Result<(), String> {
    run_agent_command(&build_agent_registration())
}
