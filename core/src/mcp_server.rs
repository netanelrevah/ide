// The MCP server agents in the IDE's shells call (streamable HTTP, request/response only): one listener, one endpoint
// per shell, `/projects/<the project's path in hex>/shells/<the shell's key>/mcp` (shells from before keys have the
// project's, without `/shells/<key>`). Shells find it in `IDE_MCP_URL` / `IDE_MCP_TOKEN`.
use crate::agy;
use crate::claude_code::{self, OpenFiles};
use crate::git::Repository;
use crate::notes::{Edit, Item, Notes};
use crate::webapp_server::{is_websocket_request, switch_to_websocket};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue, ORIGIN, SEC_WEBSOCKET_PROTOCOL};
use hyper::{Method, Request, Response, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::env::consts::EXE_SUFFIX;
use std::path::{Path, PathBuf};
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

    /// What a shell of `project` gets in its environment; `shell` its key, which its tasks are kept under. Claude Code's
    /// own variables have it connect by itself (claude_code.rs).
    pub fn shell_environment(&self, project: &str, shell: &str) -> Value {
        let url = format!(
            "http://127.0.0.1:{PORT}/projects/{}/shells/{shell}/mcp",
            hex(project.as_bytes())
        );
        json!({
            "IDE_MCP_URL": url,
            "IDE_MCP_TOKEN": &*self.0,
            "CLAUDE_CODE_SSE_PORT": PORT.to_string(),
            "ENABLE_IDE_INTEGRATION": "true",
        })
    }
}

