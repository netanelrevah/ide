// The webapp's server, for `ide server run`: the page's files and a socket per browser tab, on localhost unless
// `--listen` says otherwise (a container, a machine reached through a forwarded port). A tab's socket
// carries what Tauri's IPC carries for a window: the page's calls, their answers and its channels' output. Its commands
// run git and shells, so the socket takes only its own page (the Origin) signed in once (the token's cookie).
use crate::app::{App, BoxError, Pages};
use crate::ipc::{Answer, Body, Caller, Channel, ChannelId, Commands, Reply};
use crate::mcp_server::Token;
use futures_util::{SinkExt, StreamExt};
use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::header::{
    CONNECTION, CONTENT_SECURITY_POLICY, CONTENT_TYPE, COOKIE, HOST, HeaderMap, LOCATION, ORIGIN, SEC_WEBSOCKET_ACCEPT,
    SEC_WEBSOCKET_KEY, SET_COOKIE, UPGRADE,
};
use hyper::upgrade::Upgraded;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::error::Error;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpListener;
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::Role;

/// The port tried first; a second `ide server run` takes any free one.
pub const PORT: u16 = 47_310;

/// Tab label → what its socket sends.
#[derive(Default)]
pub struct Sockets(Mutex<HashMap<String, UnboundedSender<Message>>>);

/// The tabs are the pages.
impl Pages for Sockets {
    /// A text frame `{"event", "payload"}`.
    fn notify(&self, target: Option<&str>, event: &str, payload: Value) {
        let frame = Message::text(json!({"event": event, "payload": payload}).to_string());
        for (label, socket) in self.0.lock().expect("sockets lock").iter() {
            if target.is_none_or(|target| target == label) {
                let _ = socket.send(frame.clone());
            }
        }
    }

