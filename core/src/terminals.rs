// The IDE's shells, run by herdr-core: one connection per IDE process, opened on first use (hc starts its core), and
// which window shows each shell. A shell no window shows is free for any window holding its project to attach.
// herdr-core keeps the shells through its own restarts: a dropped connection reconnects and reattaches every shown
// shell, and a shell recovered in place (`restarted`) reattaches too. Only an exit or a kill ends a tab.
use crate::herdr::{self, Herdr, Sink};
use crate::ipc::Channel;
use crate::runner::Event as RunnerEvent;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Error, ErrorKind, Result};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

/// The label every IDE shell carries: its project. The herdr app's terminals have none.
const PROJECT: &str = "ide.cwd";
/// The checkout it runs in: the project's folder or one of its worktrees (none on shells from before worktrees).
const CHECKOUT: &str = "ide.checkout";
/// Its key in its agent's MCP endpoint, which its tasks are kept under (none on shells from before keys).
const SHELL_KEY: &str = "ide.shell-key";
/// Scrollback lines an attach shows above the screen.
const HISTORY: u32 = 1000;
/// xterm's full reset (RIS).
const RESET: &[u8] = b"\x1bc";
/// Written to the shown tabs once reconnecting has failed for a few seconds; the reattach's reset clears it.
const UNREACHABLE: &[u8] = b"\r\n\x1b[31m[herdr-core unreachable: reconnecting]\x1b[0m\r\n";

/// How long reconnecting keeps trying before the tabs get a Reconnect button instead.
const GIVE_UP_AFTER: Duration = Duration::from_secs(300);

/// The waits between tries, doubling from 250 ms to 30 s, until they add up to `total`.
fn retry_delays(total: Duration) -> impl Iterator<Item = Duration> {
    let (mut waited, mut delay) = (Duration::ZERO, Duration::from_millis(250));
    std::iter::from_fn(move || {
        (waited < total).then(|| {
            waited += delay;
            let tried = delay;
            delay = (delay * 2).min(Duration::from_secs(30));
            tried
        })
    })
}

/// A shell's stream to a window, with what it takes to attach it again.
struct Shown {
    channel: u32,
    /// What xterm's own replies go as: AUTOMATIC_INPUT, or DATA to a core that doesn't know it.
    reply_kind: u8,
    window: String,
    cwd: String,
    cols: u16,
    rows: u16,
    /// The window's cell size and colours (hc's `Display`), for programs that ask the terminal; null until sent.
    display: Value,
    events: Channel,
}

#[derive(Default)]
pub struct Terminals {
    /// An isolated core (`HC_SESSION`, for tests); `None` is the user's own.
    session: Option<String>,
    connecting: tokio::sync::Mutex<()>,
    herdr: Mutex<Option<Arc<Herdr>>>,
    shown: Mutex<HashMap<String, Shown>>,
}

/// An IDE shell for the tray: `window` the label showing it (`None`: no window); `started` in Unix milliseconds.
#[derive(serde::Serialize)]
pub struct Listed {
    id: String,
    cwd: String,
    shell: String,
    window: Option<String>,
    started: u64,
}

/// A project's shell to reattach, the checkout it runs in and its key.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct ProjectTerminal {
    id: String,
    checkout: String,
    key: Option<String>,
}

fn not_shown(id: &str) -> Error {
    Error::new(ErrorKind::NotFound, format!("no window shows terminal {id}"))
}

fn terminals_of(listed: &Value) -> impl Iterator<Item = &Value> {
    listed.as_array().into_iter().flatten()
}

impl Terminals {
    fn current(&self) -> Option<Arc<Herdr>> {
        self.herdr.lock().unwrap().clone().filter(|herdr| herdr.is_live())
    }

    async fn herdr(self: &Arc<Self>) -> Result<Arc<Herdr>> {
        let _connecting = self.connecting.lock().await;
        if let Some(herdr) = self.current() {
            return Ok(herdr);
        }
        let herdr = Arc::new(Herdr::connect(self.session.as_deref()).await?);
        let subscribed = herdr
            .open("events.subscribe", json!({}), self.make_events_sink())
            .await?;
        *self.herdr.lock().unwrap() = Some(herdr.clone());
        self.reattach_all(&herdr, &subscribed["terminals"]).await;
        Ok(herdr)
    }

