use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// As a window would: the request back as its answer, for project alpha only, the one open.
fn echo_alpha() -> Arc<Relay> {
    Arc::new_cyclic(|relay: &std::sync::Weak<Relay>| {
        let relay = relay.clone();
        Relay::new(move |project, request| {
            if project != "C:/work/alpha" {
                return Err(format!("{project} is open in no IDE window"));
            }
            relay
                .upgrade()
                .unwrap()
                .answer(request["id"].as_u64().unwrap(), Ok(request));
            Ok(())
        })
    })
}

/// Notes in a fresh folder named `name`.
fn fresh_notes(name: &str) -> Arc<Notes> {
    let folder = std::env::temp_dir().join(name);
    let _ = std::fs::remove_dir_all(&folder);
    Arc::new(Notes::new(folder, |_, _| {}))
}

/// The raw HTTP response to one request with `headers` and `body`, to a server answering with token "secret".
fn send(path: &str, headers: &str, body: &str) -> String {
    send_with(fresh_notes("ide-mcp-notes"), path, headers, body)
}

fn send_with(notes: Arc<Notes>, path: &str, headers: &str, body: &str) -> String {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let server = Server {
                token: "secret".into(),
                relay: echo_alpha(),
                notes,
                open_files: Arc::default(),
            };
            tokio::spawn(serve(listener, Arc::new(server)));
            let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
            let request = format!(
                "POST {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n{body}",
                body.len()
            );
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).await.unwrap();
            response
        })
}

fn endpoint(project: &str) -> String {
    let url = Token("secret".into()).shell_environment(project, "k-1")["IDE_MCP_URL"]
        .as_str()
        .unwrap()
        .to_owned();
    url.split_once(&PORT.to_string()).unwrap().1.to_owned()
}

#[test]
fn an_endpoint_names_its_project_and_its_shell_when_it_has_one() {
    let project = "C:/work/alpha".to_owned();
    let path = endpoint(&project);
    let shell = Some("k-1".to_owned());
    assert_eq!(
        read_endpoint(&path),
        Some(Endpoint {
            project: project.clone(),
            shell
        })
    );
    let without_shell = path.replace("/shells/k-1", "");
    assert_eq!(read_endpoint(&without_shell), Some(Endpoint { project, shell: None }));
    assert_eq!(read_endpoint(&path.replace("k-1", "k/../1")), None);
}

/// The text of a tool call's answer, and whether it is an error.
fn call_tool(notes: &Arc<Notes>, path: &str, name: &str, arguments: Value) -> (Value, bool) {
    let call =
        json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}});
    let response = send_with(notes.clone(), path, AUTHORIZED, &call.to_string());
    let body: Value = serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
    let text = body["result"]["content"][0]["text"].as_str().unwrap();
    (
        serde_json::from_str(text).unwrap_or(text.into()),
        body["result"]["isError"] == true,
    )
}

#[test]
fn an_agent_edits_the_projects_snippets_and_its_shells_tasks_item_by_item() {
    let notes = fresh_notes("ide-mcp-notes-edits");
    let path = project_path();
    let (added, _) = call_tool(&notes, &path, "add_snippet", json!({"text": "cargo test"}));
    let id = added[0]["id"].clone();
    call_tool(&notes, &path, "update_snippet", json!({"id": id, "title": "tests"}));
    let (listed, _) = call_tool(&notes, &path, "list_snippets", json!({}));
    assert_eq!(listed, json!([{"id": id, "text": "cargo test", "title": "tests"}]));
    let (gone, failed) = call_tool(&notes, &path, "remove_bookmark", json!({"id": "gone"}));
    assert!(failed && gone.as_str().unwrap().contains("no item"), "{gone}");
    call_tool(
        &notes,
        &path,
        "add_task",
        json!({"text": "read", "state": "in_progress"}),
    );
    assert_eq!(
        notes.read("C:/work/alpha", "tasks/k-1").unwrap()[0]["state"],
        "in_progress"
    );
    let (no_shell, failed) = call_tool(&notes, &path.replace("/shells/k-1", ""), "list_tasks", json!({}));
    assert!(
        failed && no_shell.as_str().unwrap().contains("open a new shell"),
        "{no_shell}"
    );
}

