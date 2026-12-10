// The editor's answer to an agent's tool call that `mcp_server::Relay` sent it as `mcp-request`.
use crate::mcp_server::Relay;
use serde_json::Value;
use std::sync::Arc;
use tauri::State;

/// `error` set: the tool failed, saying so; else `result` is its answer.
#[tauri::command]
pub fn answer_mcp(relay: State<Arc<Relay>>, id: u64, result: Value, error: Option<String>) {
    relay.answer(id, error.map_or(Ok(result), Err));
}