    /// The core's events, JSON lines: a status to its tab, a recovered shell attached again; the stream's end (a core
    /// restart or stop, the connection gone) reconnects.
    fn make_events_sink(self: &Arc<Self>) -> Sink {
        let terminals = Arc::downgrade(self);
        let mut pending = Vec::new();
        Box::new(move |kind, payload| {
            let Some(terminals) = terminals.upgrade() else {
                return;
            };
            match kind {
                herdr::DATA => {
                    pending.extend(payload);
                    while let Some(end) = pending.iter().position(|&b| b == b'\n') {
                        let line: Vec<u8> = pending.drain(..=end).collect();
                        if let Ok(message) = serde_json::from_slice(&line) {
                            terminals.on_event(&message);
                        }
                    }
                }
                herdr::CLOSE => {
                    terminals.herdr.lock().unwrap().take();
                    terminals.reconnect();
                }
                _ => {}
            }
        })
    }

    fn on_event(self: &Arc<Self>, message: &Value) {
        let params = &message["params"];
        match (message["method"].as_str(), params["type"].as_str()) {
            (Some("event"), Some("status")) => self.show_status(&params["terminal"], &params["data"]["status"]),
            (Some("event"), Some("size")) => self.show_size(&params["terminal"], &params["data"]),
            (Some("event"), Some("restarted")) => {
                if let Some(id) = params["terminal"].as_str() {
                    tokio::spawn(self.clone().reattach(id.to_owned()));
                }
            }
            (Some("missed"), _) => terminals_of(&params["terminals"]).for_each(|t| {
                self.show_status(&t["address"], &t["status"]);
                self.show_size(&t["address"], t);
            }),
            _ => {}
        }
    }

    fn show_status(&self, id: &Value, status: &Value) {
        self.tell(id, &json!({"kind": "status", "status": status}));
    }

    /// herdr-core gives a shell the size of the viewer used last (typed in, focused, resized), another IDE's or
    /// `hc attach`'s too: the tab draws at it.
    fn show_size(&self, id: &Value, size: &Value) {
        self.tell(id, &json!({"kind": "size", "cols": size["cols"], "rows": size["rows"]}));
    }

    fn tell(&self, id: &Value, message: &Value) {
        if let Some(events) = id
            .as_str()
            .and_then(|id| self.shown.lock().unwrap().get(id).map(|s| s.events.clone()))
        {
            events.send(message);
        }
    }

    /// Until connected again, while a window shows a shell; past a core restart's few seconds, the tabs say so, and
    /// after `GIVE_UP_AFTER` they say it stopped (their Reconnect starts it again).
    pub fn reconnect(self: Arc<Self>) {
        tokio::spawn(async move {
            for delay in retry_delays(GIVE_UP_AFTER) {
                if self.shown.lock().unwrap().is_empty() || self.herdr().await.is_ok() {
                    return;
                }
                if delay == Duration::from_secs(4) {
                    for shown in self.shown.lock().unwrap().values() {
                        shown.events.send_raw(UNREACHABLE.to_vec());
                    }
                }
                tokio::time::sleep(delay).await;
            }
            for shown in self.shown.lock().unwrap().values() {
                shown.events.send(&json!({"kind": "unreachable"}));
            }
        });
    }

    /// A new connection attaches every shown shell again; one that's gone ends its tab, one waiting for its new shell
    /// comes back with `restarted`.
    async fn reattach_all(self: &Arc<Self>, herdr: &Herdr, live: &Value) {
        let ids: Vec<String> = self.shown.lock().unwrap().keys().cloned().collect();
        for id in ids {
            if self.reattach_on(herdr, &id).await.is_err()
                && !terminals_of(live).any(|t| t["address"] == id.as_str() && t["state"] == "live")
                && let Some(gone) = self.shown.lock().unwrap().remove(&id)
            {
                gone.events.send(&RunnerEvent::Exit { code: None });
            }
        }
    }

    async fn reattach(self: Arc<Self>, id: String) {
        if let Some(herdr) = self.current() {
            let _ = self.reattach_on(&herdr, &id).await;
        }
    }

    async fn reattach_on(self: &Arc<Self>, herdr: &Herdr, id: &str) -> Result<()> {
        let shown = self
            .shown
            .lock()
            .unwrap()
            .get(id)
            .map(|s| (s.cols, s.rows, s.window.clone(), s.events.clone(), s.display.clone()));
        let (cols, rows, window, events, display) = shown.ok_or_else(|| not_shown(id))?;
        self.attach_on(herdr, id, cols, rows, &window, events).await?;
        if display.is_null() {
            Ok(())
        } else {
            self.show_display(id, display)
        }
    }

