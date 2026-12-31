use crate::mcp_server::{AGENT_SERVER_NAME, INSTRUCTIONS};
use crate::mcp_stdio::Bridge;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Result};
use std::path::Path;
use std::sync::Mutex;

pub const TURN_CONTEXT: &str = "ide/turn_context";
const PLUGIN_VERSION: &str = "1.0.0";
const SELECTION_SHOWN: usize = 10_000;

pub fn list_plugin_as_enabled() -> String {
    format!("{AGENT_SERVER_NAME} (enabled, {PLUGIN_VERSION})")
}

pub fn write_plugin(folder: &Path, ide_command: &str) -> Result<()> {
    let hook = json!({
        "type": "command",
        "command": format!("\"{ide_command}\" server agy-hook"),
        "timeout": 10,
    });
    let files = [
        (
            "plugin.json",
            json!({
                "name": AGENT_SERVER_NAME,
                "version": PLUGIN_VERSION,
                "description": "The IDE's open file, selection and editor tools, in its shells",
            }),
        ),
        (
            "mcp_config.json",
            json!({"mcpServers": {"ide": {"command": ide_command, "args": ["server", "mcp"]}}}),
        ),
        ("hooks.json", json!({"open-file": {"PreInvocation": [hook]}})),
    ];
    std::fs::create_dir_all(folder)?;
    files
        .into_iter()
        .try_for_each(|(name, content)| std::fs::write(folder.join(name), content.to_string()))
}

pub fn run_hook() -> Result<()> {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let context = serde_json::from_str(&input)
        .ok()
        .filter(|_| std::env::var_os("IDE_MCP_URL").is_some())
        .and_then(|input| ask_turn_context(&Bridge::from_environment()?, &input));
    println!("{}", build_hook_answer(context));
    Ok(())
}

fn ask_turn_context(bridge: &Bridge, input: &Value) -> Option<String> {
    let conversation = input["conversationId"].as_str()?;
    let root = input["rootConversationId"].as_str().unwrap_or_default();
    let is_subagent = !root.is_empty() && root != conversation;
    if input["invocationNum"] != 0 || is_subagent {
        return None;
    }
    let request = json!({"jsonrpc": "2.0", "id": 1, "method": TURN_CONTEXT, "params": {"conversation": conversation}});
    let answer: Value = serde_json::from_str(&bridge.answer(&request.to_string())?).ok()?;
    Some(answer["result"]["text"].as_str()?.into())
}

fn build_hook_answer(context: Option<String>) -> Value {
    match context {
        Some(text) => json!({"injectSteps": [{"systemMessage": {"systemMessage": text}}]}),
        None => json!({}),
    }
}

#[derive(Default)]
pub struct Conversations(Mutex<HashMap<String, String>>);

impl Conversations {
    pub fn tell(&self, conversation: &str, selection_changed: &Value) -> Option<String> {
        let open_file = describe_open_file(&selection_changed["params"]);
        let mut told = self.0.lock().expect("conversations lock");
        match told.insert(conversation.into(), open_file.clone()) {
            None => Some(format!("{INSTRUCTIONS}\n{open_file}")),
            Some(before) => (before != open_file).then_some(open_file),
        }
    }
}

fn describe_open_file(params: &Value) -> String {
    let Some(path) = params["filePath"].as_str() else {
        return "No file is open in the IDE's editor.".into();
    };
    let selected = params["text"].as_str().unwrap_or_default();
    if selected.is_empty() {
        return format!("The IDE's editor shows {path}. The user's request may not be about it.");
    }
    let line = |end: &str| params["selection"][end]["line"].as_u64().unwrap_or_default() + 1;
    let shown: String = selected.chars().take(SELECTION_SHOWN).collect();
    let cut = if shown.len() < selected.len() {
        "\n(cut: read the rest from the file)"
    } else {
        ""
    };
    format!(
        "The IDE's editor shows {path}, with lines {}-{} selected. The user's request may not be about them:\n{shown}{cut}",
        line("start"),
        line("end")
    )
}

#[cfg(test)]
#[path = "agy_tests.rs"]
mod tests;
