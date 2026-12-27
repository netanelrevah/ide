use super::*;
use crate::mcp_server::Token;
use std::process::{Child, Command, Stdio};

fn open_file(path: &str, selected_text: &str) -> Option<OpenFile> {
    let end = 3 + selected_text.len();
    let (start, end) = (json!({"line": 2, "column": 3}), json!({"line": 2, "column": end}));
    let file = json!({"path": path, "selected_text": selected_text, "start": start, "end": end});
    Some(serde_json::from_value(file).unwrap())
}

/// A process that waits, with the environment of a shell of `project`.
fn start_in_shell_of(project: &str) -> Child {
    let environment = Token("secret".into()).shell_environment(project, "k-1");
    let variables = environment.as_object().unwrap().iter();
    Command::new("git")
        .args(["hash-object", "--stdin"])
        .envs(variables.map(|(name, value)| (name, value.as_str().unwrap())))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap()
}

#[test]
fn an_open_file_is_told_with_lines_from_0() {
    let told = describe_open_file(open_file("/work/a.rs", "main"));
    assert_eq!(told["method"], "selection_changed");
    let (start, end) = (json!({"line": 1, "character": 2}), json!({"line": 1, "character": 6}));
    assert_eq!(
        told["params"]["selection"],
        json!({"start": start, "end": end, "isEmpty": false})
    );
    assert_eq!(told["params"]["text"], "main");
    let caret_only = describe_open_file(open_file("/work/a.rs", ""));
    assert_eq!(caret_only["params"]["selection"]["isEmpty"], true);
}

#[test]
fn a_lock_file_is_written_only_beside_claude_codes_own_files() {
    let config = std::env::temp_dir().join("ide-claude-lock");
    let _ = std::fs::remove_dir_all(&config);
    write_lock_file(&config.join("ide"), "secret").unwrap();
    assert!(!config.exists());
    std::fs::create_dir(&config).unwrap();
    write_lock_file(&config.join("ide"), "secret").unwrap();
    let lock = std::fs::read_to_string(config.join(format!("ide/{PORT}.lock"))).unwrap();
    let lock: Value = serde_json::from_str(&lock).unwrap();
    assert_eq!(
        (&lock["pid"], &lock["authToken"]),
        (&json!(std::process::id()), &json!("secret"))
    );
}

#[tokio::test]
async fn a_claude_is_told_its_own_projects_open_file_and_when_the_project_closes() {
    let open_files = Arc::new(OpenFiles::default());
    open_files.share("C:/work/alpha", open_file("/work/alpha.rs", "main"));
    open_files.share("C:/work/beta", open_file("/work/beta.rs", "other"));
    let mut claude = start_in_shell_of("C:/work/alpha");

    let (ours, theirs) = tokio::io::duplex(1 << 16);
    let role = tokio_tungstenite::tungstenite::protocol::Role::Server;
    let server = WebSocketStream::from_raw_socket(ours, role, None).await;
    tokio::spawn(talk(server, open_files.clone()));
    let role = tokio_tungstenite::tungstenite::protocol::Role::Client;
    let mut socket = WebSocketStream::from_raw_socket(theirs, role, None).await;
    let connected = json!({"jsonrpc": "2.0", "method": "ide_connected", "params": {"pid": claude.id()}});
    let list = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"});
    for message in [connected, list] {
        socket.send(Message::text(message.to_string())).await.unwrap();
    }

    let mut receive = async || -> Value {
        let message = tokio::time::timeout(Duration::from_secs(10), socket.next()).await;
        serde_json::from_str(message.unwrap().unwrap().unwrap().to_text().unwrap()).unwrap()
    };
    assert_eq!(receive().await["result"], json!({"tools": []}));
    assert_eq!(receive().await["params"]["text"], "main");
    open_files.share("C:/work/beta", open_file("/work/beta.rs", "changed"));
    open_files.forget_closed_projects(&ProjectsByWindow::default());
    assert_eq!(receive().await["params"], json!({"text": "", "selection": null}));
    claude.kill().unwrap();
    claude.wait().unwrap();
}