    /// Output as ArrayBuffers, a reset first: an attach paints the screen and scrollback whole. An exit or a kill ends
    /// the tab with the `Exit` event; any other end (the core restarting or stopping, the shell lost) waits for the
    /// reattach.
    fn make_stream_sink(self: &Arc<Self>, id: &str, events: Channel) -> Sink {
        let (terminals, id) = (Arc::downgrade(self), id.to_owned());
        let mut reset = Some(RESET.to_vec());
        Box::new(move |kind, payload| match kind {
            herdr::DATA => {
                let output = match reset.take() {
                    Some(mut reset) => {
                        reset.extend(payload);
                        reset
                    }
                    None => payload,
                };
                events.send_raw(output);
            }
            herdr::CLOSE => {
                let reason = serde_json::from_slice::<Value>(&payload).unwrap_or_default();
                if matches!(reason["reason"].as_str(), Some("exited" | "killed")) {
                    Weak::upgrade(&terminals).map(|t| t.shown.lock().unwrap().remove(&id));
                    let code = reason["exit_code"].as_i64().map(|code| code as i32);
                    events.send(&RunnerEvent::Exit { code });
                }
            }
            _ => {}
        })
    }

    /// Runs `argv` (`None`: the machine's shell, as the core picks it) labelled with `checkout` (one of project `cwd`'s)
    /// and its key, starting in `start_in`, kept across core restarts, and shows it in `window`, with `env` on top of
    /// the core's environment; returns its id.
    #[allow(clippy::too_many_arguments)]
    pub async fn open(
        self: &Arc<Self>,
        cwd: &str,
        checkout: &str,
        start_in: &str,
        key: &str,
        argv: Option<Vec<String>>,
        env: Value,
        cols: u16,
        rows: u16,
        window: &str,
        events: Channel,
    ) -> Result<String> {
        let labels = json!({PROJECT: cwd, CHECKOUT: checkout, SHELL_KEY: key});
        let size = json!({"cols": cols, "rows": rows});
        let mut run = json!({"cwd": start_in, "size": size, "keep": true, "labels": labels, "env": env});
        if let Some(argv) = argv {
            run["argv"] = argv.into();
        }
        let herdr = self.herdr().await?;
        let run = herdr.call("terminal.run", run).await?;
        let id = run["address"]
            .as_str()
            .ok_or_else(|| Error::other("terminal.run answered no address"))?;
        self.attach_on(&herdr, id, cols, rows, window, events).await?;
        Ok(id.to_owned())
    }

    /// Shows a live terminal in `window`, its screen and scrollback first; another window showing it stops.
    pub async fn attach(self: &Arc<Self>, id: &str, cols: u16, rows: u16, window: &str, events: Channel) -> Result<()> {
        let herdr = self.herdr().await?;
        self.attach_on(&herdr, id, cols, rows, window, events).await
    }

    async fn attach_on(
        self: &Arc<Self>,
        herdr: &Herdr,
        id: &str,
        cols: u16,
        rows: u16,
        window: &str,
        events: Channel,
    ) -> Result<()> {
        let attach = json!({"terminal": id, "cols": cols, "rows": rows, "history": HISTORY});
        let attached = herdr
            .open("terminal.attach", attach, self.make_stream_sink(id, events.clone()))
            .await?;
        events.send(&json!({"kind": "status", "status": attached["terminal"]["status"]}));
        let shown = Shown {
            channel: attached["channel"].as_u64().unwrap_or_default() as u32,
            reply_kind: if herdr.takes_automatic_input && attached["automatic_input"] == true {
                herdr::AUTOMATIC_INPUT
            } else {
                herdr::DATA
            },
            window: window.into(),
            cwd: attached["terminal"]["labels"][PROJECT]
                .as_str()
                .unwrap_or_default()
                .into(),
            cols,
            rows,
            display: Value::Null,
            events: events.clone(),
        };
        // A reattach replaces its own stream, already closed by the core or gone with the old connection.
        if let Some(replaced) = self.shown.lock().unwrap().insert(id.into(), shown)
            && !replaced.events.is_same_as(&events)
        {
            herdr.close(replaced.channel)?;
        }
        Ok(())
    }

    /// Keys for a shown terminal; in the order sent.
    pub fn write(&self, id: &str, data: &[u8]) -> Result<()> {
        let channel = self.shown.lock().unwrap().get(id).ok_or_else(|| not_shown(id))?.channel;
        self.current()
            .ok_or_else(|| not_shown(id))?
            .send(channel, herdr::DATA, data)
    }