    /// A JSON message goes as a text frame naming the channel, raw bytes (a terminal's output) as a binary frame led by
    /// the channel's id, big-endian.
    fn channel(&self, label: &str, id: ChannelId) -> Option<Channel> {
        let socket = self.0.lock().expect("sockets lock").get(label)?.clone();
        Some(Channel::new(move |body| {
            let _ = socket.send(match body {
                Body::Json(message) => Message::text(format!(r#"{{"channel":{},"message":{message}}}"#, id.0)),
                Body::Raw(bytes) => Message::binary([&id.0.to_be_bytes()[..], &bytes].concat()),
            });
        }))
    }

    /// Only the opener can open a tab: it's told to.
    fn open(&self, opener: &str, projects: Vec<&str>) -> Result<(), BoxError> {
        self.notify(Some(opener), "open-page", json!(projects));
        Ok(())
    }

    fn open_window(&self, path: &str) -> Result<String, BoxError> {
        Err(format!("{path}: a browser tab opens its own projects' tab").into())
    }

    /// A browser tab has no window to bring forward.
    fn show(&self, _: &str) -> Result<(), BoxError> {
        Ok(())
    }

    fn quit(&self, app: &App) {
        app.stop_children();
        std::process::exit(0)
    }
}

/// `ide server run`: the app with browser tabs for pages, served until the process ends.
pub fn run(listen: IpAddr, port: Option<u16>, data: Option<PathBuf>) -> Result<(), Box<dyn Error>> {
    let data = data.or_else(crate::app::data_folder).ok_or("no app data folder")?;
    let sockets = Arc::new(Sockets::default());
    let app = Arc::new(App::new(sockets.clone(), data)?);
    let token = Token::load(&app.data_file("webapp-token"))?;
    let commands = Arc::new(crate::ipc::commands());
    tokio::runtime::Runtime::new()?.block_on(serve(app, sockets, commands, &token.0, listen, port))?;
    Ok(())
}

struct Server {
    app: Arc<App>,
    sockets: Arc<Sockets>,
    commands: Arc<Commands>,
    /// `<name>=<token>`: the cookie the sign-in sets. Named by the port, so two servers' tabs keep their own.
    cookie: String,
    /// The one Host a loopback server answers: the printed URL's. None: any, a server reached from elsewhere (a
    /// container's published port, a forwarded one).
    loopback_host: Option<String>,
    tabs: AtomicU64,
}

/// Serves on `listen`:`port`, else on `PORT` or any free port, until the IDE exits; prints the URL that signs a browser
/// in, on this machine or through a forwarded port.
pub async fn serve(
    app: Arc<App>,
    sockets: Arc<Sockets>,
    commands: Arc<Commands>,
    token: &str,
    listen: IpAddr,
    port: Option<u16>,
) -> std::io::Result<()> {
    let listener = match (TcpListener::bind((listen, port.unwrap_or(PORT))).await, port) {
        (Ok(listener), _) => listener,
        (Err(_), None) => TcpListener::bind((listen, 0)).await?,
        (Err(e), Some(_)) => return Err(e),
    };
    let port = listener.local_addr()?.port();
    println!("IDE: http://127.0.0.1:{port}/?token={token}");
    let server = Arc::new(Server {
        app,
        sockets,
        commands,
        cookie: format!("ide-token-{port}={token}"),
        loopback_host: listen.is_loopback().then(|| format!("127.0.0.1:{port}")),
        tabs: AtomicU64::default(),
    });
    while let Ok((stream, _)) = listener.accept().await {
        let server = server.clone();
        tokio::spawn(async move {
            let service = hyper::service::service_fn(move |request| {
                let server = server.clone();
                async move { Ok::<_, std::convert::Infallible>(answer(request, server)) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
        });
    }
    Ok(())
}

fn reply(status: StatusCode) -> hyper::http::response::Builder {
    Response::builder().status(status)
}

fn refuse(status: StatusCode) -> Response<Full<Bytes>> {
    reply(status).body(Full::default()).expect("a valid response")
}

/// The address the browser reached the server by, the request's Host: on loopback only the printed URL's, since another
/// site's page can reach 127.0.0.1 too (DNS rebinding).
fn page_host<'request>(headers: &'request HeaderMap, loopback_host: Option<&str>) -> Option<&'request str> {
    let host = headers.get(HOST)?.to_str().ok()?;
    loopback_host
        .is_none_or(|loopback_host| host == loopback_host)
        .then_some(host)
}

fn answer(request: Request<Incoming>, server: Arc<Server>) -> Response<Full<Bytes>> {
    let Some(host) = page_host(request.headers(), server.loopback_host.as_deref()) else {
        return refuse(StatusCode::FORBIDDEN);
    };
    let path = request.uri().path();
    if path == "/socket" {
        let own_page = format!("http://{host}");
        return upgrade(request, server, &own_page);
    }
    // The printed URL: its token becomes the cookie, and the address bar loses it.
    let token = server.cookie.split_once('=').map(|(_, token)| token);
    if request.uri().query().and_then(|query| query.strip_prefix("token=")) == token {
        return reply(StatusCode::SEE_OTHER)
            .header(
                SET_COOKIE,
                // A year: the token outlives the browser's session as it does a restart.
                format!("{}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000", server.cookie),
            )
            .header(LOCATION, path)
            .body(Full::default())
            .expect("a valid response");
    }
    // The index is the panel, `/project?project=…` a project window: one page, which reads its URL.
    let file = if path == "/" || path == "/project" {
        "/index.html"
    } else {
        path
    };
    match PAGE_FILES.iter().find(|(name, _)| *name == file) {
        Some((_, bytes)) => reply(StatusCode::OK)
            .header(CONTENT_TYPE, content_type(file))
            .header(
                CONTENT_SECURITY_POLICY,
                CSP.replace("connect-src ", &format!("connect-src 'self' ws://{host} ")),
            )
            .body(Full::new(Bytes::from_static(bytes)))
            .expect("a valid response"),
        None => refuse(StatusCode::NOT_FOUND),
    }
}

include!(concat!(env!("OUT_DIR"), "/page_files.rs"));

/// tauri.conf.json's, which lets the page reach only its own socket and server (asking whether it's back).
pub const CSP: &str = "default-src 'self'; connect-src ipc: http://ipc.localhost; style-src 'self' 'unsafe-inline'";

/// By the extensions `dist/` has.
fn content_type(file: &str) -> &'static str {
    match file.rsplit_once('.').map_or("", |(_, extension)| extension) {
        "html" => "text/html",
        "js" => "text/javascript",
        "css" => "text/css",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "mp3" => "audio/mpeg",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    }
}

fn sends_cookie(headers: &HeaderMap, cookie: &str) -> bool {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .any(|value| value.split(';').any(|sent| sent.trim() == cookie))
}

/// A socket for `own_page`'s tab: a browser sends the cookie with another site's socket too.
fn upgrade(request: Request<Incoming>, server: Arc<Server>, own_page: &str) -> Response<Full<Bytes>> {
    let headers = request.headers();
    if headers.get(ORIGIN).is_none_or(|origin| origin != own_page) {
        return refuse(StatusCode::FORBIDDEN);
    }
    if !sends_cookie(headers, &server.cookie) {
        return refuse(StatusCode::UNAUTHORIZED);
    }
    let projects = projects_of(request.uri().query().unwrap_or_default());
    switch_to_websocket(request, |socket| talk(socket, server, projects))
}

pub fn is_websocket_request(headers: &HeaderMap) -> bool {
    headers
        .get(UPGRADE)
        .is_some_and(|upgrade| upgrade.as_bytes().eq_ignore_ascii_case(b"websocket"))
}

/// Answers a WebSocket's request, already allowed, and hands `talk` the socket.
pub fn switch_to_websocket<T: Future<Output = ()> + Send>(
    mut request: Request<Incoming>,
    talk: impl FnOnce(WebSocketStream<TokioIo<Upgraded>>) -> T + Send + 'static,
) -> Response<Full<Bytes>> {
    let headers = request.headers();
    let Some(key) = headers.get(SEC_WEBSOCKET_KEY).filter(|_| is_websocket_request(headers)) else {
        return refuse(StatusCode::BAD_REQUEST);
    };
    let accept = derive_accept_key(key.as_bytes());
    let upgrading = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        if let Ok(upgraded) = upgrading.await {
            talk(WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await).await;
        }
    });
    reply(StatusCode::SWITCHING_PROTOCOLS)
        .header(CONNECTION, "upgrade")
        .header(UPGRADE, "websocket")
        .header(SEC_WEBSOCKET_ACCEPT, accept)
        .body(Full::default())
        .expect("a valid response")
}

