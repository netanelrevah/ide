// The webapp's server, for `ide server run`: the page's files and a socket per browser tab, on localhost unless
// `--listen` says otherwise (a container, a machine reached through a forwarded port). A tab's socket
// carries what Tauri's IPC carries for a window: the page's calls, their answers and its channels' output. Its commands
// run git and shells, so the socket takes only its own page (the Origin) signed in once (the token's cookie).
use crate::ipc::{Answer, Caller, ChannelId, Commands, Reply};
use crate::tray;
use futures_util::{SinkExt, StreamExt};
use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::header::{
    CONNECTION, CONTENT_SECURITY_POLICY, CONTENT_TYPE, COOKIE, HOST, HeaderMap, LOCATION, ORIGIN, SEC_WEBSOCKET_ACCEPT,
    SEC_WEBSOCKET_KEY, SET_COOKIE, UPGRADE,
};
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager};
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

impl Sockets {
    /// Channel `id` of tab `label`: a JSON message goes as a text frame naming the channel, raw bytes (a terminal's
    /// output) as a binary frame led by the channel's id, big-endian.
    pub fn channel<T>(&self, label: &str, id: ChannelId) -> Option<Channel<T>> {
        let socket = self.0.lock().expect("sockets lock").get(label)?.clone();
        Some(Channel::new(move |body| {
            let _ = socket.send(match body {
                InvokeResponseBody::Json(message) => {
                    Message::text(format!(r#"{{"channel":{},"message":{message}}}"#, id.0))
                }
                InvokeResponseBody::Raw(bytes) => Message::binary([&id.0.to_be_bytes()[..], &bytes].concat()),
            });
            Ok(())
        }))
    }
}

/// This process is `ide server run`, whose pages are browser tabs.
pub fn is_server(app: &AppHandle) -> bool {
    app.try_state::<Sockets>().is_some()
}

/// Rust's event `event` for the pages of `target` (a window's or a tab's label), or for every page: Tauri's emit for
/// windows, a text frame `{"event", "payload"}` for tabs.
pub fn notify<S: Serialize + Clone>(
    app: &AppHandle,
    target: Option<&str>,
    event: &str,
    payload: S,
) -> tauri::Result<()> {
    if let Some(sockets) = app.try_state::<Sockets>() {
        let frame = Message::text(json!({"event": event, "payload": serde_json::to_value(&payload)?}).to_string());
        for (label, socket) in sockets.0.lock().expect("sockets lock").iter() {
            if target.is_none_or(|target| target == label) {
                let _ = socket.send(frame.clone());
            }
        }
    }
    match target {
        Some(label) => app.emit_to(label, event, payload),
        None => app.emit(event, payload),
    }
}

struct Server {
    app: AppHandle,
    commands: Arc<Commands>,
    /// `<name>=<token>`: the cookie the sign-in sets. Named by the port, so two servers' tabs keep their own.
    cookie: String,
    /// tauri.conf.json's, which lets the page reach only its own socket and server (asking whether it's back).
    csp: String,
    /// The one Host a loopback server answers: the printed URL's. None: any, a server reached from elsewhere (a
    /// container's published port, a forwarded one).
    loopback_host: Option<String>,
    tabs: AtomicU64,
}

/// Serves on `listen`:`port`, else on `PORT` or any free port, until the IDE exits; prints the URL that signs a browser
/// in, on this machine or through a forwarded port.
pub async fn serve(
    app: AppHandle,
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
    let csp = app.config().app.security.csp.as_ref().expect("tauri.conf.json's csp");
    let server = Arc::new(Server {
        csp: csp.to_string(),
        app,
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
    if !is_asset_path(path) {
        return refuse(StatusCode::NOT_FOUND);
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
    match server.app.asset_resolver().get(file.to_owned()) {
        Some(asset) => reply(StatusCode::OK)
            .header(CONTENT_TYPE, asset.mime_type())
            .header(
                CONTENT_SECURITY_POLICY,
                server
                    .csp
                    .replace("connect-src ", &format!("connect-src 'self' ws://{host} ")),
            )
            .body(Full::new(asset.bytes.into()))
            .expect("a valid response"),
        None => refuse(StatusCode::NOT_FOUND),
    }
}

/// A path the page's files can be read by: a dev build reads them from `dist/` on disk, so no `..` and no drive.
fn is_asset_path(path: &str) -> bool {
    path.split('/').all(|part| part != ".." && !part.contains([':', '\\']))
}

fn sends_cookie(headers: &HeaderMap, cookie: &str) -> bool {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .any(|value| value.split(';').any(|sent| sent.trim() == cookie))
}

/// A socket for `own_page`'s tab: a browser sends the cookie with another site's socket too.
fn upgrade(mut request: Request<Incoming>, server: Arc<Server>, own_page: &str) -> Response<Full<Bytes>> {
    let headers = request.headers();
    if headers.get(ORIGIN).is_none_or(|origin| origin != own_page) {
        return refuse(StatusCode::FORBIDDEN);
    }
    if !sends_cookie(headers, &server.cookie) {
        return refuse(StatusCode::UNAUTHORIZED);
    }
    let is_websocket = headers
        .get(UPGRADE)
        .is_some_and(|upgrade| upgrade.as_bytes().eq_ignore_ascii_case(b"websocket"));
    let Some(key) = headers.get(SEC_WEBSOCKET_KEY).filter(|_| is_websocket) else {
        return refuse(StatusCode::BAD_REQUEST);
    };
    let accept = derive_accept_key(key.as_bytes());
    let projects = projects_of(request.uri().query().unwrap_or_default());
    let upgrading = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        if let Ok(upgraded) = upgrading.await {
            talk(
                WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await,
                server,
                projects,
            )
            .await;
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
    let url = tauri::Url::parse(&format!("http://page/?{query}")).expect("a query in a URL");
    url.query_pairs()
        .filter(|(name, _)| name == "project")
        .map(|(_, path)| path.into_owned())
        .collect()
}

/// A tab, while its socket is open: a window labelled `web-<n>` holding `projects`, or a panel labelled `panel-<n>`,
/// which its first frame `{"label"}` tells it. Calls run in the order they come, as Tauri's handler runs them, so an inline
/// command still runs before the next.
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
    if !projects.is_empty() {
        let windows = server.app.state::<tray::Windows>();
        windows.edit(&server.app, |windows| windows.insert(label.clone(), projects));
    }
    let (mut sink, mut stream) = socket.split();
    let (sending, mut outgoing) = unbounded_channel();
    let sockets = server.app.state::<Sockets>();
    sockets
        .0
        .lock()
        .expect("sockets lock")
        .insert(label.clone(), sending.clone());
    let _ = sending.send(Message::text(json!({"label": label}).to_string()));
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
            app: server.app.clone(),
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
    crate::forget_window(&server.app, &label);
    writer.abort();
}

#[cfg(test)]
mod tests {
    use super::*;
    use hyper::header::HeaderValue;

    #[test]
    fn reads_no_file_outside_the_pages_folder() {
        assert!(is_asset_path("/"));
        assert!(is_asset_path("/assets/index-1a2b.js"));
        assert!(!is_asset_path("/../secret"));
        assert!(!is_asset_path("/assets/../../secret"));
        assert!(!is_asset_path("/C:/Windows/win.ini"));
        assert!(!is_asset_path("/..\\secret"));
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
