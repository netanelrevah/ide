// The desktop app (`ide`, `ide desktop run`): the tray, its panel and project windows, the agents' MCP server and the
// updater. One process per user. Its pages are Tauri's windows, its commands core's and its own (`commands`).
use crate::{commands, tray, updater};
use clap::Parser;
use ide_core::app::App;
use ide_core::claude_code::LockFile;
use ide_core::mcp_server;
use std::sync::Arc;
use tauri::{Builder, Manager, RunEvent, WindowEvent};

pub fn run_desktop() {
    let commands = commands::add(ide_core::ipc::commands());
    // Registered first so a second launch exits before building anything.
    Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            tray::on_launch(app, &args, cwd.as_ref())
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Linux's `ide self update` restarts a running app; here none runs.
            if cfg!(target_os = "linux") && ide_core::cli::Cli::parse().is_self_update() {
                std::process::exit(0)
            }
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let _ = commands::HANDLE.set(app.handle().clone());
            let data_folder = ide_core::app::data_folder().ok_or("no home folder to keep the app's files in")?;
            let state = Arc::new(App::new(
                Arc::new(tray::NativeWindows(app.handle().clone())),
                data_folder,
            )?);
            let mcp = Arc::new(mcp_server::Server {
                token: state.token.0.clone(),
                relay: state.relay.clone(),
                notes: state.notes.clone(),
                open_files: state.open_files.clone(),
            });
            let windows = state.windows.clone();
            app.manage(state);
            app.manage(tray::Placements::load(app.handle()));
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                match tokio::net::TcpListener::bind(("127.0.0.1", mcp_server::PORT)).await {
                    Ok(listener) => {
                        if let Some(lock_file) = LockFile::find(mcp.token.clone()) {
                            // Managed first: projects opened from here on write it themselves.
                            handle.manage(lock_file);
                            tray::write_lock_file(&handle, &windows.0.lock().expect("windows lock"));
                        }
                        mcp_server::serve(listener, mcp).await
                    }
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
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::Focused(false) if window.label() == "main" => tray::hide_panel_on_blur(window),
            WindowEvent::Focused(focused) if window.label() != "main" => tray::remember_focus(window, *focused),
            WindowEvent::Moved(_) | WindowEvent::Resized(_) if window.label() != "main" => tray::remember_place(window),
            WindowEvent::Destroyed => window.state::<Arc<App>>().forget_window(window.label()),
            _ => {}
        })
        .manage(updater::PendingUpdate::default())
        .invoke_handler(move |invoke| commands::dispatch(&commands, invoke).is_none())
        .build(tauri::generate_context!())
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