/// A page's call: answered with `{"id", "answer"}` or `{"id", "error"}`, a spawned command's when it's done.
#[derive(Deserialize)]
struct Call {
    id: u64,
    command: String,
    #[serde(default)]
    arguments: Value,
}

fn answer_call(id: u64, answer: Answer) -> Message {
    Message::text(
        match answer {
            Ok(answer) => json!({"id": id, "answer": answer}),
            Err(error) => json!({"id": id, "error": error}),
        }
        .to_string(),
    )
}

/// The projects a socket's page shows, in tab order: its URL's `?project=<path>&project=<path>`, which the page passes
/// on. None: the page is the panel.
fn projects_of(query: &str) -> Vec<String> {
    form_urlencoded::parse(query.as_bytes())
        .filter(|(name, _)| name == "project")
        .map(|(_, path)| path.into_owned())
        .collect()
}

/// A tab, while its socket is open: a window labelled `web-<n>` holding `projects`, or a panel labelled `panel-<n>`,
/// which its first frame `{"label", "os"}` tells it, with this machine's OS. Calls run in the order they come, as
/// Tauri's handler runs them, so an inline command still runs before the next.
// ponytail: a project in two tabs (a reload's new socket before the old one's close) is held by both until then.
async fn talk<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    socket: WebSocketStream<S>,
    server: Arc<Server>,
    projects: Vec<String>,
) {
    let tab = server.tabs.fetch_add(1, Ordering::Relaxed);
    let label = if projects.is_empty() {
        format!("panel-{tab}")
    } else {
        format!("web-{tab}")
    };
    let app = server.app.clone();
    if !projects.is_empty() {
        app.edit_windows(|windows| windows.insert(label.clone(), projects));
    }
    let (mut sink, mut stream) = socket.split();
    let (sending, mut outgoing) = unbounded_channel();
    let sockets = &server.sockets;
    sockets
        .0
        .lock()
        .expect("sockets lock")
        .insert(label.clone(), sending.clone());
    let _ = sending.send(Message::text(
        json!({"label": label, "os": std::env::consts::OS}).to_string(),
    ));
    let writer = tokio::spawn(async move {
        while let Some(message) = outgoing.recv().await {
            if sink.send(message).await.is_err() {
                break;
            }
        }
    });
    while let Some(Ok(message)) = stream.next().await {
        let Message::Text(text) = message else { continue };
        // A page that doesn't speak this isn't ours.
        let Ok(call) = serde_json::from_str::<Call>(&text) else {
            break;
        };
        let caller = Caller {
            label: label.clone(),
            app: app.clone(),
        };
        let _ = match server.commands.call(&call.command, caller, call.arguments) {
            None => sending.send(answer_call(call.id, Err(format!("unknown command {}", call.command)))),
            Some(Reply::Ready(answer)) => sending.send(answer_call(call.id, answer)),
            Some(Reply::Pending(task)) => {
                let sending = sending.clone();
                tokio::spawn(async move { sending.send(answer_call(call.id, task.await)) });
                Ok(())
            }
        };
    }
    sockets.0.lock().expect("sockets lock").remove(&label);
    app.forget_window(&label);
    writer.abort();
}

