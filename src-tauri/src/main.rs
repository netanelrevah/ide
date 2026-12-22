// Hide the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod dialog;
mod files;
mod git;
mod git_config;
mod herdr;
mod ipc;
mod language_servers;
mod mcp_server;
mod notes;
mod project;
mod runner;
mod search;
mod shell_integration;
mod terminals;
mod tray;
mod updater;
mod watcher;
mod webapp_server;

use std::sync::Arc;
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

/// On quit, and before the updater's installer, whose `process::exit` skips `RunEvent::Exit`.
pub fn stop_children(app: &AppHandle) {
    app.state::<runner::Runs>().kill_all();
    app.state::<language_servers::LanguageServers>().kill_all();
}

/// A closed window or tab. Its shells live on in herdr-core until its projects open again.
pub fn forget_window(app: &AppHandle, label: &str) {
    app.state::<tray::Windows>().edit(app, |windows| windows.remove(label));
    app.state::<Arc<terminals::Terminals>>().detach(label, None);
    app.state::<language_servers::LanguageServers>().stop_window(label);
}

fn main() {
    #[cfg(target_os = "macos")]
    {
        if std::env::args().nth(1).as_deref() == Some(runner::DUMP_ENVIRONMENT) {
            return runner::dump_environment();
        }
        runner::adopt_login_environment();
    }
    // Browser tabs, no windows: a process of its own, beside the app if it runs.
    let headless = std::env::args().any(|arg| arg == "--headless");
    let commands = Arc::new(ipc::commands());
    let dispatching = commands.clone();
    let mut context = tauri::generate_context!();
    let builder = if headless {
        context.config_mut().app.windows.clear();
        tauri::Builder::default()
    } else {
        // Registered first so a second launch exits before building anything.
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            tray::on_launch(app, &args, cwd.as_ref())
        }))
    };
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            app.manage(tray::Placements::load(app.handle()));
            let token = mcp_server::Token::load(&app.path().app_data_dir()?.join("mcp-token"))?;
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
                app.path().app_data_dir()?.join("projects"),
                move |project, list| {
                    let changed = serde_json::json!({"project": project, "list": list});
                    let _ = webapp_server::notify(&emitting, None, "notes-changed", changed);
                },
            ));
            let server = Arc::new(mcp_server::Server {
                token: serving,
                relay: relay.clone(),
                notes: notes.clone(),
            });
            app.manage(token);
            app.manage(relay);
            app.manage(notes);
            app.manage(shell_integration::ShellIntegration::install(
                app.path().app_data_dir()?.join("shell-integration"),
            )?);
            if headless {
                // ponytail: no MCP server, its port is the app's; the agents' tools in a tab's shells wait for its own.
                app.manage(webapp_server::Sockets::default());
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = webapp_server::serve(handle, commands).await {
                        eprintln!("webapp server: {e}");
                    }
                });
                return Ok(());
            }
            tauri::async_runtime::spawn(async move {
                match tokio::net::TcpListener::bind(("127.0.0.1", mcp_server::PORT)).await {
                    Ok(listener) => mcp_server::serve(listener, server).await,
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
        .invoke_handler(move |invoke| dispatching.dispatch(invoke).is_none())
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