/// A shell's key, as the webview makes it (a UUID): a list's name and a URL's part, so nothing else.
pub fn check_shell_key(key: &str) -> Result<(), String> {
    (!key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .then_some(())
        .ok_or_else(|| format!("shell key {key:?} isn't letters, digits and dashes"))
}

/// The name Claude Code knows these tools by, and the server's own: `ide` and the like are other IDEs' integrations.
pub const AGENT_SERVER_NAME: &str = "netanelrevah-ide";

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum Agent {
    Claude,
    Agy,
}

impl Agent {
    pub fn build_registration(self, agy_plugin: &str) -> Vec<String> {
        let url = format!("${{IDE_MCP_URL:-http://127.0.0.1:{PORT}/mcp}}");
        let header = "Authorization: Bearer ${IDE_MCP_TOKEN:-none}";
        let name = AGENT_SERVER_NAME;
        match self {
            Self::Claude => {
                let add = ["claude", "mcp", "add", "--scope", "user", "--transport", "http", name];
                add.into_iter()
                    .chain([url.as_str(), "--header", header])
                    .map(String::from)
                    .collect()
            }
            Self::Agy => ["agy", "plugin", "install", agy_plugin].map(String::from).into(),
        }
    }

    pub fn build_lookup(self) -> Vec<String> {
        match self {
            Self::Claude => ["claude", "mcp", "get", AGENT_SERVER_NAME].map(String::from).into(),
            Self::Agy => ["agy", "plugin", "list"].map(String::from).into(),
        }
    }

    pub fn is_registered(self, printed: &str) -> bool {
        match self {
            Self::Claude => printed.contains(AGENT_SERVER_NAME),
            Self::Agy => printed.contains(&agy::list_plugin_as_enabled()),
        }
    }
}

pub fn find_ide_command(executable: &Path) -> PathBuf {
    let command = format!("ide{EXE_SUFFIX}");
    let folders = executable.ancestors().skip(1).take(2);
    folders
        .map(|folder| folder.join("bin").join(&command))
        .chain([executable.with_file_name("cli"), executable.with_file_name(&command)])
        .find(|candidate| candidate.is_file())
        .unwrap_or_else(|| executable.into())
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Whom an endpoint serves: the project, and the shell for one opened since shells had keys.
#[derive(Debug, PartialEq)]
pub struct Endpoint {
    pub project: String,
    shell: Option<String>,
}

/// `/projects/<hex>/mcp` or `/projects/<hex>/shells/<key>/mcp`.
pub fn read_endpoint(path: &str) -> Option<Endpoint> {
    let rest = path.strip_prefix("/projects/")?.strip_suffix("/mcp")?;
    let (hex, shell) = match rest.split_once("/shells/") {
        Some((hex, shell)) => (hex, Some(shell.to_owned())),
        None => (rest, None),
    };
    if shell.as_deref().is_some_and(|key| check_shell_key(key).is_err()) {
        return None;
    }
    let bytes = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok())
        .collect::<Option<Vec<u8>>>()?;
    Some(Endpoint {
        project: String::from_utf8(bytes).ok()?,
        shell,
    })
}

/// What the server answers with: the token agents send, the editor's tools, the projects' notes and open files.
pub struct Server {
    pub token: Arc<str>,
    pub relay: Arc<Relay>,
    pub notes: Arc<Notes>,
    pub open_files: Arc<OpenFiles>,
}

/// Answers on `listener` until the IDE exits.
pub async fn serve(listener: TcpListener, server: Arc<Server>) {
    while let Ok((stream, _)) = listener.accept().await {
        let server = server.clone();
        tokio::spawn(async move {
            let service = hyper::service::service_fn(move |request| {
                let server = server.clone();
                async move { Ok::<_, std::convert::Infallible>(answer(request, &server).await) }
            });
            let io = hyper_util::rt::TokioIo::new(stream);
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(io, service)
                .with_upgrades()
                .await;
        });
    }
}

async fn answer(request: Request<Incoming>, server: &Server) -> Response<Full<Bytes>> {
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
    // Claude Code's own IDE connection.
    if is_websocket_request(headers) {
        let sent = headers.get(claude_code::TOKEN_HEADER).and_then(|v| v.to_str().ok());
        if sent != Some(&*server.token) {
            return refuse(StatusCode::UNAUTHORIZED);
        }
        let open_files = server.open_files.clone();
        let mut response = switch_to_websocket(request, |socket| claude_code::talk(socket, open_files));
        let subprotocol = HeaderValue::from_static(claude_code::SUBPROTOCOL);
        response.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, subprotocol);
        return response;
    }
    // `/mcp`: the registration's default, for an agent outside the IDE's shells; no project, no tools, no token.
    let endpoint = match request.uri().path() {
        "/mcp" => None,
        path => match read_endpoint(path) {
            Some(endpoint) => Some(endpoint),
            None => return refuse(StatusCode::NOT_FOUND),
        },
    };
    let bearer = format!("Bearer {}", server.token);
    let authorized = headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok()) == Some(&bearer);
    if endpoint.is_some() && !authorized {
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
    let outcome = match call(server, endpoint.as_ref(), &message["method"], &message["params"]).await {
        Ok(result) => ("result", result),
        Err((code, message)) => ("error", json!({"code": code, "message": message})),
    };
    let mut response = json!({"jsonrpc": "2.0", "id": id});
    response[outcome.0] = outcome.1;
    reply(StatusCode::OK, response.to_string())
}

/// The tools the editor answers, through the relay.
const EDITOR_TOOLS: [&str; 6] = [
    "get_open_file",
    "open_file",
    "highlight_lines",
    "highlight_diagram",
    "start_tour",
    "stop_tour",
];

/// The notes' lists the agent edits item by item, with `list_<noun>s` and `<operation>_<noun>`: the noun, what the
/// list is, its items' fields.
const NOTE_LISTS: [(&str, &str); 3] = [
    (
        "task",
        "this shell's task list, shown to the user beside the shell while an agent runs in it",
    ),
    (
        "snippet",
        "the project's snippets: text the user copies with a click, to paste somewhere else",
    ),
    (
        "bookmark",
        "the project's bookmarks: files and URLs the user opens with a click",
    ),
];

