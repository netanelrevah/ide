// What a launch runs: the desktop app (tray, windows) or, with `--server`, the webapp's server for browser tabs. Both
// build the same Tauri app, with its states, commands and window events; each adds its own plugins and setup.
use crate::ipc::{self, Commands};
use crate::{
    forget_window, language_servers, mcp_server, notes, runner, search, shell_integration, stop_children, terminals,
    tray, updater, watcher, webapp_server,
};
use std::error::Error;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{App, Builder, Context, Manager, RunEvent, WindowEvent, Wry};

/// The launch's arguments. `--server` takes `--port <port>` and `--data <directory>` too, for a test's server: off
/// the user's port and app data.
pub struct Launch {
    server: bool,
    port: Option<u16>,
    data: Option<PathBuf>,
}

impl Launch {
    pub fn read() -> Self {
        let arguments: Vec<String> = std::env::args().collect();
        let value_after = |flag: &str| {
            let at = arguments.iter().position(|argument| argument == flag)?;
            arguments.get(at + 1).cloned()
        };
        Self {
            server: arguments.iter().any(|argument| argument == "--server"),
            port: value_after("--port").map(|port| port.parse().expect("--port <number>")),
            data: value_after("--data").map(PathBuf::from),
        }
    }

    pub fn run(self) {
        let commands = Arc::new(ipc::commands());
        if self.server {
            WebApplication {
                commands: commands.clone(),
                port: self.port,
                data: self.data,
            }
            .run(commands)
        } else {
            DesktopApplication.run(commands)
        }
    }
}

trait Application: Sized + Send + 'static {
    /// Tauri's builder with what this application registers first; it may change the app's `context`.
    fn builder(&self, context: &mut Context<Wry>) -> Builder<Wry>;

    /// Its own setup, after the states both share; `mcp` serves the agents' tools.
    fn set_up(self, app: &mut App, mcp: Arc<mcp_server::Server>) -> Result<(), Box<dyn Error>>;

    fn run(self, commands: Arc<Commands>) {
        let mut context = tauri::generate_context!();
        self.builder(&mut context)
            .plugin(tauri_plugin_updater::Builder::new().build())
            .setup(move |app| {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                app.manage(tray::Placements::load(app.handle()));
                let token = mcp_server::Token::load(&tray::app_data_file(app.handle(), "mcp-token")?)?;
                let serving = token.0.clone();
                let handle = app.handle().clone();
                let relay = Arc::new(mcp_server::Relay::new(move |project, request| {
                    let windows = handle.state::<tray::Windows>();
                    let window = windows.0.lock().expect("windows lock").window_holding(project);
                    let window = window.ok_or_else(|| format!("{project} is open in no IDE window"))?;
                    webapp_server::notify(&handle, Some(&window), "mcp-request", request).map_err(|e| e.to_string())
                }));
                let emitting = app.handle().clone();
                let notes = Arc::new(notes::Notes::new(
                    tray::app_data_file(app.handle(), "projects")?,
                    move |project, list| {
                        let changed = serde_json::json!({"project": project, "list": list});
                        let _ = webapp_server::notify(&emitting, None, "notes-changed", changed);
                    },
                ));
                let mcp = Arc::new(mcp_server::Server {
                    token: serving,
                    relay: relay.clone(),
                    notes: notes.clone(),
                });
                app.manage(token);
                app.manage(relay);
                app.manage(notes);
                app.manage(shell_integration::ShellIntegration::install(tray::app_data_file(
                    app.handle(),
                    "shell-integration",
                )?)?);
                self.set_up(app, mcp)
            })
            .on_window_event(|window, event| match event {
                WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                WindowEvent::Focused(false) if window.label() == "main" => tray::hide_panel_on_blur(window),
                WindowEvent::Focused(focused) if window.label() != "main" => tray::remember_focus(window, *focused),
                WindowEvent::Moved(_) | WindowEvent::Resized(_) if window.label() != "main" => {
                    tray::remember_place(window)
                }
                WindowEvent::Destroyed => forget_window(window.app_handle(), window.label()),
                _ => {}
            })
            .manage(tray::Windows::default())
            .manage(runner::Runs::default())
            .manage(search::FileLists::default())
            .manage(language_servers::LanguageServers::default())
            .manage(Arc::new(terminals::Terminals::default()))
            .manage(watcher::Watchers::default())
            .manage(updater::PendingUpdate::default())
            .invoke_handler(move |invoke| commands.dispatch(invoke).is_none())
            .build(context)
            .expect("error while building tauri application")
            // A quit drops herdr-core's connection, which detaches the shells.
            .run(|app, event| {
                if let RunEvent::Exit = event {
                    tray::save_placements(app);
                    stop_children(app)
                }
            });
    }
}

/// The tray app: its panel and project windows, the agents' MCP server and the updater. One process per user.
struct DesktopApplication;

impl Application for DesktopApplication {
    fn builder(&self, _: &mut Context<Wry>) -> Builder<Wry> {
        // Registered first so a second launch exits before building anything.
        Builder::default().plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            tray::on_launch(app, &args, cwd.as_ref())
        }))
    }

    fn set_up(self, app: &mut App, mcp: Arc<mcp_server::Server>) -> Result<(), Box<dyn Error>> {
        tauri::async_runtime::spawn(async move {
            match tokio::net::TcpListener::bind(("127.0.0.1", mcp_server::PORT)).await {
                Ok(listener) => mcp_server::serve(listener, mcp).await,
                Err(e) => eprintln!("MCP server: port {}: {e}", mcp_server::PORT),
            }
        });
        tray::setup(app.handle())?;
        tray::on_launch(
            app.handle(),
            &std::env::args().collect::<Vec<_>>(),
            &std::env::current_dir()?,
        );
        // A dev build isn't the installed IDE, which its update would replace.
        if !cfg!(debug_assertions) {
            updater::check_periodically(app.handle());
        }
        Ok(())
    }
}

/// `ide --server`: browser tabs, no windows. A process of its own, beside the desktop app if it runs.
struct WebApplication {
    commands: Arc<Commands>,
    port: Option<u16>,
    data: Option<PathBuf>,
}

impl Application for WebApplication {
    fn builder(&self, context: &mut Context<Wry>) -> Builder<Wry> {
        context.config_mut().app.windows.clear();
        let builder = Builder::default();
        match &self.data {
            Some(directory) => builder.manage(tray::DataDirectory(directory.clone())),
            None => builder,
        }
    }

    // ponytail: no MCP server, its port is the desktop app's; the agents' tools in a tab's shells wait for its own.
    fn set_up(self, app: &mut App, _: Arc<mcp_server::Server>) -> Result<(), Box<dyn Error>> {
        app.manage(webapp_server::Sockets::default());
        // Kept, like the agents' token, so a restart's tabs are still signed in.
        let token = mcp_server::Token::load(&tray::app_data_file(app.handle(), "webapp-token")?)?;
        let handle = app.handle().clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = webapp_server::serve(handle, self.commands, &token.0, self.port).await {
                eprintln!("webapp server: {e}");
            }
        });
        Ok(())
    }
}
