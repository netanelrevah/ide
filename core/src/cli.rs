// The `ide` command line, `ide <group> <command>` as uv's. A launch parses it before Tauri starts; the running desktop
// app parses a second launch's arguments with it too (tray::on_launch), which that launch parsed first, so they parse.
use crate::agy;
use crate::file_to_open::{Place, split_place};
use crate::mcp_stdio;
use crate::self_update::{self, UpdateOptions};
use crate::update_lane::Lane;
use crate::webapp_server;
use clap::{Parser, Subcommand};
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};

/// The IDE: desktop windows, or a server for browser tabs. `ide <path>` opens a project.
#[derive(Parser, Debug)]
#[command(name = "ide", args_conflicts_with_subcommands = true)]
pub struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
    /// A project folder to open, as `ide desktop open-project <path>`.
    path: Option<PathBuf>,
    /// An update's relaunch, the windows open before coming back. Global: an installer appends it to any arguments,
    /// an earlier update's own `--restore-session` too.
    #[arg(long, global = true, hide = true, overrides_with = "restore_session")]
    pub restore_session: bool,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// The desktop app: its tray, panel and project windows.
    #[command(subcommand)]
    Desktop(Desktop),
    /// The IDE in browser tabs.
    #[command(subcommand)]
    Server(Server),
    /// This installation of the IDE.
    #[command(subcommand, name = "self")]
    Itself(Itself),
    /// The IDE's settings.
    #[command(subcommand)]
    Config(Config),
}

#[derive(Subcommand, Debug)]
enum Desktop {
    /// Starts the app, or shows the running one's panel.
    Run,
    /// Opens a project folder in a window.
    OpenProject { path: PathBuf },
    /// Opens a file in a small window of its own, `<path>[:line[:column]]`.
    OpenFile {
        path: String,
        /// Returns once the file is closed.
        #[arg(long)]
        wait: bool,
    },
    /// Adds the IDE to the desktop's launcher (Linux), the `ide` command to PATH (macOS).
    InstallLauncher,
}

#[derive(Subcommand, Debug)]
enum Server {
    /// Serves the IDE to browser tabs, printing their sign-in URL.
    Run {
        /// The address to listen on: 0.0.0.0 for other machines (reach it over SSH port forwarding).
        #[arg(long, default_value_t = IpAddr::V4(Ipv4Addr::LOCALHOST))]
        listen: IpAddr,
        /// The port, 47310 by default; another free one if that's taken.
        #[arg(long)]
        port: Option<u16>,
        /// Where the server keeps its files, in place of the app's data folder.
        #[arg(long)]
        data: Option<PathBuf>,
    },
    #[command(hide = true)]
    Mcp,
    #[command(hide = true)]
    AgyHook,
}

#[derive(Subcommand, Debug)]
enum Itself {
    /// Updates the IDE from its lane, asking first.
    Update(UpdateOptions),
    /// Prints the IDE's version.
    Version,
    /// Removes the IDE (the Linux install; Windows and macOS uninstall their own way).
    Uninstall,
    /// The Windows installer's: puts this command's folder on the user's PATH.
    #[cfg(windows)]
    #[command(hide = true)]
    AddToPath,
    /// The Windows uninstaller's: takes this command's folder off the user's PATH.
    #[cfg(windows)]
    #[command(hide = true)]
    RemoveFromPath,
}

#[derive(Subcommand, Debug)]
enum Config {
    /// Prints a setting's value.
    Get { key: String },
    /// Sets a setting.
    Set { key: String, value: String },
    /// Prints every setting.
    List,
}

impl Cli {
    /// `run_desktop`: the desktop app's launch, in its own process or (the `ide` command) by starting it with this
    /// launch's arguments and those given.
    pub fn run(self, run_desktop: impl FnOnce(&[&str])) {
        match self.command {
            None | Some(Command::Desktop(Desktop::Run | Desktop::OpenProject { .. })) => run_desktop(&[]),
            Some(Command::Desktop(Desktop::OpenFile { path, wait: false })) => {
                exit_on_error("desktop open-file", check_is_file(split_place(&path).0));
                run_desktop(&[])
            }
            Some(Command::Server(Server::Run { listen, port, data })) => {
                exit_on_error("server run", webapp_server::run(listen, port, data))
            }
            Some(Command::Server(Server::Mcp)) => exit_on_error("server mcp", mcp_stdio::run()),
            Some(Command::Server(Server::AgyHook)) => exit_on_error("server agy-hook", agy::run_hook()),
            Some(Command::Itself(Itself::Version)) => println!("ide {}", crate::VERSION),
            #[cfg(target_os = "linux")]
            Some(Command::Desktop(Desktop::InstallLauncher)) => {
                exit_on_error("desktop install-launcher", crate::linux_install::install_launcher())
            }
            #[cfg(target_os = "linux")]
            Some(Command::Itself(Itself::Uninstall)) => {
                exit_on_error("self uninstall", crate::linux_install::uninstall())
            }
            Some(Command::Itself(Itself::Update(options))) => {
                exit_on_error("self update", self_update::update(&options, run_desktop))
            }
            #[cfg(windows)]
            Some(Command::Itself(Itself::AddToPath)) => {
                exit_on_error("self add-to-path", crate::windows_path::add_command_folder())
            }
            #[cfg(windows)]
            Some(Command::Itself(Itself::RemoveFromPath)) => {
                exit_on_error("self remove-from-path", crate::windows_path::remove_command_folder())
            }
            Some(_) => not_implemented_yet(),
        }
    }

    /// The project a desktop launch opens: `ide <path>`, `ide desktop open-project <path>`.
    pub fn project(&self) -> Option<&Path> {
        match &self.command {
            Some(Command::Desktop(Desktop::OpenProject { path })) => Some(path),
            _ => self.path.as_deref(),
        }
    }

    pub fn file(&self) -> Option<(&str, Option<Place>)> {
        match &self.command {
            Some(Command::Desktop(Desktop::OpenFile { path, .. })) => Some(split_place(path)),
            _ => None,
        }
    }

    pub fn is_self_update(&self) -> bool {
        matches!(self.command, Some(Command::Itself(Itself::Update(_))))
    }

    pub fn update_lane(&self) -> Option<Lane> {
        match &self.command {
            Some(Command::Itself(Itself::Update(options))) => options.lane,
            _ => None,
        }
    }
}

fn check_is_file(path: &str) -> Result<(), String> {
    match Path::new(path).is_file() {
        true => Ok(()),
        false => Err(format!("{path}: no such file")),
    }
}

fn exit_on_error<E: std::fmt::Display>(command: &str, result: Result<(), E>) {
    if let Err(e) = result {
        eprintln!("ide {command}: {e}");
        std::process::exit(1)
    }
}

/// Exits 2, naming the command: the first two words of the arguments (a bare `ide <path>`'s path too).
pub fn not_implemented_yet() -> ! {
    let command: Vec<_> = std::env::args()
        .skip(1)
        .filter(|argument| !argument.starts_with('-'))
        .take(2)
        .collect();
    eprintln!("ide {}: not implemented yet", command.join(" "));
    std::process::exit(2)
}

#[cfg(test)]
#[path = "cli_tests.rs"]
mod tests;