fn list_note_tools() -> Vec<Value> {
    let text = |description: &str| json!({"type": "string", "description": description});
    let index = json!({"type": "integer", "minimum": 0, "description": "From 0; past the end is the end."});
    let id = text("The item's id, as the list gives it.");
    let mut tools = vec![];
    for (noun, about) in NOTE_LISTS {
        let (first, fields) = match noun {
            "task" => (
                "text",
                json!({"text": text("What to do."), "state": {"enum": crate::notes::TASK_STATES}}),
            ),
            "snippet" => (
                "text",
                json!({"text": text("The text to copy."), "title": text("Shown above it.")}),
            ),
            _ => (
                "target",
                json!({
                    "target": text("A file (absolute or project-relative, `:line` optional) or an http(s) URL."),
                    "title": text("Shown above it."),
                }),
            ),
        };
        let with = |extra: Value| {
            let mut properties = fields.as_object().cloned().unwrap_or_default();
            properties.extend(extra.as_object().cloned().unwrap_or_default());
            properties
        };
        let after = "Gives the list after, each item with its id.";
        let tool = |operation: &str, description: String, properties: Value, required: Value| {
            json!({
                "name": format!("{operation}_{noun}"),
                "description": description,
                "inputSchema": {"type": "object", "properties": properties, "required": required},
            })
        };
        tools.extend([
            json!({
                "name": format!("list_{noun}s"),
                "description": format!("Lists {about}, in order, each item with its id."),
                "inputSchema": {"type": "object", "properties": {}},
            }),
            tool(
                "add",
                format!("Adds an item to {about}, at `index` or the end. {after}"),
                with(json!({"index": index})).into(),
                json!([first]),
            ),
            tool(
                "update",
                format!("Sets the given fields of item `id` of {about}. {after}"),
                with(json!({"id": id})).into(),
                json!(["id"]),
            ),
            tool(
                "move",
                format!("Moves item `id` of {about} to `index`. {after}"),
                json!({"id": id, "index": index}),
                json!(["id", "index"]),
            ),
            tool(
                "remove",
                format!("Removes item `id` from {about}. {after}"),
                json!({"id": id}),
                json!(["id"]),
            ),
        ]);
    }
    tools
}

/// A notes tool's answer: `name` is `list_<noun>s` or `<operation>_<noun>`; None for any other tool.
fn call_notes(notes: &Notes, endpoint: &Endpoint, name: &str, arguments: &Value) -> Option<Result<Vec<Item>, String>> {
    let (operation, noun) = name.split_once('_')?;
    let noun = if operation == "list" {
        noun.strip_suffix('s')?
    } else {
        noun
    };
    let known = ["list", "add", "update", "move", "remove"].contains(&operation);
    if !known || !NOTE_LISTS.iter().any(|(n, _)| *n == noun) {
        return None;
    }
    let list = match (noun, &endpoint.shell) {
        ("task", Some(shell)) => format!("tasks/{shell}"),
        ("task", None) => {
            return Some(Err(
                "this shell has no task list: it opened before shells had one; open a new shell".into(),
            ));
        }
        _ => format!("{noun}s"),
    };
    if operation == "list" {
        return Some(notes.read(&endpoint.project, &list));
    }
    let mut fields = arguments.as_object().cloned().unwrap_or_default();
    let edit =
        json!({"operation": operation, "id": fields.remove("id"), "index": fields.remove("index"), "fields": fields});
    Some(
        serde_json::from_value::<Edit>(edit)
            .map_err(|e| e.to_string())
            .and_then(|edit| notes.edit(&endpoint.project, &list, edit)),
    )
}

/// Why the user can't see the list notes tool `name` edited, as the window holding the project says (no window is a
/// reason too); None when they can.
async fn read_notes_hidden_reason(server: &Server, endpoint: &Endpoint, name: &str) -> Option<String> {
    let shell = endpoint.shell.as_deref().filter(|_| name.ends_with("_task"));
    let arguments = json!({"shell": shell});
    match server
        .relay
        .ask(&endpoint.project, "notes_hidden_reason", &arguments)
        .await
    {
        Ok(Value::String(reason)) => Some(reason),
        Ok(_) => None,
        Err(e) => Some(e),
    }
}

/// What `initialize` tells the agent about using the tools at all; each tool's own description says how. Claude Code
/// loads only this and the tools' names upfront (the rest on a search, its first 4096 characters at most): each line
/// opens with when, so the agent reaches for the tool.
pub const INSTRUCTIONS: &str = include_str!("mcp_instructions.md");

