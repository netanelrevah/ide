// herdr-core client: one `hc connect` child per IDE process, carrying hc's protocol on its stdin/stdout. After
// `hello {framed: true}` every message is a frame `[channel u32 LE][kind u8][len u32 LE][payload]`: JSON-RPC calls on
// channel 0 run side by side, and each stream (an attach, the events) has a channel of its own, delivered to its sink.
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Error, ErrorKind, Result};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot};

pub const DATA: u8 = 0;
pub const CREDIT: u8 = 1;
pub const CLOSE: u8 = 2;
pub const RESIZE: u8 = 3;
pub const FACTS: u8 = 5;
pub const AUTOMATIC_INPUT: u8 = 6;

/// Gets a stream's frames as (kind, payload): DATA output, RESIZE, then CLOSE with hc's JSON reason (empty when the
/// connection itself ended).
pub type Sink = Box<dyn FnMut(u8, Vec<u8>) + Send>;

/// `None` once the connection is gone: every waiting caller failed, every stream got its CLOSE.
type Routes = Arc<Mutex<Option<Routing>>>;

/// The callers waiting, by request id, each with the sink of the stream its answer opens; the open streams.
#[derive(Default)]
struct Routing {
    answers: HashMap<u64, (oneshot::Sender<Result<Value>>, Option<Sink>)>,
    streams: HashMap<u32, Sink>,
}

pub struct Herdr {
    frames: mpsc::UnboundedSender<Vec<u8>>,
    requested: AtomicU64,
    routes: Routes,
    /// The core knows AUTOMATIC_INPUT; an older one drops it.
    pub takes_automatic_input: bool,
    _connect: tokio::process::Child,
}

/// An `hc` run with no window, for `session` (`HC_SESSION`; `None` is the user's core). hc's installer puts it under
/// LOCALAPPDATA (Windows) or `~/.local/bin`, which a running IDE's PATH may not have caught up with, or not have.
fn hc(session: Option<&str>) -> tokio::process::Command {
    let installed = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(|local| PathBuf::from(local).join(r"Programs\herdr-core\hc.exe"))
    } else {
        std::env::home_dir().map(|home| home.join(".local/bin/hc"))
    }
    .filter(|installed| installed.exists());
    let mut command = tokio::process::Command::new(installed.unwrap_or_else(|| "hc".into()));
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some(session) = session {
        command.env("HC_SESSION", session);
    }
    command
}

fn not_installed(error: Error) -> Error {
    match error.kind() {
        ErrorKind::NotFound => Error::new(error.kind(), "hc is not installed: get herdr-core from herdr.dev"),
        _ => error,
    }
}

/// `hc update`: the latest release installed and the core restarted on it (its terminals keep running); hc's answer
/// as a line to show.
pub async fn update(session: Option<&str>) -> Result<String> {
    let updated = hc(session).arg("update").output().await.map_err(not_installed)?;
    if !updated.status.success() {
        let error: Value = serde_json::from_slice(&updated.stderr).unwrap_or_default();
        let message = error["error"]["message"].as_str().map(String::from);
        return Err(Error::other(
            message.unwrap_or_else(|| String::from_utf8_lossy(&updated.stderr).into()),
        ));
    }
    let answer: Value = serde_json::from_slice(&updated.stdout)?;
    let release = answer["release"].as_str().unwrap_or("?");
    Ok(match answer["updated"].as_bool() {
        Some(false) => format!("herdr-core {release} is the latest"),
        _ => format!("herdr-core updated to {release}"),
    })
}

fn encode(channel: u32, kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(9 + payload.len());
    frame.extend_from_slice(&channel.to_le_bytes());
    frame.push(kind);
    frame.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    frame.extend_from_slice(payload);
    frame
}

fn connection_gone() -> Error {
    Error::new(ErrorKind::BrokenPipe, "the connection to herdr-core is gone")
}