#[test]
fn an_edit_tells_the_agent_when_the_user_cant_see_the_list() {
    let add = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "add_snippet", "arguments": {"text": "cargo test"}}});
    let notes = fresh_notes("ide-mcp-notes-hidden");
    let shown = send_with(notes.clone(), &project_path(), AUTHORIZED, &add.to_string());
    assert!(!shown.contains("can't see"), "{shown}");
    let hidden = send_with(notes, &endpoint("C:/work/beta"), AUTHORIZED, &add.to_string());
    assert!(
        hidden.contains("can't see this list right now: C:/work/beta is open in no IDE window"),
        "{hidden}"
    );
}

fn project_path() -> String {
    endpoint("C:/work/alpha")
}

const AUTHORIZED: &str = "Authorization: Bearer secret\r\n";

#[test]
fn claude_codes_socket_opens_with_the_token_only_and_never_for_a_web_page() {
    let websocket = "Upgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
    let token = "X-Claude-Code-Ide-Authorization: secret\r\n";
    // What follows the headers is no frame, so the opened socket closes and its answer ends.
    let opened = send("/", &format!("{websocket}{token}\r\nno frame"), "");
    assert!(opened.starts_with("HTTP/1.1 101"), "{opened}");
    assert!(opened.contains("sec-websocket-protocol: mcp"), "{opened}");
    let wrong = send("/", &format!("{websocket}{}", token.replace("secret", "guess")), "");
    assert!(wrong.starts_with("HTTP/1.1 401"), "{wrong}");
    let from_page = send("/", &format!("{websocket}{token}Origin: http://evil.example\r\n"), "");
    assert!(from_page.starts_with("HTTP/1.1 403"), "{from_page}");
}

