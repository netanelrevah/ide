// Runner commands: kill a run; shells (herdr-core terminals) also take input and resizes. One-shot runs start only
// from a command that builds its own pipeline (search.rs, git.rs), through `Run`.
use super::caller::{Caller, ChannelId};
use crate::files::ProjectFiles;
use crate::runner::{Event, on_path, start};
use crate::search::fd_program;
use crate::terminals::{Listed, ProjectTerminal, Size};
use ide_macros::command;
use serde::Deserialize;
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::Path;

/// A started run: its id, for `kill`, and the pipeline Rust built, for the webview to show.
#[derive(serde::Serialize)]
pub struct Started {
    id: u32,
    pub(super) pipeline: Vec<Vec<String>>,
}

/// A one-shot run's arguments: project folder `cwd` it runs in, the channel its output arrives on in batches (`Exit`
/// last), and the tool's own.
#[derive(Deserialize)]
pub(super) struct Run<A> {
    pub cwd: String,
    events: ChannelId,
    #[serde(flatten)]
    pub arguments: A,
}

pub(super) type Pipeline = Vec<Vec<String>>;

/// What a call may return: a pipeline, one with its first command's stdin, or either unless it fails.
pub(super) trait Runnable {
    fn into_run(self) -> Result<(Pipeline, Option<Vec<u8>>), String>;
}

impl Runnable for Pipeline {
    fn into_run(self) -> Result<(Pipeline, Option<Vec<u8>>), String> {
        Ok((self, None))
    }
}

impl Runnable for (Pipeline, Vec<u8>) {
    fn into_run(self) -> Result<(Pipeline, Option<Vec<u8>>), String> {
        Ok((self.0, Some(self.1)))
    }
}

impl<T: Runnable> Runnable for Result<T, String> {
    fn into_run(self) -> Result<(Pipeline, Option<Vec<u8>>), String> {
        self?.into_run()
    }
}

impl<A> Run<A> {
    /// Runs the pipeline `build` makes from the arguments, once `cwd` is checked to be one of the caller's projects.
    pub(super) fn start<R: Runnable>(
        self,
        caller: Caller,
        build: impl FnOnce(&str, A) -> R,
    ) -> Result<Started, String> {
        caller.check_project(&self.cwd)?;
        let (pipeline, input) = build(&self.cwd, self.arguments).into_run()?;
        let events = caller.channel(self.events)?;
        let id = start(
            &caller.app.runs,
            &pipeline,
            &self.cwd,
            HashMap::new(),
            input,
            move |e: Vec<Event>| events.send(&e),
        )
        .map_err(|e| format!("{pipeline:?}: {e}"))?;
        Ok(Started { id, pipeline })
    }
}

/// Runs the machine's shell through herdr-core in `checkout`, one of project `cwd`'s, starting in `start_in` (a folder
/// inside the checkout; the checkout itself when none), and returns its id (`t7`); never
/// another program, the webview only types into it. `shell_key` (the webview's) names it to its agent's MCP endpoint.
/// `events` gets raw output as ArrayBuffers, then the `Exit` event. It outlives the calling window.
#[command]
async fn open_terminal(
    caller: Caller,
    #[project] cwd: String,
    checkout: String,
    start_in: Option<String>,
    shell_key: String,
    #[serde(flatten)] size: Size,
    events: ChannelId,
) -> Result<String, String> {
    crate::mcp_server::check_shell_key(&shell_key)?;
    let mut env = caller.app.token.shell_environment(&cwd, &shell_key);
    let argv = env
        .as_object_mut()
        .and_then(|env| caller.app.shell_integration.command(&find_shell(), env));
    let start_in = match start_in {
        Some(folder) => {
            let folder = Path::new(&checkout).join(folder);
            let files = ProjectFiles::new(&checkout);
            files
                .resolve(&folder)
                .map_err(|e| format!("{}: {e}", folder.display()))?;
            folder.to_string_lossy().into_owned()
        }
        None => checkout.clone(),
    };
    let events = caller.channel(events)?;
    caller
        .app
        .terminals
        .open(
            &cwd,
            &checkout,
            &start_in,
            &shell_key,
            argv,
            env,
            size,
            &caller.label,
            events,
        )
        .await
        .map_err(|e| format!("shell: {e}"))
}