/// The long form of INSTRUCTIONS, as a skill (MCP's skills extension) Claude Code loads when its description fits.
/// Its URI ends in its folder's name, which is its name.
const SKILL_URI: &str = "skill://ide/SKILL.md";
const SKILL: &str = include_str!("../skills/ide/SKILL.md");

/// The skill's entry in `skills/list`: its frontmatter (flat `key: value` lines), and its one file's digest and size,
/// which the client checks.
fn describe_skill() -> Value {
    let frontmatter: serde_json::Map<String, Value> = SKILL
        .lines()
        .skip(1)
        .take_while(|line| *line != "---")
        .filter_map(|line| line.split_once(": "))
        .map(|(key, value)| (key.to_owned(), value.into()))
        .collect();
    let digest: String = Sha256::digest(SKILL).iter().map(|byte| format!("{byte:02x}")).collect();
    json!({
        "uri": SKILL_URI,
        "frontmatter": frontmatter,
        "resources": [{"uri": SKILL_URI, "digest": format!("sha256:{digest}"), "size": SKILL.len()}],
    })
}

/// `result` as revision 2026-07-28 caches it; older clients ignore the fields. The tools and the skill change only
/// with the IDE's version, and differ by endpoint.
fn cacheable(mut result: Value) -> Value {
    result["resultType"] = "complete".into();
    result["ttlMs"] = 300_000.into();
    result["cacheScope"] = "private".into();
    result
}

fn list_tools() -> Value {
    let line = json!({"type": "integer", "minimum": 1});
    let tooltip = json!({"type": "string", "description": "What it is, or why it matters."});
    let timeout = json!({"type": "number", "exclusiveMinimum": 0});
    let path = json!({"type": "string", "description": "Absolute, or relative to the editor's checkout."});
    let elements = json!({
        "type": "array",
        "items": {"type": "string"},
        "minItems": 1,
        "description": "Ids from the mermaid text: nodes (`A` of `A[Start]`), subgraphs, edges (`e1` of \
            `A e1@--> B`; one without an id is `L_A_B_0`, the first edge from A to B).",
    });
    let mut tools = json!([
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
            "description": "Opens a file in the project's editor, the caret at `line` and `column` when given. For a \
                mermaid file (.mmd, .mermaid), `preview` shows its diagram (true) or its text (false); without it, as \
                the user left it.",
            "inputSchema": {
                "type": "object",
                "properties": {"path": path, "line": line, "column": line, "preview": {"type": "boolean"}},
                "required": ["path"],
            },
        },
        {
            "name": "highlight_lines",
            "description": "Shows the user lines of a file in the project's editor, opening it: marked, with `tooltip` \
                above them, until the user clicks or types in the editor or `timeout_seconds` pass (30 by default). One at a \
                time: a new highlight replaces the last.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": path,
                    "start_line": line,
                    "end_line": line,
                    "tooltip": tooltip,
                    "timeout_seconds": timeout,
                },
                "required": ["path", "start_line"],
            },
        },
        {
            "name": "highlight_diagram",
            "description": "Shows the user elements of a mermaid diagram (a .mmd or .mermaid file) in the project's \
                editor, opening it in its preview: outlined, with `tooltip` above the first, until the user clicks \
                in the diagram or `timeout_seconds` pass (30 by default).",
            "inputSchema": {
                "type": "object",
                "properties": {"path": path, "elements": elements, "tooltip": tooltip, "timeout_seconds": timeout},
                "required": ["path", "elements"],
            },
        },
        {
            "name": "start_tour",
            "description": "Walks the user through `stops` in the project's editor, `seconds` on each: a stop with \
                `elements` is a diagram highlight, else a lines one (`start_line` 1 by default). A bar over the editor \
                pauses it, steps back and forth, and ends it; a click or a key in the editor pauses it, Esc ends it. One at a \
                time: a new tour replaces the last.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "stops": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "properties": {
                                "path": path,
                                "start_line": line,
                                "end_line": line,
                                "elements": elements,
                                "tooltip": tooltip,
                            },
                            "required": ["path"],
                        },
                    },
                    "seconds": timeout,
                },
                "required": ["stops", "seconds"],
            },
        },
        {
            "name": "stop_tour",
            "description": "Ends the tour in the project's editor, and its highlight.",
            "inputSchema": {"type": "object", "properties": {}},
        },
    ]);
    tools.as_array_mut().expect("an array").extend(list_note_tools());
    tools
}