#[test]
fn a_project_endpoint_lists_its_tools_and_names_its_project() {
    let list = send(
        &project_path(),
        AUTHORIZED,
        r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#,
    );
    assert!(list.starts_with("HTTP/1.1 200"), "{list}");
    assert!(list.contains(r#""name":"get_project""#), "{list}");
    let call = r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_project"}}"#;
    assert!(send(&project_path(), AUTHORIZED, call).contains(r#"\"path\":\"C:/work/alpha\""#));
}

#[test]
fn an_editor_tool_goes_to_the_window_holding_the_project_and_fails_when_none_does() {
    let call = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"open_file","arguments":{"line":3}}}"#;
    let opened = send(&project_path(), AUTHORIZED, call);
    assert!(
        opened.contains(r#"\"tool\":\"open_file\""#) && opened.contains(r#"\"line\":3"#),
        "{opened}"
    );
    assert!(opened.contains(r#""isError":false"#), "{opened}");
    let closed = send(&endpoint("C:/work/beta"), AUTHORIZED, call);
    assert!(
        closed.contains(r#""isError":true"#) && closed.contains("open in no IDE window"),
        "{closed}"
    );
}

#[test]
fn initialize_tells_the_agent_when_to_use_the_tools() {
    let initialize = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#;
    let answer = send(&project_path(), AUTHORIZED, initialize);
    assert!(answer.contains(r#""instructions":"The IDE the user runs"#), "{answer}");
    assert!(
        INSTRUCTIONS.len() < 4096,
        "Claude Code cuts the instructions at 4096 characters"
    );
}

/// The result of one JSON-RPC call to a shell's endpoint, or its error.
fn call_method(method: &str, params: Value) -> Value {
    let request = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
    let response = send(&project_path(), AUTHORIZED, &request.to_string());
    let body: Value = serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
    if body["error"].is_null() {
        body["result"].clone()
    } else {
        body["error"].clone()
    }
}

#[test]
fn a_shell_serves_its_skill_whose_digest_and_size_match_the_file() {
    let discovered = call_method("server/discover", json!({}));
    assert_eq!(
        discovered["capabilities"]["extensions"],
        json!({"io.modelcontextprotocol/skills": {}})
    );
    let skill = call_method("skills/list", json!({}))["skills"][0].clone();
    let name = skill["frontmatter"]["name"].as_str().unwrap();
    assert_eq!(skill["uri"], format!("skill://{name}/SKILL.md"));
    assert_eq!(call_method("skills/get", json!({"uri": skill["uri"]}))["skill"], skill);
    let read = call_method("resources/read", json!({"uri": skill["uri"]}));
    let text = read["contents"][0]["text"].as_str().unwrap();
    let digest: String = Sha256::digest(text).iter().map(|byte| format!("{byte:02x}")).collect();
    assert_eq!(
        skill["resources"],
        json!([{"uri": skill["uri"], "digest": format!("sha256:{digest}"), "size": text.len()}])
    );
    let description = skill["frontmatter"]["description"].as_str().unwrap();
    assert!(description.starts_with("Work beside the user's IDE"), "{description}");
    assert_eq!(
        call_method("skills/get", json!({"uri": "skill://other/SKILL.md"}))["code"],
        -32602
    );
}

#[test]
fn a_notification_is_accepted_and_an_unknown_method_is_an_error() {
    let notification = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
    assert!(send(&project_path(), AUTHORIZED, notification).starts_with("HTTP/1.1 202"));
    let unknown = send(
        &project_path(),
        AUTHORIZED,
        r#"{"jsonrpc":"2.0","id":1,"method":"nope"}"#,
    );
    assert!(unknown.contains(r#""error":{"code":-32601"#), "{unknown}");
}

#[test]
fn requests_without_the_token_from_a_web_page_or_to_no_project_are_refused() {
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    assert!(send(&project_path(), "Authorization: Bearer wrong\r\n", body).starts_with("HTTP/1.1 401"));
    let from_page = format!("{AUTHORIZED}Origin: http://evil.example\r\n");
    assert!(send(&project_path(), &from_page, body).starts_with("HTTP/1.1 403"));
    assert!(send("/projects/zz/mcp", AUTHORIZED, body).starts_with("HTTP/1.1 404"));
}

#[test]
fn the_default_endpoint_answers_without_a_token_with_no_tools() {
    let list = send("/mcp", "", r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#);
    assert!(
        list.starts_with("HTTP/1.1 200") && list.contains(r#""tools":[]"#),
        "{list}"
    );
}

#[test]
fn the_registration_reads_a_shells_endpoint_falling_back_to_the_default_one() {
    let registration = Agent::Claude.build_registration("ide");
    assert_eq!(
        registration[8..],
        [
            "${IDE_MCP_URL:-http://127.0.0.1:47300/mcp}",
            "--header",
            "Authorization: Bearer ${IDE_MCP_TOKEN:-none}"
        ]
    );
    assert_eq!(registration[7], Agent::Claude.build_lookup()[3]);
}

#[test]
fn agy_has_the_tools_once_this_version_of_the_plugin_is_enabled() {
    assert_eq!(
        Agent::Agy.build_registration("C:/data/agy-plugin"),
        ["agy", "plugin", "install", "C:/data/agy-plugin"]
    );
    let enabled = format!("Installed plugins:\n- {}", agy::list_plugin_as_enabled());
    assert!(Agent::Agy.is_registered(&enabled));
    assert!(!Agent::Agy.is_registered(&enabled.replace("enabled", "disabled")));
    assert!(!Agent::Agy.is_registered("No plugins installed."));
}

#[test]
fn a_turn_is_told_the_open_file_once() {
    let ask = r#"{"jsonrpc":"2.0","id":1,"method":"ide/turn_context","params":{"conversation":"c"}}"#;
    let told = send(&project_path(), AUTHORIZED, ask);
    assert!(told.contains("No file is open"), "{told}");
    assert!(send("/mcp", "", ask).contains("no method"));
}

#[test]
fn the_ide_command_is_the_installs_own_else_the_running_program() {
    let install = std::env::temp_dir().join("ide-mcp-command");
    let _ = std::fs::remove_dir_all(&install);
    let command = install.join("bin").join(format!("ide{EXE_SUFFIX}"));
    let app = install.join("libexec").join("app");
    assert_eq!(find_ide_command(&app), app);
    std::fs::create_dir_all(install.join("bin")).unwrap();
    std::fs::write(&command, "").unwrap();
    for running in [&app, &install.join("app"), &command] {
        assert_eq!(find_ide_command(running), command);
    }
}
