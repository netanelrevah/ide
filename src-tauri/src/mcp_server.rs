// The MCP server agents in the IDE's shells call (streamable HTTP, request/response only): one listener, one endpoint
// per project, `/projects/<the project's path in hex>/mcp`. Shells find it in `IDE_MCP_URL` / `IDE_MCP_TOKEN`.
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{AUTHORIZATION, CONTENT_TYPE, ORIGIN};
use hyper::{Method, Request, Response, StatusCode};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

/// Fixed, so kept shells' `IDE_MCP_URL` stays right across IDE restarts.
pub const PORT: u16 = 47_300;
const MAX_BODY: usize = 1 << 20;
/// A webview that doesn't answer by then (reloading, stuck) fails the call rather than hang the agent.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(5);

type Answer = Result<Value, String>;
/// Hands a project's request to the window holding it; fails when none does.
type SendToWindow = Box<dyn Fn(&str, Value) -> Result<(), String> + Send + Sync>;

/// Tool calls the editor answers: `send` hands `{id, project, tool, arguments}` to the window holding the project,
/// which answers through `answer` (the `answer_mcp` command).
pub struct Relay {
    send: SendToWindow,
    pending: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
    next_id: AtomicU64,
}

impl Relay {
    pub fn new(send: impl Fn(&str, Value) -> Result<(), String> + Send + Sync + 'static) -> Self {
        Self {
            send: Box::new(send),
            pending: Mutex::default(),
            next_id: AtomicU64::default(),
        }
    }

    async fn ask(&self, project: &str, tool: &str, arguments: &Value) -> Answer {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().expect("pending lock").insert(id, sender);
        let request = json!({"id": id, "project": project, "tool": tool, "arguments": arguments});
        let answer = match (self.send)(project, request) {
            Ok(()) => match tokio::time::timeout(ANSWER_TIMEOUT, receiver).await {
                Ok(Ok(answer)) => answer,
                Ok(Err(_)) => Err("the IDE window went away".into()),
                Err(_) => Err("the IDE window didn't answer".into()),
            },
            Err(e) => Err(e),
        };
        self.pending.lock().expect("pending lock").remove(&id);
        answer
    }

    pub fn answer(&self, id: u64, answer: Answer) {
        if let Some(sender) = self.pending.lock().expect("pending lock").remove(&id) {
            let _ = sender.send(answer);
        }
    }
}

/// The bearer token agents send, made once and kept in the app data, so kept shells' `IDE_MCP_TOKEN` stays right too.
pub struct Token(pub Arc<str>);

impl Token {
    pub fn load(file: &Path) -> std::io::Result<Self> {
        if let Ok(token) = std::fs::read_to_string(file) {
            return Ok(Self(token.trim().into()));
        }
        let mut random = [0; 16];
        getrandom::fill(&mut random).map_err(std::io::Error::other)?;
        let token = hex(&random);
        std::fs::create_dir_all(file.parent().unwrap_or(Path::new(".")))?;
        std::fs::write(file, &token)?;
        Ok(Self(token.into()))
    }

    /// What a shell of `project` gets in its environment.
    pub fn shell_environment(&self, project: &str) -> Value {
        let url = format!("http://127.0.0.1:{PORT}/projects/{}/mcp", hex(project.as_bytes()));
        json!({"IDE_MCP_URL": url, "IDE_MCP_TOKEN": &*self.0})
    }
}

/// The name Claude Code knows these tools by, and the server's own: `ide` and the like are other IDEs' integrations.
const AGENT_SERVER_NAME: &str = "netanelrevah-ide";

/// `claude mcp add`, user scope, reading a shell's `IDE_MCP_*`; outside the IDE's shells the defaults reach `/mcp`
/// (no tools), so Claude Code doesn't report the entry invalid there.
pub fn build_agent_registration() -> Vec<String> {
    let url = format!("${{IDE_MCP_URL:-http://127.0.0.1:{PORT}/mcp}}");
    let header = "Authorization: Bearer ${IDE_MCP_TOKEN:-none}";
    let add = [
        "claude",
        "mcp",
        "add",
        "--scope",
        "user",
        "--transport",
        "http",
        AGENT_SERVER_NAME,
    ];
    add.into_iter()
        .chain([url.as_str(), "--header", header])
        .map(String::from)
        .collect()
}

/// `claude mcp get`: succeeds once the tools are registered.
pub fn build_agent_lookup() -> Vec<String> {
    ["claude", "mcp", "get", AGENT_SERVER_NAME].map(String::from).into()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn read_project(path: &str) -> Option<String> {
    let hex = path.strip_prefix("/projects/")?.strip_suffix("/mcp")?;
    let bytes = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok())
        .collect::<Option<Vec<u8>>>()?;
    String::from_utf8(bytes).ok()
}

