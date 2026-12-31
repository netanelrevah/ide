use super::*;
use crate::mcp_server::{Relay, Server, Token, serve};
use crate::notes::Notes;
use std::sync::Arc;

fn relay_to_server(token: &str, input: &str) -> Vec<Value> {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let listener = runtime.block_on(tokio::net::TcpListener::bind("127.0.0.1:0")).unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = Server {
        token: "secret".into(),
        relay: Arc::new(Relay::new(|_, _| Err("no window".into()))),
        notes: Arc::new(Notes::new(std::env::temp_dir().join("ide-mcp-stdio-notes"), |_, _| {})),
        open_files: Arc::default(),
    };
    runtime.spawn(serve(listener, Arc::new(server)));
    let environment = Token("secret".into()).shell_environment("C:/work/alpha", "k-1");
    let url = environment["IDE_MCP_URL"].as_str().unwrap();
    relay(&url.replace(&PORT.to_string(), &port.to_string()), token, input)
}

fn relay(url: &str, token: &str, input: &str) -> Vec<Value> {
    let mut output = vec![];
    Bridge::new(url, token.into())
        .unwrap()
        .relay(input.as_bytes(), &mut output)
        .unwrap();
    let output = String::from_utf8(output).unwrap();
    output.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
}

const LIST_TOOLS: &str = r#"{"jsonrpc":"2.0","id":7,"method":"tools/list"}"#;

#[test]
fn each_request_gets_the_shells_answer_on_a_line_and_a_notification_none() {
    let notification = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
    let ping = r#"{"jsonrpc":"2.0","id":"p","method":"ping"}"#;
    let answers = relay_to_server("secret", &format!("{notification}\n{LIST_TOOLS}\n{ping}\n"));
    assert_eq!(answers.len(), 2);
    assert_eq!(answers[0]["id"], 7);
    assert_eq!(answers[0]["result"]["tools"][0]["name"], "get_project");
    assert_eq!(answers[1], json!({"jsonrpc": "2.0", "id": "p", "result": {}}));
}

#[test]
fn a_refusal_and_an_ide_not_running_are_the_requests_error() {
    let refused = relay_to_server("wrong", LIST_TOOLS);
    let message = refused[0]["error"]["message"].as_str().unwrap();
    assert!(refused[0]["id"] == 7 && message.contains("401"), "{message}");
    let closed = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let unreachable = relay(&format!("http://{closed}/mcp"), "secret", LIST_TOOLS);
    assert!(unreachable[0]["error"]["message"].is_string());
}
