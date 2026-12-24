// What a launch runs (cli.rs): the desktop app (tray, windows) or `ide server run`, the webapp's server for browser
// tabs. Both build the same Tauri app, with its states, commands and window events; each adds its own plugins and setup.
use crate::app::{App, Pages};
use crate::ipc::{self, Commands};
use crate::{mcp_server, tray, updater, webapp_server};
use std::error::Error;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Builder, Context, Manager, RunEvent, WindowEvent, Wry};

/// The app's config and assets, built in once; its version is package.json's.
pub fn context() -> Context<Wry> {
    tauri::generate_context!()
}

pub fn run_desktop() {
    DesktopApplication.run(Arc::new(ipc::commands()))
}

/// `listen` 127.0.0.1 unless reached from elsewhere; `port` and `data` for a test's server, off the user's.
pub fn run_server(listen: IpAddr, port: Option<u16>, data: Option<PathBuf>) {
    let commands = Arc::new(ipc::commands());
    WebApplication {
        sockets: Arc::default(),
        commands: commands.clone(),
        listen,
        port,
        data,
    }
    .run(commands)
}

trait Application: Sized + Send + 'static {
    /// Tauri's builder with what this application registers first; it may change the app's `context`.
    fn builder(&self, context: &mut Context<Wry>) -> Builder<Wry>;

    /// Where its pages show.
    fn pages(&self, app: &AppHandle) -> Arc<dyn Pages>;

    /// Where it keeps its files.
    fn data_folder(&self) -> Option<PathBuf> {
        crate::app::data_folder()
    }

    /// Its own setup, after the states both share; `mcp` serves the agents' tools.
    fn set_up(self, app: &mut tauri::App, mcp: Arc<mcp_server::Server>) -> Result<(), Box<dyn Error>>;

    fn run(self, commands: Arc<Commands>) {
        let mut context = context();
        self.builder(&mut context)
            .plugin(tauri_plugin_updater::Builder::new().build())
            .setup(move |app| {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                let data_folder = self.data_folder().ok_or("no home folder to keep the app's files in")?;
                let state = Arc::new(App::new(app.handle(), self.pages(app.handle()), data_folder)?);
                let mcp = Arc::new(mcp_server::Server {
                    token: state.token.0.clone(),
                    relay: state.relay.clone(),
                    notes: state.notes.clone(),
                });
                app.manage(state);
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
                WindowEvent::Destroyed => window.state::<Arc<App>>().forget_window(window.label()),
                _ => {}
            })
            .manage(updater::PendingUpdate::default())
            .invoke_handler(move |invoke| commands.dispatch(invoke).is_none())
            .build(context)
            .expect("error while building tauri application")
            // A quit drops herdr-core's connection, which detaches the shells.
            .run(|app, event| {
                if let RunEvent::Exit = event {
                    tray::save_placements(app);
                    if let Some(state) = app.try_state::<Arc<App>>() {
                        state.stop_children()
                    }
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

    fn pages(&self, app: &AppHandle) -> Arc<dyn Pages> {
        Arc::new(tray::NativeWindows(app.clone()))
    }

    fn set_up(self, app: &mut tauri::App, mcp: Arc<mcp_server::Server>) -> Result<(), Box<dyn Error>> {
        app.manage(tray::Placements::load(app.handle()));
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

/// `ide server run`: browser tabs, no windows. A process of its own, beside the desktop app if it runs.
struct WebApplication {
    sockets: Arc<webapp_server::Sockets>,
    commands: Arc<Commands>,
    listen: IpAddr,
    port: Option<u16>,
    data: Option<PathBuf>,
}

impl Application for WebApplication {
    fn builder(&self, context: &mut Context<Wry>) -> Builder<Wry> {
        context.config_mut().app.windows.clear();
        Builder::default()
    }

    fn pages(&self, _: &AppHandle) -> Arc<dyn Pages> {
        self.sockets.clone()
    }

    fn data_folder(&self) -> Option<PathBuf> {
        self.data.clone().or_else(crate::app::data_folder)
    }

    // ponytail: no MCP server, its port is the desktop app's; the agents' tools in a tab's shells wait for its own.
    fn set_up(self, app: &mut tauri::App, _: Arc<mcp_server::Server>) -> Result<(), Box<dyn Error>> {
        // Kept, like the agents' token, so a restart's tabs are still signed in.
        let token = mcp_server::Token::load(&app.state::<Arc<App>>().data_file("webapp-token"))?;
        let handle = app.handle().clone();
        tauri::async_runtime::spawn(async move {
            let Self {
                sockets,
                commands,
                listen,
                port,
                ..
            } = self;
            if let Err(e) = webapp_server::serve(handle, sockets, commands, &token.0, listen, port).await {
                eprintln!("webapp server: {e}");
            }
        });
        Ok(())
    }
}
