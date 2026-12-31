use super::*;

fn showing(path: &str, text: &str) -> Value {
    let selection = json!({"start": {"line": 2, "character": 0}, "end": {"line": 4, "character": 1}});
    json!({"params": {"filePath": path, "text": text, "selection": selection}})
}

#[test]
fn a_conversation_is_told_how_to_use_the_ide_once_and_the_open_file_when_it_changes() {
    let conversations = Conversations::default();
    let first = conversations.tell("a", &showing("/work/a.rs", "")).unwrap();
    assert!(
        first.starts_with(INSTRUCTIONS) && first.contains("shows /work/a.rs."),
        "{first}"
    );
    assert_eq!(conversations.tell("a", &showing("/work/a.rs", "")), None);
    let selected = conversations.tell("a", &showing("/work/a.rs", "let x = 1;")).unwrap();
    assert!(
        selected.contains("lines 3-5 selected") && selected.ends_with("\nlet x = 1;"),
        "{selected}"
    );
    assert!(!selected.contains(INSTRUCTIONS));
    let closed = conversations
        .tell("a", &json!({"params": {"selection": null}}))
        .unwrap();
    assert!(closed.starts_with("No file is open"), "{closed}");
    assert!(
        conversations
            .tell("b", &showing("/work/a.rs", ""))
            .unwrap()
            .starts_with(INSTRUCTIONS)
    );
}

#[test]
fn a_long_selection_is_cut() {
    let told = describe_open_file(&showing("/work/a.rs", &"é".repeat(SELECTION_SHOWN + 1))["params"]);
    assert_eq!(told.matches('é').count(), SELECTION_SHOWN);
    assert!(told.ends_with("(cut: read the rest from the file)"));
}

#[test]
fn the_hook_asks_nothing_within_a_turn_or_for_a_subagent() {
    let unreachable = Bridge::new("http://127.0.0.1:1/mcp", String::new()).unwrap();
    let within = json!({"conversationId": "a", "rootConversationId": "a", "invocationNum": 1});
    let subagent = json!({"conversationId": "b", "rootConversationId": "a", "invocationNum": 0});
    let ide_closed = json!({"conversationId": "a", "rootConversationId": "a", "invocationNum": 0});
    for input in [within, subagent, ide_closed] {
        assert_eq!(build_hook_answer(ask_turn_context(&unreachable, &input)), json!({}));
    }
}

#[test]
fn the_plugin_runs_the_ide_command_for_its_tools_and_its_hook() {
    let folder = std::env::temp_dir().join("ide-agy-plugin");
    let _ = std::fs::remove_dir_all(&folder);
    write_plugin(&folder, "C:/my ide/ide.exe").unwrap();
    let read = |name| -> Value { serde_json::from_slice(&std::fs::read(folder.join(name)).unwrap()).unwrap() };
    assert_eq!(read("plugin.json")["name"], AGENT_SERVER_NAME);
    assert_eq!(
        read("mcp_config.json")["mcpServers"]["ide"]["command"],
        "C:/my ide/ide.exe"
    );
    assert_eq!(
        read("hooks.json")["open-file"]["PreInvocation"][0]["command"],
        "\"C:/my ide/ide.exe\" server agy-hook"
    );
}