#[cfg(test)]
mod tests {
    use super::*;
    use hyper::header::HeaderValue;

    #[test]
    fn embeds_the_page() {
        assert!(PAGE_FILES.iter().any(|(name, _)| *name == "/index.html"));
    }

    #[test]
    fn finds_the_sign_ins_cookie_among_the_browsers() {
        let mut headers = HeaderMap::new();
        headers.append(COOKIE, HeaderValue::from_static("theme=dark; ide-token-47310=ab12"));
        assert!(sends_cookie(&headers, "ide-token-47310=ab12"));
        assert!(!sends_cookie(&headers, "ide-token-47310=ab"));
        assert!(!sends_cookie(&headers, "ide-token-47311=ab12"));
    }

    #[test]
    fn answers_a_loopback_server_only_by_its_printed_address() {
        let mut headers = HeaderMap::new();
        headers.insert(HOST, HeaderValue::from_static("rebound.example:47310"));
        assert_eq!(page_host(&headers, Some("127.0.0.1:47310")), None);
        assert_eq!(page_host(&headers, None), Some("rebound.example:47310"));
        headers.insert(HOST, HeaderValue::from_static("127.0.0.1:47310"));
        assert_eq!(page_host(&headers, Some("127.0.0.1:47310")), Some("127.0.0.1:47310"));
        assert_eq!(page_host(&HeaderMap::new(), None), None);
    }

    #[test]
    fn reads_the_pages_projects_from_its_query() {
        assert_eq!(
            projects_of("project=C%3A%5Cide&project=C%3A%5Cquill&x=1"),
            ["C:\\ide", "C:\\quill"]
        );
        assert!(projects_of("").is_empty());
    }

    #[test]
    fn answers_a_call_by_its_id() {
        assert_eq!(
            answer_call(7, Ok(json!(["a"]))),
            Message::text(r#"{"answer":["a"],"id":7}"#)
        );
        assert_eq!(
            answer_call(8, Err("no".to_owned())),
            Message::text(r#"{"error":"no","id":8}"#)
        );
    }
}