fn text_content(text: String, is_error: bool) -> Value {
    json!({"content": [{"type": "text", "text": text}], "isError": is_error})
}

async fn call(
    server: &Server,
    endpoint: Option<&Endpoint>,
    method: &Value,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let capabilities = json!({"tools": {}, "resources": {}, "extensions": {"io.modelcontextprotocol/skills": {}}});
    let server_info = json!({"name": AGENT_SERVER_NAME, "version": env!("IDE_VERSION")});
    match (method.as_str(), endpoint) {
        // Revisions before 2026-07-28 open with it; later ones may ask `server/discover`, or nothing.
        (Some("initialize"), _) => Ok(json!({
            "protocolVersion": params["protocolVersion"],
            "capabilities": capabilities,
            "serverInfo": server_info,
            "instructions": INSTRUCTIONS,
        })),
        (Some("server/discover"), _) => Ok(cacheable(json!({
            "supportedVersions": ["2026-07-28"],
            "capabilities": capabilities,
            "_meta": {"io.modelcontextprotocol/serverInfo": server_info},
            "instructions": INSTRUCTIONS,
        }))),
        (Some("ping"), _) => Ok(json!({})),
        (Some(agy::TURN_CONTEXT), Some(endpoint)) => {
            let conversation = params["conversation"].as_str().unwrap_or_default();
            Ok(json!({"text": server.open_files.tell_turn(&endpoint.project, conversation)}))
        }
        (Some("tools/list"), None) => Ok(cacheable(json!({"tools": []}))),
        (Some("tools/list"), Some(_)) => Ok(cacheable(json!({"tools": list_tools()}))),
        (Some("skills/list"), None) => Ok(cacheable(json!({"skills": []}))),
        (Some("skills/list"), Some(_)) => Ok(cacheable(json!({"skills": [describe_skill()]}))),
        (Some("skills/get"), Some(_)) if params["uri"] == SKILL_URI => {
            Ok(cacheable(json!({"skill": describe_skill()})))
        }
        (Some("resources/list"), _) => Ok(cacheable(json!({"resources": []}))),
        (Some("resources/read"), Some(_)) if params["uri"] == SKILL_URI => Ok(cacheable(json!({
            "contents": [{"uri": SKILL_URI, "mimeType": "text/markdown", "text": SKILL}],
        }))),
        (Some("skills/get" | "resources/read"), _) => Err((-32602, format!("no skill file {}", params["uri"]))),
        (Some("tools/call"), None) => Err((-32602, "no project: this agent didn't start in an IDE shell".into())),
        (Some("tools/call"), Some(endpoint)) => {
            let project = &endpoint.project;
            let name = params["name"].as_str().unwrap_or_default();
            let answer = |answer: Result<Value, String>| match answer {
                Ok(result) => text_content(result.to_string(), false),
                Err(e) => text_content(e, true),
            };
            if name == "get_project" {
                let worktrees = Repository::new(project).read_worktree_paths();
                let project = json!({"path": project, "worktrees": worktrees});
                return Ok(text_content(project.to_string(), false));
            }
            if EDITOR_TOOLS.contains(&name) {
                return Ok(answer(server.relay.ask(project, name, &params["arguments"]).await));
            }
            let Some(items) = call_notes(&server.notes, endpoint, name, &params["arguments"]) else {
                return Err((-32602, format!("no tool {name:?}")));
            };
            let edited = items.is_ok() && !name.starts_with("list_");
            let mut result = answer(items.map(Value::from));
            if edited && let Some(reason) = read_notes_hidden_reason(server, endpoint, name).await {
                let unseen = format!("The user can't see this list right now: {reason}. Tell them what you changed.");
                result["content"]
                    .as_array_mut()
                    .expect("an array")
                    .push(json!({"type": "text", "text": unseen}));
            }
            Ok(result)
        }
        (method, _) => Err((-32601, format!("no method {method:?}"))),
    }
}

#[cfg(test)]
#[path = "mcp_server_tests.rs"]
mod tests;
