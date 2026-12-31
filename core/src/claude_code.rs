// Claude Code's own IDE connection: a `claude` in one of the IDE's shells connects by itself (a WebSocket on the MCP
// server's port, found through a lock file and the shell's environment) and is told the project's open file and
// selection, which it sends along with each prompt. Undocumented by Claude Code: as version 2.1.358 speaks it.
use crate::agy::Conversations;
use crate::mcp_server::{PORT, read_endpoint};
use crate::windows::ProjectsByWindow;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::watch;
use tokio::time::Instant;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;

pub const TOKEN_HEADER: &str = "x-claude-code-ide-authorization";
/// The WebSocket subprotocol it asks for; it hangs up when the answer doesn't name it.
pub const SUBPROTOCOL: &str = "mcp";
/// It drops what it's sent right after connecting.
const LISTENS_AFTER: Duration = Duration::from_secs(2);

/// Tells Claude Code of this IDE, once it listens on `PORT`. Never removed: one with a dead `pid` is ignored, and the
/// next start writes it again.
pub struct LockFile {
    folder: PathBuf,
    token: Arc<str>,
}

impl LockFile {
    /// Where Claude Code looks for IDEs.
    pub fn find(token: Arc<str>) -> Option<Self> {
        let config = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from);
        let config = config.or_else(|| Some(std::env::home_dir()?.join(".claude")))?;
        Some(Self {
            folder: config.join("ide"),
            token,
        })
    }

    /// The open projects go in it for `/ide`, which offers only an IDE of the folder it runs in: a background session's
    /// environment doesn't name the port. No Claude Code here (no folder of its own): nothing to write.
    pub fn write(&self, windows: &ProjectsByWindow) -> std::io::Result<()> {
        if !self.folder.parent().is_some_and(Path::is_dir) {
            return Ok(());
        }
        std::fs::create_dir_all(&self.folder)?;
        let lock = json!({
            "pid": std::process::id(),
            "workspaceFolders": windows.values().flatten().collect::<Vec<_>>(),
            "ideName": "IDE",
            "transport": "ws",
            "authToken": &*self.token,
        });
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(self.folder.join(format!("{PORT}.lock")))?
            .write_all(lock.to_string().as_bytes())
    }
}

/// Lines and columns from 1, as the editor counts them.
#[derive(Deserialize)]
struct Position {
    line: u32,
    column: u32,
}

#[derive(Deserialize)]
pub struct OpenFile {
    path: PathBuf,
    selected_text: String,
    start: Position,
    end: Position,
}

/// `selection_changed`, its lines and characters from 0; None: no file is open.
fn describe_open_file(open_file: Option<OpenFile>) -> Value {
    let params = match open_file {
        None => json!({"text": "", "selection": null}),
        Some(OpenFile {
            path,
            selected_text,
            start,
            end,
        }) => {
            let from_0 = |at: Position| json!({"line": at.line - 1, "character": at.column - 1});
            json!({
                // With the OS's separators.
                "filePath": std::path::absolute(&path).unwrap_or(path),
                "text": selected_text,
                "selection": {"start": from_0(start), "end": from_0(end), "isEmpty": selected_text.is_empty()},
            })
        }
    };
    json!({"jsonrpc": "2.0", "method": "selection_changed", "params": params})
}

/// Each project's open file, as its shells' agents are told it.
#[derive(Default)]
pub struct OpenFiles {
    senders: Mutex<HashMap<String, watch::Sender<Value>>>,
    conversations: Conversations,
}

impl OpenFiles {
    pub fn share(&self, project: &str, open_file: Option<OpenFile>) {
        self.follow_sender(project, |sender| sender.send_replace(describe_open_file(open_file)));
    }

    /// Projects no window holds have no open file any more.
    pub fn forget_closed_projects(&self, windows: &ProjectsByWindow) {
        for (project, sender) in self.senders.lock().expect("open files lock").iter() {
            if windows.window_holding(project).is_none() {
                sender.send_replace(describe_open_file(None));
            }
        }
    }