/// Answers on `listener` until the IDE exits.
pub async fn serve(listener: TcpListener, token: Arc<str>, relay: Arc<Relay>) {
    while let Ok((stream, _)) = listener.accept().await {
        let (token, relay) = (token.clone(), relay.clone());
        tokio::spawn(async move {
            let service = hyper::service::service_fn(move |request| {
                let (token, relay) = (token.clone(), relay.clone());
                async move { Ok::<_, std::convert::Infallible>(answer(request, &token, &relay).await) }
            });
            let io = hyper_util::rt::TokioIo::new(stream);
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(io, service)
                .await;
        });
    }
}

async fn answer(request: Request<Incoming>, token: &str, relay: &Relay) -> Response<Full<Bytes>> {
    let reply = |status: StatusCode, body: String| {
        Response::builder()
            .status(status)
            .header(CONTENT_TYPE, "application/json")
            .body(Full::new(Bytes::from(body)))
            .expect("a valid response")
    };
    let refuse = |status| reply(status, String::new());
    let headers = request.headers();
    // A web page can reach 127.0.0.1 too (DNS rebinding); agents send no Origin.
    if headers.contains_key(ORIGIN) {
        return refuse(StatusCode::FORBIDDEN);
    }
    // `/mcp`: the registration's default, for an agent outside the IDE's shells; no project, no tools, no token.
    let project = match request.uri().path() {
        "/mcp" => None,
        path => match read_project(path) {
            Some(project) => Some(project),
            None => return refuse(StatusCode::NOT_FOUND),
        },
    };
    let authorized = headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok()) == Some(&format!("Bearer {token}"));
    if project.is_some() && !authorized {
        return refuse(StatusCode::UNAUTHORIZED);
    }
    if request.method() != Method::POST {
        return refuse(StatusCode::METHOD_NOT_ALLOWED);
    }
    let Ok(body) = Limited::new(request.into_body(), MAX_BODY).collect().await else {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE);
    };
    let Ok(message) = serde_json::from_slice::<Value>(&body.to_bytes()) else {
        return refuse(StatusCode::BAD_REQUEST);
    };
    let Some(id) = message.get("id") else {
        return refuse(StatusCode::ACCEPTED);
    };
    let outcome = match call(relay, project.as_deref(), &message["method"], &message["params"]).await {
        Ok(result) => ("result", result),
        Err((code, message)) => ("error", json!({"code": code, "message": message})),
    };
    let mut response = json!({"jsonrpc": "2.0", "id": id});
    response[outcome.0] = outcome.1;
    reply(StatusCode::OK, response.to_string())
}

/// The tools the editor answers, through the relay.
const EDITOR_TOOLS: [&str; 2] = ["get_open_file", "open_file"];

fn list_tools() -> Value {
    let line = json!({"type": "integer", "minimum": 1});
    json!([
        {
            "name": "get_project",
            "description": "The project open in the IDE this shell belongs to: its folder and its git worktrees.",
            "inputSchema": {"type": "object", "properties": {}},
        },
        {
            "name": "get_open_file",
            "description": "The file open in the project's editor: its path, the caret and the selection (lines and \
                columns from 1), the selected text, and whether it has unsaved changes.",
            "inputSchema": {"type": "object", "properties": {}},
        },
        {
            "name": "open_file",
            "description": "Opens a file in the project's editor, the caret at `line` and `column` when given.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Absolute, or relative to the editor's checkout."},
                    "line": line,
                    "column": line,
                },
                "required": ["path"],
            },
        },
    ])
}

fn text_content(text: String, is_error: bool) -> Value {
    json!({"content": [{"type": "text", "text": text}], "isError": is_error})
}

async fn call(relay: &Relay, project: Option<&str>, method: &Value, params: &Value) -> Result<Value, (i64, String)> {
    match (method.as_str(), project) {
        (Some("initialize"), _) => Ok(json!({
            "protocolVersion": params["protocolVersion"],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": AGENT_SERVER_NAME, "version": env!("CARGO_PKG_VERSION")},
        })),
        (Some("ping"), _) => Ok(json!({})),
        (Some("tools/list"), None) => Ok(json!({"tools": []})),
        (Some("tools/list"), Some(_)) => Ok(json!({"tools": list_tools()})),
        (Some("tools/call"), None) => Err((-32602, "no project: this agent didn't start in an IDE shell".into())),
        (Some("tools/call"), Some(project)) => match params["name"].as_str() {
            Some("get_project") => {
                let project =
                    json!({"path": project, "worktrees": crate::git::read_worktree_paths(Path::new(project))});
                Ok(text_content(project.to_string(), false))
            }
            Some(tool) if EDITOR_TOOLS.contains(&tool) => {
                Ok(match relay.ask(project, tool, &params["arguments"]).await {
                    Ok(result) => text_content(result.to_string(), false),
                    Err(e) => text_content(e, true),
                })
            }
            name => Err((-32602, format!("no tool {name:?}"))),
        },
        (method, _) => Err((-32601, format!("no method {method:?}"))),
    }
}

#[cfg(test)]
#[path = "mcp_server_tests.rs"]
mod tests;