    /// What xterm answers a program by itself, in order with the keys: it doesn't make the window the one in use.
    pub fn write_reply(&self, id: &str, data: &[u8]) -> Result<()> {
        let (channel, kind) = {
            let shown = self.shown.lock().unwrap();
            let shown = shown.get(id).ok_or_else(|| not_shown(id))?;
            (shown.channel, shown.reply_kind)
        };
        self.current().ok_or_else(|| not_shown(id))?.send(channel, kind, data)
    }

    /// A shown terminal's new size, kept for its reattach.
    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<()> {
        let channel = {
            let mut shown = self.shown.lock().unwrap();
            let shown = shown.get_mut(id).ok_or_else(|| not_shown(id))?;
            (shown.cols, shown.rows) = (cols, rows);
            shown.channel
        };
        let size = [cols.to_le_bytes(), rows.to_le_bytes()].concat();
        self.current()
            .ok_or_else(|| not_shown(id))?
            .send(channel, herdr::RESIZE, &size)
    }

    /// A shown terminal's cell size and colours, kept for its reattach.
    pub fn show_display(&self, id: &str, display: Value) -> Result<()> {
        let channel = {
            let mut shown = self.shown.lock().unwrap();
            let shown = shown.get_mut(id).ok_or_else(|| not_shown(id))?;
            shown.display = display.clone();
            shown.channel
        };
        self.current()
            .ok_or_else(|| not_shown(id))?
            .send(channel, herdr::FACTS, display.to_string().as_bytes())
    }

    /// The project's live shells, in start order, that no other window shows.
    pub async fn of_project(self: &Arc<Self>, cwd: &str, window: &str) -> Result<Vec<ProjectTerminal>> {
        let listed = self
            .herdr()
            .await?
            .call("terminal.list", json!({"labels": {PROJECT: cwd}}))
            .await?;
        let shown = self.shown.lock().unwrap();
        let free = |id: &str| shown.get(id).is_none_or(|s| s.window == window);
        Ok(terminals_of(&listed["terminals"])
            .filter_map(|t| Some((t["address"].as_str()?, t)))
            .filter(|(id, _)| free(id))
            .map(|(id, t)| ProjectTerminal {
                id: id.into(),
                checkout: t["labels"][CHECKOUT].as_str().unwrap_or(cwd).into(),
                key: t["labels"][SHELL_KEY].as_str().map(Into::into),
            })
            .collect())
    }

    /// Every live IDE shell, in start order; the core's other terminals (the herdr app's, agents') stay out.
    pub async fn list(self: &Arc<Self>) -> Result<Vec<Listed>> {
        let listed = self.herdr().await?.call("terminal.list", json!({})).await?;
        let shown = self.shown.lock().unwrap();
        let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
        Ok(terminals_of(&listed["terminals"])
            .filter_map(|t| Some((t, t["labels"][PROJECT].as_str()?)))
            .map(|(t, cwd)| Listed {
                id: text(&t["address"]),
                cwd: cwd.into(),
                shell: text(&t["argv"][0]),
                window: shown
                    .get(t["address"].as_str().unwrap_or_default())
                    .map(|s| s.window.clone()),
                started: t["created_ms"].as_u64().unwrap_or_default(),
            })
            .collect())
    }

    /// Ends the program and forgets the terminal (hc keeps finished ones listed until removed).
    pub async fn kill(self: &Arc<Self>, id: &str) -> Result<()> {
        let herdr = self.herdr().await?;
        herdr.call("terminal.kill", json!({"terminal": id})).await?;
        self.shown.lock().unwrap().remove(id);
        herdr.call("terminal.rm", json!({"terminal": id})).await.map(drop)
    }

    /// A fresh core process; the shells keep running and their tabs reattach.
    pub async fn restart_core(self: &Arc<Self>) -> Result<()> {
        self.herdr().await?.call("server.restart", json!({})).await.map(drop)
    }

    /// herdr-core's latest release, its core restarted on it as `restart_core`; what hc answered.
    pub async fn update_core(&self) -> Result<String> {
        herdr::update(self.session.as_deref()).await
    }

    /// `window` stops showing its shells (only `cwd`'s when set: a closed or moved project tab); they keep running.
    pub fn detach(&self, window: &str, cwd: Option<&str>) {
        let mut shown = self.shown.lock().unwrap();
        let leaving = |s: &Shown| s.window == window && cwd.is_none_or(|cwd| s.cwd == cwd);
        let herdr = self.current();
        shown.retain(|_, s| {
            if leaving(s)
                && let Some(herdr) = &herdr
            {
                let _ = herdr.close(s.channel);
            }
            !leaving(s)
        });
    }
}

#[cfg(test)]
#[path = "terminals_tests.rs"]
mod tests;