/// Moves a live terminal's output to `events` and the calling window: its screen first, then as `open_terminal`.
/// Fails once it exited.
#[command]
async fn attach_terminal(
    caller: Caller,
    id: String,
    #[serde(flatten)] size: Size,
    events: ChannelId,
) -> Result<(), String> {
    let events = caller.channel(events)?;
    caller
        .app
        .terminals
        .attach(&id, size, &caller.label, events)
        .await
        .map_err(|e| format!("terminal {id}: {e}"))
}

/// Starts reconnecting to herdr-core again, after the tabs were told it gave up.
#[command]
fn reconnect_terminals(caller: Caller) -> Result<(), Infallible> {
    caller.app.terminals.clone().reconnect();
    Ok(())
}

/// The project's live shells to reattach, in start order: those no other window shows.
#[command]
async fn project_terminals(caller: Caller, #[project] cwd: String) -> std::io::Result<Vec<ProjectTerminal>> {
    caller.app.terminals.of_project(&cwd, &caller.label).await
}

/// Every live terminal of herdr-core, in start order, for the tray.
#[command]
async fn terminals(caller: Caller) -> std::io::Result<Vec<Listed>> {
    caller.app.terminals.list().await
}

/// Those of `names` the Runner finds on PATH; `fd` by the name it has here.
#[command]
fn programs_on_path(names: Vec<String>) -> Result<Vec<String>, Infallible> {
    let found = |name: &String| on_path(if name == "fd" { fd_program(on_path) } else { name });
    Ok(names.into_iter().filter(found).collect())
}

/// For the tab's icon.
#[command]
fn default_shell() -> Result<String, Infallible> {
    Ok(find_shell())
}

/// The shell `open_terminal` runs (hc's pick: PowerShell 7 when on PATH, else the built-in 5; Unix: $SHELL).
fn find_shell() -> String {
    if cfg!(windows) {
        (if on_path("pwsh") { "pwsh.exe" } else { "powershell.exe" }).into()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    }
}

// Input and resizes stay inline: spawned ones run concurrently, so keystrokes could land out of order.
#[command(inline)]
fn write_terminal(caller: Caller, id: String, data: String) -> std::io::Result<()> {
    caller.app.terminals.write(&id, data.as_bytes())
}

#[command(inline)]
fn write_terminal_reply(caller: Caller, id: String, data: String) -> std::io::Result<()> {
    caller.app.terminals.write_reply(&id, data.as_bytes())
}

#[command(inline)]
fn resize_terminal(caller: Caller, id: String, #[serde(flatten)] size: Size) -> std::io::Result<()> {
    caller.app.terminals.resize(&id, size)
}

/// The window's cell size and colours, as hc's `Display`: what herdr-core tells a program asking the terminal.
#[command(inline)]
fn show_terminal_display(caller: Caller, id: String, display: serde_json::Value) -> std::io::Result<()> {
    caller.app.terminals.show_display(&id, display)
}

#[command]
async fn kill_terminal(caller: Caller, id: String) -> std::io::Result<()> {
    caller.app.terminals.kill(&id).await
}

/// A fresh herdr-core process; the shells keep running and their tabs reattach.
#[command]
async fn restart_terminal_core(caller: Caller) -> std::io::Result<()> {
    caller.app.terminals.restart_core().await
}

/// `hc update`: what it answered ("herdr-core 0.4.0 is the latest").
#[command]
async fn update_terminal_core(caller: Caller) -> std::io::Result<String> {
    caller.app.terminals.update_core().await
}

#[command(inline)]
fn kill(caller: Caller, id: u32) -> std::io::Result<()> {
    caller.app.runs.kill(id)
}