impl Herdr {
    /// `session`: an isolated core (`HC_SESSION`); `None` is the user's own. hc starts the core if none runs.
    pub async fn connect(session: Option<&str>) -> Result<Self> {
        let mut connect = hc(session)
            .arg("connect")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(not_installed)?;
        let mut input = connect.stdin.take().expect("piped");
        let mut output = BufReader::new(connect.stdout.take().expect("piped"));
        let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {"framed": true}});
        input.write_all(format!("{hello}\n").as_bytes()).await?;
        let mut answer = String::new();
        output.read_line(&mut answer).await?;
        let hello = answer_of(serde_json::from_str(&answer)?)?;
        let features = hello["features"].as_array();
        let (frames, mut sent) = mpsc::unbounded_channel::<Vec<u8>>();
        tokio::spawn(async move {
            while let Some(frame) = sent.recv().await {
                if input.write_all(&frame).await.is_err() {
                    break;
                }
            }
        });
        let routes = Routes::new(Mutex::new(Some(Routing::default())));
        tokio::spawn(receive(output, routes.clone(), frames.clone()));
        Ok(Self {
            frames,
            requested: AtomicU64::new(0),
            routes,
            takes_automatic_input: features.is_some_and(|features| features.contains(&json!("automatic_input"))),
            _connect: connect,
        })
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value> {
        self.request(method, params, None).await
    }

    /// A call whose answer opens a stream (`terminal.attach`, `events.subscribe`): its frames go to `sink`, starting
    /// before anything else is read, so none is missed.
    pub async fn open(&self, method: &str, params: Value, sink: Sink) -> Result<Value> {
        self.request(method, params, Some(sink)).await
    }

    /// A frame for a stream: keys as DATA, RESIZE. In the order sent.
    pub fn send(&self, channel: u32, kind: u8, payload: &[u8]) -> Result<()> {
        self.frames
            .send(encode(channel, kind, payload))
            .map_err(|_| connection_gone())
    }

    /// Detaches a stream: its sink hears nothing more, not even the core's CLOSE answer.
    pub fn close(&self, channel: u32) -> Result<()> {
        if let Some(routing) = self.routes.lock().unwrap().as_mut() {
            routing.streams.remove(&channel);
        }
        self.send(channel, CLOSE, &[])
    }

    pub fn is_live(&self) -> bool {
        self.routes.lock().unwrap().is_some()
    }

    async fn request(&self, method: &str, params: Value, sink: Option<Sink>) -> Result<Value> {
        let id = self.requested.fetch_add(1, SeqCst) + 1;
        let (answer, answered) = oneshot::channel();
        self.routes
            .lock()
            .unwrap()
            .as_mut()
            .ok_or_else(connection_gone)?
            .answers
            .insert(id, (answer, sink));
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.send(0, DATA, request.to_string().as_bytes())?;
        answered.await.map_err(|_| connection_gone())?
    }
}

fn answer_of(mut message: Value) -> Result<Value> {
    match message["error"].take() {
        Value::Null => Ok(message["result"].take()),
        error => Err(Error::other(
            error["message"].as_str().unwrap_or("herdr-core failed").to_owned(),
        )),
    }
}

/// Routes frames until the connection ends; then fails every waiting caller and closes every stream. Stream output
/// is credited once its sink has it.
async fn receive(mut output: impl AsyncRead + Unpin, routes: Routes, frames: mpsc::UnboundedSender<Vec<u8>>) {
    let mut header = [0u8; 9];
    while output.read_exact(&mut header).await.is_ok() {
        let channel = u32::from_le_bytes(header[0..4].try_into().unwrap());
        let mut payload = vec![0; u32::from_le_bytes(header[5..9].try_into().unwrap()) as usize];
        if output.read_exact(&mut payload).await.is_err() {
            break;
        }
        let mut guard = routes.lock().unwrap();
        let routing = guard.as_mut().expect("live while receiving");
        match (channel, header[4]) {
            (0, DATA) => {
                let Ok(mut message) = serde_json::from_slice::<Value>(&payload) else {
                    continue;
                };
                let Some((answer, sink)) = message["id"].as_u64().and_then(|id| routing.answers.remove(&id)) else {
                    continue;
                };
                if let (Some(sink), Some(stream)) = (sink, message["result"]["channel"].as_u64()) {
                    routing.streams.insert(stream as u32, sink);
                }
                let _ = answer.send(answer_of(message.take()));
            }
            (0, _) => {}
            (_, kind) => {
                let Some(sink) = routing.streams.get_mut(&channel) else {
                    continue;
                };
                let credit = (kind == DATA).then(|| (payload.len() as u32).to_le_bytes());
                sink(kind, payload);
                if kind == CLOSE {
                    routing.streams.remove(&channel);
                }
                if let Some(credit) = credit {
                    let _ = frames.send(encode(channel, CREDIT, &credit));
                }
            }
        }
    }
    if let Some(routing) = routes.lock().unwrap().take() {
        for mut sink in routing.streams.into_values() {
            sink(CLOSE, Vec::new())
        }
    }
}

#[cfg(test)]
#[path = "herdr_tests.rs"]
pub(crate) mod tests;
