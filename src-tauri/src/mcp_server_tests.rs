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

/// The raw HTTP response to one request with `headers` and `body`, to a server answering with token "secret".
fn send(path: &str, headers: &str, body: &str) -> String {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            tokio::spawn(serve(listener, "secret".into(), echo_alpha()));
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
    let url = Token("secret".into()).shell_environment(project)["IDE_MCP_URL"]
        .as_str()
        .unwrap()
        .to_owned();
    url.split_once(&PORT.to_string()).unwrap().1.to_owned()
}

fn project_path() -> String {
    endpoint("C:/work/alpha")
}

const AUTHORIZED: &str = "Authorization: Bearer secret\r\n";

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
    let registration = build_agent_registration();
    assert_eq!(
        registration[8..],
        [
            "${IDE_MCP_URL:-http://127.0.0.1:47300/mcp}",
            "--header",
            "Authorization: Bearer ${IDE_MCP_TOKEN:-none}"
        ]
    );
    assert_eq!(registration[7], build_agent_lookup()[3]);
}
