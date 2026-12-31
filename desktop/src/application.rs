// The desktop app (`ide`, `ide desktop run`): the tray, its panel and project windows, the agents' MCP server and the
// updater. One process per user. Its pages are Tauri's windows, its commands core's and its own (`commands`).
use crate::{commands, tray, updater};
use clap::Parser;
use ide_core::app::App;
use ide_core::claude_code::LockFile;
use ide_core::mcp_server;
use std::error::Error;
use std::sync::Arc;
use tauri::{AppHandle, Builder, Manager, RunEvent, Window, WindowEvent};

pub struct Desktop<'a> {
    app: &'a mut tauri::App,
}

impl Desktop<'_> {
    pub fn run() {
        let commands = commands::commands();
        // Registered first so a second launch exits before building anything.
        Builder::default()
            .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
                tray::on_launch(app, &args, cwd.as_ref())
            }))
            .plugin(tauri_plugin_updater::Builder::new().build())
            .setup(|app| Desktop { app }.start())
            .on_window_event(Self::handle_window_event)
            .manage(updater::PendingUpdate::default())
            .invoke_handler(move |invoke| commands::dispatch(&commands, invoke).is_none())
            .build(tauri::generate_context!())
            .expect("error while building tauri application")
            .run(Self::handle_run_event);
    }

    /// Runs once Tauri's event loop is ready. The state comes first: the tray and the windows read it.
    fn start(&mut self) -> Result<(), Box<dyn Error>> {
        self.exit_after_self_update();
        #[cfg(target_os = "macos")]
        self.app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        let _ = commands::HANDLE.set(self.app.handle().clone());
        let state = self.create_state()?;
        self.serve_mcp(&state);
        tray::setup(self.app.handle())?;
        self.open_launched()?;
        self.check_updates();
        Ok(())
    }

    /// Linux's `ide self update` restarts a running app; here none runs.
    fn exit_after_self_update(&self) {
        if cfg!(target_os = "linux") && ide_core::cli::Cli::parse().is_self_update() {
            std::process::exit(0)
        }
    }

    fn create_state(&self) -> Result<Arc<App>, Box<dyn Error>> {
        let data_folder = ide_core::app::data_folder().ok_or("no home folder to keep the app's files in")?;
        let windows = tray::NativeWindows(self.app.handle().clone());
        let state = Arc::new(App::new(Arc::new(windows), data_folder)?);
        self.app.manage(state.clone());
        self.app.manage(tray::Placements::load(self.app.handle()));
        Ok(state)
    }

    fn serve_mcp(&self, state: &App) {
        let server = Arc::new(state.build_mcp_server());
        let windows = state.windows.clone();
        let handle = self.app.handle().clone();
        tauri::async_runtime::spawn(async move {
            match tokio::net::TcpListener::bind(("127.0.0.1", mcp_server::PORT)).await {
                Ok(listener) => {
                    if let Some(lock_file) = LockFile::find(server.token.clone()) {
                        // Managed first: projects opened from here on write it themselves.
                        handle.manage(lock_file);
                        tray::write_lock_file(&handle, &windows.0.lock().expect("windows lock"));
                    }
                    mcp_server::serve(listener, server).await
                }
                Err(e) => eprintln!("MCP server: port {}: {e}", mcp_server::PORT),
            }
        });
    }

    /// What this launch's command line asks for.
    fn open_launched(&self) -> std::io::Result<()> {
        let arguments: Vec<String> = std::env::args().collect();
        tray::on_launch(self.app.handle(), &arguments, &std::env::current_dir()?);
        Ok(())
    }

    /// A dev build isn't the installed IDE, which its update would replace.
    fn check_updates(&self) {
        if !cfg!(debug_assertions) {
            updater::check_periodically(self.app.handle());
        }
    }

    /// The tray's panel, `main`, hides rather than closes; a project window's focus and place are kept.
    fn handle_window_event(window: &Window, event: &WindowEvent) {
        match event {
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::Focused(false) if window.label() == "main" => tray::hide_panel_on_blur(window),
            WindowEvent::Focused(focused) if window.label() != "main" => tray::remember_focus(window, *focused),
            WindowEvent::Moved(_) | WindowEvent::Resized(_) if window.label() != "main" => tray::remember_place(window),
            WindowEvent::Destroyed => window.state::<Arc<App>>().forget_window(window.label()),
            _ => {}
        }
    }

    /// A quit drops herdr-core's connection, which detaches the shells.
    fn handle_run_event(app: &AppHandle, event: RunEvent) {
        if let RunEvent::Exit = event {
            tray::save_placements(app);
            if let Some(state) = app.try_state::<Arc<App>>() {
                state.stop_children()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use ide_core::app::{IDENTIFIER, data_folder};
    use ide_core::webapp_server::CSP;

    fn config() -> serde_json::Value {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    #[test]
    fn the_data_folder_and_identifier_are_tauris() {
        assert_eq!(config()["identifier"], IDENTIFIER);
        assert_eq!(data_folder(), dirs::data_dir().map(|folder| folder.join(IDENTIFIER)));
    }

    #[test]
    fn the_csp_is_tauris() {
        assert_eq!(config()["app"]["security"]["csp"], CSP);
    }
}