    pub fn tell_turn(&self, project: &str, conversation: &str) -> Option<String> {
        let open_file = self.follow_sender(project, |sender| sender.borrow().clone());
        self.conversations.tell(conversation, &open_file)
    }

    /// The project's open file now, then each change.
    fn follow(&self, project: &str) -> watch::Receiver<Value> {
        let mut open_file = self.follow_sender(project, |sender| sender.subscribe());
        open_file.mark_changed();
        open_file
    }

    fn follow_sender<T>(&self, project: &str, act: impl FnOnce(&watch::Sender<Value>) -> T) -> T {
        let mut senders = self.senders.lock().expect("open files lock");
        act(senders
            .entry(project.to_owned())
            .or_insert_with(|| watch::Sender::new(describe_open_file(None))))
    }
}

/// The project of the IDE shell process `pid` runs in, by the `IDE_MCP_URL` it inherited; None outside the shells.
fn read_project_of_process(pid: u32) -> Option<String> {
    let pid = Pid::from_u32(pid);
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        false,
        ProcessRefreshKind::nothing().with_environ(UpdateKind::Always),
    );
    let server = format!("IDE_MCP_URL=http://127.0.0.1:{PORT}");
    let environment = system.process(pid)?.environ();
    let path = environment
        .iter()
        .find_map(|variable| variable.to_str()?.strip_prefix(&server))?;
    Some(read_endpoint(path)?.project)
}

struct Following {
    open_file: watch::Receiver<Value>,
    from: Instant,
}

async fn next_open_file(following: &mut Option<Following>) -> Value {
    let Some(Following { open_file, from }) = following else {
        return std::future::pending().await;
    };
    tokio::time::sleep_until(*from).await;
    if open_file.changed().await.is_err() {
        return std::future::pending().await;
    }
    open_file.borrow_and_update().clone()
}

/// None: a notification, which takes no answer. It calls tools no list names (`openDiff` before an edit): refused, it
/// asks in the terminal.
fn answer(message: &Value) -> Option<Value> {
    let mut answer = json!({"jsonrpc": "2.0", "id": message.get("id")?});
    let result = match message["method"].as_str()? {
        "initialize" => json!({
            "protocolVersion": message["params"]["protocolVersion"],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "ide", "version": env!("IDE_VERSION")},
        }),
        "tools/list" => json!({"tools": []}),
        "ping" => json!({}),
        method => {
            answer["error"] = json!({"code": -32601, "message": format!("no method {method:?}")});
            return Some(answer);
        }
    };
    answer["result"] = result;
    Some(answer)
}

/// One Claude Code, until it leaves.
pub async fn talk<S: AsyncRead + AsyncWrite + Unpin>(mut socket: WebSocketStream<S>, open_files: Arc<OpenFiles>) {
    let mut following = None;
    loop {
        let sending = tokio::select! {
            received = socket.next() => match received {
                Some(Ok(Message::Text(text))) => {
                    let Ok(message) = serde_json::from_str::<Value>(&text) else { return };
                    if message["method"] == "ide_connected" {
                        following = follow_shells_project(&message["params"]["pid"], &open_files).await;
                    }
                    answer(&message)
                }
                Some(Ok(_)) => None,
                Some(Err(_)) | None => return,
            },
            open_file = next_open_file(&mut following) => Some(open_file),
        };
        if let Some(message) = sending
            && socket.send(Message::text(message.to_string())).await.is_err()
        {
            return;
        }
    }
}

async fn follow_shells_project(pid: &Value, open_files: &OpenFiles) -> Option<Following> {
    let pid = pid.as_u64()?.try_into().ok()?;
    let project = tokio::task::spawn_blocking(move || read_project_of_process(pid))
        .await
        .ok()??;
    Some(Following {
        open_file: open_files.follow(&project),
        from: Instant::now() + LISTENS_AFTER,
    })
}

#[cfg(test)]
#[path = "claude_code_tests.rs"]
mod tests;
