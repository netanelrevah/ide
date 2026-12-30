// Runner commands: kill a run; shells (herdr-core terminals) also take input and resizes. One-shot runs start only
// from a command that builds its own pipeline (search.rs, git.rs), through `Run`.
use super::caller::{Caller, ChannelId};
use super::commands::{Commands, Id, Project};
use crate::files::ProjectFiles;
use crate::runner::{Event, on_path, start};
use crate::search::fd_program;
use crate::terminals::{Listed, ProjectTerminal, Size};
use serde::Deserialize;
use serde::de::IgnoredAny;
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::Path;

pub fn add(commands: Commands) -> Commands {
    commands
        .add_async("open_terminal", open_terminal)
        .add_async("attach_terminal", attach_terminal)
        .add("reconnect_terminals", reconnect_terminals)
        .add_async("project_terminals", project_terminals)
        .add_async("terminals", terminals)
        .add("programs_on_path", programs_on_path)
        .add("default_shell", |_, _: IgnoredAny| Ok::<_, Infallible>(default_shell()))
        .add_inline("write_terminal", write_terminal)
        .add_inline("write_terminal_reply", write_terminal_reply)
        .add_inline("resize_terminal", resize_terminal)
        .add_inline("show_terminal_display", show_terminal_display)
        .add_async("kill_terminal", kill_terminal)
        .add_async("restart_terminal_core", restart_terminal_core)
        .add_async("update_terminal_core", update_terminal_core)
        .add_inline("kill", kill)
}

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

impl<A> Run<A> {
    /// Runs the pipeline `build` makes from the arguments, once `cwd` is checked to be one of the caller's projects.
    pub(super) fn start(
        self,
        caller: Caller,
        build: impl FnOnce(&str, A) -> Vec<Vec<String>>,
    ) -> Result<Started, String> {
        self.start_with_input(caller, |cwd, arguments| Ok((build(cwd, arguments), None)))
    }

    /// As `start`, `build` also giving the first command's stdin, or failing.
    pub(super) fn start_with_input(
        self,
        caller: Caller,
        build: impl FnOnce(&str, A) -> Result<(Vec<Vec<String>>, Option<Vec<u8>>), String>,
    ) -> Result<Started, String> {
        caller.check_project(&self.cwd)?;
        let (pipeline, input) = build(&self.cwd, self.arguments)?;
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Opening {
    cwd: String,
    checkout: String,
    start_in: Option<String>,
    shell_key: String,
    #[serde(flatten)]
    size: Size,
    events: ChannelId,
}

/// Runs the machine's shell through herdr-core in `checkout`, one of project `cwd`'s, starting in `start_in` (a folder
/// inside the checkout; the checkout itself when none), and returns its id (`t7`); never
/// another program, the webview only types into it. `shell_key` (the webview's) names it to its agent's MCP endpoint.
/// `events` gets raw output as ArrayBuffers, then the `Exit` event. It outlives the calling window.
async fn open_terminal(caller: Caller, opening: Opening) -> Result<String, String> {
    let Opening {
        cwd,
        checkout,
        start_in,
        shell_key,
        size,
        events,
    } = opening;
    crate::mcp_server::check_shell_key(&shell_key)?;
    let mut env = caller.app.token.shell_environment(&cwd, &shell_key);
    let argv = env
        .as_object_mut()
        .and_then(|env| caller.app.shell_integration.command(&default_shell(), env));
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

#[derive(Deserialize)]
struct Attaching {
    id: String,
    #[serde(flatten)]
    size: Size,
    events: ChannelId,
}

/// Moves a live terminal's output to `events` and the calling window: its screen first, then as `open_terminal`.
/// Fails once it exited.
async fn attach_terminal(caller: Caller, Attaching { id, size, events }: Attaching) -> Result<(), String> {
    let events = caller.channel(events)?;
    caller
        .app
        .terminals
        .attach(&id, size, &caller.label, events)
        .await
        .map_err(|e| format!("terminal {id}: {e}"))
}

/// Starts reconnecting to herdr-core again, after the tabs were told it gave up.
fn reconnect_terminals(caller: Caller, _: IgnoredAny) -> Result<(), Infallible> {
    caller.app.terminals.clone().reconnect();
    Ok(())
}

/// The project's live shells to reattach, in start order: those no other window shows.
async fn project_terminals(caller: Caller, Project { cwd }: Project) -> Result<Vec<ProjectTerminal>, String> {
    caller
        .app
        .terminals
        .of_project(&cwd, &caller.label)
        .await
        .map_err(|e| e.to_string())
}

/// Every live terminal of herdr-core, in start order, for the tray.
async fn terminals(caller: Caller, _: IgnoredAny) -> Result<Vec<Listed>, String> {
    caller.app.terminals.list().await.map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct Programs {
    names: Vec<String>,
}

/// Those of `names` the Runner finds on PATH; `fd` by the name it has here.
fn programs_on_path(_: Caller, Programs { names }: Programs) -> Result<Vec<String>, Infallible> {
    let found = |name: &String| on_path(if name == "fd" { fd_program(on_path) } else { name });
    Ok(names.into_iter().filter(found).collect())
}

/// The shell `open_terminal` runs (hc's pick: PowerShell 7 when on PATH, else the built-in 5; Unix: $SHELL), for its
/// tab icon.
fn default_shell() -> String {
    if cfg!(windows) {
        (if on_path("pwsh") { "pwsh.exe" } else { "powershell.exe" }).into()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    }
}

// Input and resizes stay inline: spawned ones run concurrently, so keystrokes could land out of order.
#[derive(Deserialize)]
struct Input {
    id: String,
    data: String,
}

fn write_terminal(caller: Caller, Input { id, data }: Input) -> Result<(), String> {
    caller
        .app
        .terminals
        .write(&id, data.as_bytes())
        .map_err(|e| e.to_string())
}

fn write_terminal_reply(caller: Caller, Input { id, data }: Input) -> Result<(), String> {
    caller
        .app
        .terminals
        .write_reply(&id, data.as_bytes())
        .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct Resizing {
    id: String,
    #[serde(flatten)]
    size: Size,
}

fn resize_terminal(caller: Caller, Resizing { id, size }: Resizing) -> Result<(), String> {
    caller.app.terminals.resize(&id, size).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct Display {
    id: String,
    display: serde_json::Value,
}

/// The window's cell size and colours, as hc's `Display`: what herdr-core tells a program asking the terminal.
fn show_terminal_display(caller: Caller, Display { id, display }: Display) -> Result<(), String> {
    caller
        .app
        .terminals
        .show_display(&id, display)
        .map_err(|e| e.to_string())
}

async fn kill_terminal(caller: Caller, Id { id }: Id<String>) -> Result<(), String> {
    caller.app.terminals.kill(&id).await.map_err(|e| e.to_string())
}

/// A fresh herdr-core process; the shells keep running and their tabs reattach.
async fn restart_terminal_core(caller: Caller, _: IgnoredAny) -> Result<(), String> {
    caller.app.terminals.restart_core().await.map_err(|e| e.to_string())
}

/// `hc update`: what it answered ("herdr-core 0.4.0 is the latest").
async fn update_terminal_core(caller: Caller, _: IgnoredAny) -> Result<String, String> {
    caller.app.terminals.update_core().await.map_err(|e| e.to_string())
}

fn kill(caller: Caller, Id { id }: Id<u32>) -> Result<(), String> {
    caller.app.runs.kill(id).map_err(|e| e.to_string())
}
