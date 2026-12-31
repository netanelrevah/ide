// Tray app: the tray icon owns the process. The panel ("main") hides instead of
// closing, so closing every project window keeps the app alive.
use crate::updater;
use ide_core::app::{App, BoxError, Pages};
use ide_core::claude_code::LockFile;
use ide_core::ipc::{Body, CHANNEL_PREFIX, Channel, ChannelId, open_url};
use ide_core::windows::ProjectsByWindow;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::ipc::{InvokeResponseBody, JavaScriptChannelId};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

/// The desktop app's pages: its windows, the panel and the project windows.
pub struct NativeWindows(pub AppHandle);

impl Pages for NativeWindows {
    fn notify(&self, target: Option<&str>, event: &str, payload: Value) {
        let _ = match target {
            Some(label) => self.0.emit_to(label, event, payload),
            None => self.0.emit(event, payload),
        };
    }

    /// Through Tauri's IPC.
    fn channel(&self, label: &str, id: ChannelId) -> Option<Channel> {
        let window = self.0.get_webview_window(label)?;
        let id = JavaScriptChannelId::from_str(&format!("{CHANNEL_PREFIX}{}", id.0)).expect("a channel id");
        let channel = id.channel_on::<_, InvokeResponseBody>(window.as_ref().clone());
        Some(Channel::new(move |body| {
            let _ = channel.send(match body {
                Body::Json(json) => InvokeResponseBody::Json(json),
                Body::Raw(bytes) => InvokeResponseBody::Raw(bytes),
            });
        }))
    }

    fn open(&self, _: &str, projects: Vec<&str>) -> Result<(), BoxError> {
        self.0.state::<Arc<App>>().open_projects(&projects, None)
    }

    fn open_window(&self, path: &str) -> Result<String, BoxError> {
        let window = build_window(&self.0, path)?;
        show(&window)?;
        Ok(window.label().to_owned())
    }

    fn open_file_window(&self, label: &str, title: &str) -> Result<(), BoxError> {
        let window = window_builder(&self.0, label, title).inner_size(900.0, 700.0).build()?;
        #[cfg(windows)]
        keep_lone_alt_out_of_system_menu(&window)?;
        Ok(show(&window)?)
    }

    fn show(&self, label: &str) -> Result<(), BoxError> {
        if let Some(window) = self.0.get_webview_window(label) {
            show(&window)?
        }
        Ok(())
    }

    /// The placements and Claude Code's lock file learn the windows' projects.
    fn windows_changed(&self, windows: &ProjectsByWindow) {
        write_lock_file(&self.0, windows);
        if let Some(placements) = self.0.try_state::<Mutex<Placements>>() {
            let mut placements = placements.lock().expect("placements lock");
            placements.projects_changed(windows);
            placements.save(&self.0);
        }
        // A Mac's Dock and ⌘Tab show the app while a project window is open; else it's the tray's alone.
        #[cfg(target_os = "macos")]
        let _ = self.0.set_activation_policy(if windows.is_empty() {
            tauri::ActivationPolicy::Accessory
        } else {
            tauri::ActivationPolicy::Regular
        });
    }

    fn quit(&self, _: &App) {
        quit(&self.0)
    }
}

/// Nothing until the MCP server listens: another IDE may hold its port, and the file.
pub fn write_lock_file(app: &AppHandle, windows: &ProjectsByWindow) {
    if let Some(lock_file) = app.try_state::<LockFile>()
        && let Err(e) = lock_file.write(windows)
    {
        eprintln!("Claude Code's lock file: {e}");
    }
}

const TRAY_ICON: &str = "tray";

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    TrayIconBuilder::with_id(TRAY_ICON)
        .icon(app.default_window_icon().expect("bundle icon").clone())
        .tooltip("IDE")
        .menu(&Menu::with_items(app, &[&quit_item])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| {
            if e.id().as_ref() == "quit" {
                quit(app)
            }
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = e
            {
                let panel = tray.app_handle().get_webview_window("main").expect("panel window");
                // This click already hid an open panel through its focus loss; showing it again would undo that.
                let hidden_by_this_click = PANEL_HIDDEN_ON_BLUR_AT
                    .lock()
                    .expect("blur lock")
                    .is_some_and(|at| at.elapsed() < Duration::from_millis(300));
                let _ = if panel.is_visible().unwrap_or(false) {
                    panel.hide()
                } else if hidden_by_this_click {
                    Ok(())
                } else {
                    show_panel(&panel, Some(rect))
                };
            }
        })
        .build(app)?;
    Ok(())
}

pub fn quit(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        close_project_windows(&app).await;
        app.exit(0)
    });
}

/// A page that hangs, or a save that does, holds a quit no longer than this.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);

/// Closes the project windows as the user would, so each page saves its editors first, and waits until they're gone.
/// The saved session still lists them, for an update's relaunch.
pub async fn close_project_windows(app: &AppHandle) {
    app.state::<Mutex<Placements>>()
        .lock()
        .expect("placements lock")
        .save_last(app);
    let open = || app.webview_windows().into_iter().filter(|(label, _)| label != "main");
    for (label, window) in open() {
        if let Err(e) = window.close() {
            eprintln!("close {label}: {e}")
        }
    }
    let started = Instant::now();
    while open().next().is_some() && started.elapsed() < CLOSE_TIMEOUT {
        tokio::time::sleep(Duration::from_millis(50)).await
    }
}

/// An update that failed to install after `close_project_windows`: the windows come back.
pub fn reopen_project_windows(app: &AppHandle) -> tauri::Result<()> {
    app.state::<Mutex<Placements>>()
        .lock()
        .expect("placements lock")
        .saved_last = false;
    restore_session(app)
}

/// A downloaded update: a dot on the tray icon and its version in the tooltip; None: the plain icon.
pub fn show_update_ready(app: &AppHandle, version: Option<&str>) -> tauri::Result<()> {
    let tray = app.tray_by_id(TRAY_ICON).expect("tray icon");
    let icon = app.default_window_icon().expect("bundle icon");
    tray.set_icon(Some(version.map_or_else(|| icon.clone(), |_| with_dot(icon))))?;
    tray.set_tooltip(Some(
        version.map_or("IDE".into(), |version| format!("IDE: restart to update to {version}")),
    ))
}

/// A filled circle in the top-right quarter, the badge spot.
fn with_dot(icon: &Image) -> Image<'static> {
    let (width, radius) = (icon.width(), icon.width() / 4);
    let center = (width - radius, radius);
    let mut rgba = icon.rgba().to_vec();
    for (index, pixel) in rgba.chunks_exact_mut(4).enumerate() {
        let (x, y) = (index as u32 % width, index as u32 / width);
        if x.abs_diff(center.0).pow(2) + y.abs_diff(center.1).pow(2) <= radius.pow(2) {
            pixel.copy_from_slice(&UPDATE_DOT_RGBA)
        }
    }
    Image::new_owned(rgba, width, icon.height())
}

const UPDATE_DOT_RGBA: [u8; 4] = [0x3b, 0x82, 0xf6, 0xff];

static PANEL_HIDDEN_ON_BLUR_AT: Mutex<Option<Instant>> = Mutex::new(None);

/// Like Toolbox, the panel hides when focus goes elsewhere; not while its folder dialog is open.
pub fn hide_panel_on_blur(panel: &tauri::Window) {
    if crate::dialog::is_open() {
        return;
    }
    *PANEL_HIDDEN_ON_BLUR_AT.lock().expect("blur lock") = Some(Instant::now());
    let _ = panel.hide();
}

/// `ide <path>` (`ide desktop open-project <path>`) opens a project window; bare `ide` (`ide desktop run`) shows the
/// panel. Runs for this process and, via single-instance, for every later launch, which parsed its `args` already.
/// `--restore-session`, an update's relaunch, brings back the windows open before.
pub fn on_launch(app: &AppHandle, args: &[String], cwd: &Path) {
    let launch = match <ide_core::cli::Cli as clap::Parser>::try_parse_from(args) {
        Ok(launch) => launch,
        Err(e) => return eprintln!("launch {args:?}: {e}"),
    };
    if launch.is_self_update() {
        let app = app.clone();
        let program = cwd.join(&args[0]);
        tauri::async_runtime::spawn(async move {
            let updated = if cfg!(target_os = "linux") {
                updater::restart_updated(&app, &program).await
            } else {
                updater::update_now(&app, launch.update_lane()).await
            };
            if let Err(e) = updated {
                eprintln!("self update: {e}");
                let _ = open_panel(&app);
            }
        });
        return;
    }
    let state = app.state::<Arc<App>>();
    let result: Result<(), BoxError> = match (launch.project(), launch.file()) {
        _ if launch.restore_session => restore_session(app).map_err(Into::into),
        (Some(path), _) => state.open(&cwd.join(path), None).map(drop),
        (None, Some((path, place))) => state.open_file(&cwd.join(path), place),
        (None, None) => open_panel(app).map_err(Into::into),
    };
    if let Err(e) = result {
        eprintln!("launch {args:?}: {e}")
    }
}

pub fn open_panel(app: &AppHandle) -> tauri::Result<()> {
    show_panel(&app.get_webview_window("main").expect("panel window"), None)
}

/// A window's place: outer position and inner size, physical pixels; the size it had before it was maximized.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Placement {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

/// Where project windows were, so a project's new window opens where its last one was. Kept in the app data dir,
/// written once moves and resizes go quiet and on exit, with the open windows (`OpenWindows`) beside it.
#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct Placements {
    by_project: HashMap<String, Placement>,
    /// Counts the moves and resizes: a delayed save runs only if no later one came.
    #[serde(skip)]
    moves_counted: u64,
    /// Open windows by label, from their moves and resizes.
    #[serde(skip)]
    by_window: HashMap<String, Placement>,
    /// A copy of `Windows`: a window's move handler runs on the main thread, so it can't wait on that lock, which
    /// `open` holds while building a window there.
    #[serde(skip)]
    window_projects: HashMap<String, Vec<String>>,
    /// Open windows' labels, front first: a new window and one gaining focus go to the front.
    #[serde(skip)]
    labels_front_first: Vec<String>,
    #[serde(skip)]
    minimized_labels: HashSet<String>,
    /// A project window holds focus (the panel's doesn't count).
    #[serde(skip)]
    project_window_focused: bool,
    /// The IDE is closing its windows: what was saved before stays.
    #[serde(skip)]
    saved_last: bool,
}

/// The open project windows for `--restore-session`, saved as they change: an installer kills the IDE, no shutdown
/// runs. Each window's current tab comes back on its own (the page's `shown-at`).
#[derive(Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct OpenWindows {
    focused: bool,
    front_first: Vec<OpenWindow>,
}

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct OpenWindow {
    projects: Vec<String>,
    minimized: bool,
}

impl Placements {
    pub fn load(app: &AppHandle) -> Mutex<Self> {
        let text = std::fs::read_to_string(app_data_file(app, PLACEMENTS_FILE)).unwrap_or_default();
        Mutex::new(toml::from_str(&text).unwrap_or_default())
    }

    fn save_last(&mut self, app: &AppHandle) {
        self.save(app);
        self.saved_last = true;
    }

    fn save(&self, app: &AppHandle) {
        if self.saved_last {
            return;
        }
        let write = |name: &str, text: Result<String, toml::ser::Error>| -> tauri::Result<()> {
            let file = app_data_file(app, name);
            std::fs::create_dir_all(file.parent().expect("file in app data dir"))?;
            Ok(std::fs::write(file, text.map_err(|e| tauri::Error::Anyhow(e.into()))?)?)
        };
        let saved = write(PLACEMENTS_FILE, toml::to_string(self))
            .and_then(|()| write(OPEN_WINDOWS_FILE, toml::to_string(&self.open_windows())));
        if let Err(e) = saved {
            eprintln!("remember window placements: {e}")
        }
    }

    fn open_windows(&self) -> OpenWindows {
        let front_first = self.labels_front_first.iter().filter_map(|label| {
            let projects = self
                .window_projects
                .get(label)
                .filter(|projects| !projects.is_empty())?;
            Some(OpenWindow {
                projects: projects.clone(),
                minimized: self.minimized_labels.contains(label),
            })
        });
        OpenWindows {
            focused: self.project_window_focused,
            front_first: front_first.collect(),
        }
    }

    fn count_move(&mut self) -> u64 {
        self.moves_counted += 1;
        self.moves_counted
    }

    fn is_last_move(&self, count: u64) -> bool {
        self.moves_counted == count
    }

    fn focus_changed(&mut self, label: &str, focused: bool) {
        self.project_window_focused = focused;
        if focused {
            self.bring_to_front(label)
        }
    }

    fn bring_to_front(&mut self, label: &str) {
        self.labels_front_first.retain(|other| other != label);
        self.labels_front_first.insert(0, label.to_owned());
    }

    /// Maximized, the window keeps the size it had before.
    fn record(&mut self, label: &str, placement: Placement) {
        let previous = self.by_window.get(label).filter(|_| placement.maximized);
        self.by_window.insert(
            label.to_owned(),
            previous.map_or(placement, |p| Placement { maximized: true, ..*p }),
        );
        self.pass_to_projects(label);
    }

    /// A closed window's place stays with its projects.
    fn projects_changed(&mut self, windows: &ProjectsByWindow) {
        self.window_projects = windows.0.clone();
        self.by_window.retain(|label, _| windows.contains_key(label));
        self.labels_front_first.retain(|label| windows.contains_key(label));
        self.minimized_labels.retain(|label| windows.contains_key(label));
        for label in windows.keys() {
            if !self.labels_front_first.contains(label) {
                self.bring_to_front(label)
            }
            self.pass_to_projects(label)
        }
    }

    fn pass_to_projects(&mut self, label: &str) {
        let Some(&placement) = self.by_window.get(label) else {
            return;
        };
        for path in self.window_projects.get(label).into_iter().flatten() {
            self.by_project.insert(path.clone(), placement);
        }
    }
}

/// A project window moved, resized or got (un)minimized. Minimized, it keeps its place. The window is read before the
/// lock is taken: no lock is held across a call into the window, which may wait on the main thread.
pub fn remember_place(window: &tauri::Window) {
    let Ok(minimized) = window.is_minimized() else {
        return;
    };
    let placement = match (
        minimized,
        window.is_maximized(),
        window.outer_position(),
        window.inner_size(),
    ) {
        (true, ..) => None,
        (false, Ok(maximized), Ok(position), Ok(size)) => Some(Placement {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized,
        }),
        _ => return,
    };
    let placements = window.state::<Mutex<Placements>>();
    let mut placements = placements.lock().expect("placements lock");
    let label = window.label();
    if minimized {
        placements.minimized_labels.insert(label.to_owned());
    } else {
        placements.minimized_labels.remove(label);
    }
    if let Some(placement) = placement {
        placements.record(label, placement)
    }
    let count = placements.count_move();
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SAVE_QUIET_TIME).await;
        save_if_latest(&app, count)
    });
}

const SAVE_QUIET_TIME: Duration = Duration::from_millis(500);

fn save_if_latest(app: &AppHandle, count: u64) {
    let placements = app.state::<Mutex<Placements>>();
    let placements = placements.lock().expect("placements lock");
    if placements.is_last_move(count) {
        placements.save(app)
    }
}

/// Writes what the delayed saves haven't yet.
pub fn save_placements(app: &AppHandle) {
    if let Some(placements) = app.try_state::<Mutex<Placements>>() {
        placements.lock().expect("placements lock").save(app)
    }
}

/// A project window gained or lost focus: the open windows' order and focus follow.
pub fn remember_focus(window: &tauri::Window, focused: bool) {
    let placements = window.state::<Mutex<Placements>>();
    let mut placements = placements.lock().expect("placements lock");
    placements.focus_changed(window.label(), focused);
    placements.save(window.app_handle());
    if focused {
        // The webview refreshes on focus; a watcher's dropped overflow may have left the Files lists stale.
        window.state::<Arc<App>>().file_lists.forget_all();
    }
}

impl Placement {
    /// Puts a new window here, unless no monitor shows this place any more.
    fn apply(self, window: &WebviewWindow) -> tauri::Result<()> {
        let Placement {
            x,
            y,
            width,
            height,
            maximized,
        } = self;
        if window
            .monitor_from_point(
                f64::from(x) + f64::from(width) / 2.0,
                f64::from(y) + f64::from(height) / 2.0,
            )?
            .is_none()
        {
            return Ok(());
        }
        window.set_position(PhysicalPosition::new(x, y))?;
        window.set_size(PhysicalSize::new(width, height))?;
        if maximized {
            window.maximize()?
        }
        Ok(())
    }
}

const PLACEMENTS_FILE: &str = "window-placements.toml";
const OPEN_WINDOWS_FILE: &str = "open-windows.toml";

pub fn app_data_file(app: &AppHandle, name: &str) -> PathBuf {
    app.state::<Arc<App>>().data_file(name)
}

/// Keeps the window on the app's own page: a link elsewhere (a language server's hover, say) opens in the browser.
fn stay_on_page(app: &AppHandle) -> impl Fn(&tauri::Url) -> bool + Send + 'static {
    let dev = app.config().build.dev_url.clone().filter(|_| tauri::is_dev());
    move |url| {
        let own = match &dev {
            Some(dev) => url.origin() == dev.origin(),
            None => url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"),
        };
        if !own {
            let _ = open_url(url.to_string());
        }
        own
    }
}

/// What a project window and a file window share.
fn window_builder<'a>(app: &'a AppHandle, label: &str, title: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title(title)
        .visible(false) // shown once placed
        .accept_first_mouse(true) // macOS: else the click that focuses the window is dropped, not sent to the page
        .focused(false) // WebView2 would take focus on creation, over what the user works in on a session restore
        .enable_clipboard_access() // the right-click menus' Paste reads it: WebView2 would ask each time
        .on_navigation(stay_on_page(app))
        .on_new_window(|url, _| {
            let _ = open_url(url.to_string());
            tauri::webview::NewWindowResponse::Deny
        })
}

/// A new project window titled `path`, built hidden at the project's last place, for the caller to show.
fn build_window(app: &AppHandle, path: &str) -> tauri::Result<WebviewWindow> {
    static NEXT_WINDOW: AtomicUsize = AtomicUsize::new(0);
    let label = format!("project-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
    let builder = window_builder(app, &label, path).inner_size(1200.0, 800.0);
    // The top bar draws the window's buttons; a Mac's traffic lights stay, over it.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    let window = builder.build()?;
    #[cfg(windows)]
    keep_lone_alt_out_of_system_menu(&window)?;
    let placement = app
        .state::<Mutex<Placements>>()
        .lock()
        .expect("placements lock")
        .by_project
        .get(path)
        .copied();
    if let Some(placement) = placement {
        placement.apply(&window)?
    }
    Ok(window)
}

/// Alt pressed and released alone sends the window into the system menu's keyboard mode (a `+` cursor, no menu to
/// show), which swallows the next key: the editor's double Alt never saw its second press. Alt+Space, the window
/// menu, still opens: its command carries the space.
#[cfg(windows)]
fn keep_lone_alt_out_of_system_menu(window: &WebviewWindow) -> tauri::Result<()> {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{SC_KEYMENU, WM_SYSCOMMAND};
    unsafe extern "system" fn procedure(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _: usize,
        _: usize,
    ) -> LRESULT {
        // The low four bits of a WM_SYSCOMMAND's wparam are the system's own.
        if message == WM_SYSCOMMAND && wparam & 0xFFF0 == SC_KEYMENU as usize && lparam == 0 {
            return 0;
        }
        unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
    }
    unsafe { SetWindowSubclass(window.hwnd()?.0, Some(procedure), 1, 0) };
    Ok(())
}

/// The saved open windows, Chrome-like: rebuilt back to front, each shown without focus just below the foreground
/// window, so the stack comes back where it was without jumping over what the user works in. Focus comes back only
/// if a project window held it. Only into an IDE with no project window open: a second run would duplicate them.
fn restore_session(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<Arc<App>>();
    if !state.windows.0.lock().expect("windows lock").is_empty() {
        return Ok(());
    }
    let saved: OpenWindows =
        toml::from_str(&std::fs::read_to_string(app_data_file(app, OPEN_WINDOWS_FILE)).unwrap_or_default())
            .unwrap_or_default();
    let mut front = None;
    for OpenWindow { projects, minimized } in saved.front_first.into_iter().rev() {
        let Some(first) = projects.first() else {
            continue;
        };
        let window = state.edit_windows(|windows| -> tauri::Result<WebviewWindow> {
            let window = build_window(app, first)?;
            windows.insert(window.label().to_owned(), projects.clone());
            Ok(window)
        })?;
        show_without_focus(&window, minimized)?;
        front = Some(window);
    }
    match front.filter(|_| saved.focused) {
        Some(window) => window.set_focus(),
        None => Ok(()),
    }
}

/// Chromium's inactive show (`HWNDMessageHandler::Show`), done before tao's: tao shows a hidden window with
/// `SW_SHOW`, and a maximized one with `SW_MAXIMIZE` first, both activating. Made visible here first, unactivated,
/// tao's show only marks it visible: on a visible window its calls don't activate (probed). A maximized window
/// (tao's `maximize()` while hidden sets `WS_MAXIMIZE`) is given the work area, which tao fits its client into.
fn show_without_focus(window: &WebviewWindow, minimized: bool) -> tauri::Result<()> {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        #[link(name = "user32")]
        unsafe extern "system" {
            fn GetForegroundWindow() -> *mut c_void;
            fn SetWindowPos(
                window: *mut c_void,
                after: *mut c_void,
                x: i32,
                y: i32,
                width: i32,
                height: i32,
                flags: u32,
            ) -> i32;
            fn ShowWindow(window: *mut c_void, command: i32) -> i32;
        }
        const SWP_NOSIZE: u32 = 0x1;
        const SWP_NOMOVE: u32 = 0x2;
        const SWP_NOACTIVATE: u32 = 0x10;
        const SWP_SHOWWINDOW: u32 = 0x40;
        const SW_SHOWMINNOACTIVE: i32 = 7;
        const HWND_NOTOPMOST: *mut c_void = -2isize as *mut c_void;
        let handle = window.hwnd()?.0;
        let monitor = if window.is_maximized()? {
            window.current_monitor()?
        } else {
            None
        };
        unsafe {
            if minimized {
                ShowWindow(handle, SW_SHOWMINNOACTIVE);
            } else if let Some(area) = monitor.as_ref().map(tauri::Monitor::work_area) {
                let (width, height) = (area.size.width as i32, area.size.height as i32);
                SetWindowPos(
                    handle,
                    GetForegroundWindow(),
                    area.position.x,
                    area.position.y,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            } else {
                SetWindowPos(
                    handle,
                    GetForegroundWindow(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
            // Placed under a topmost foreground window (the taskbar, the updater), Windows makes it topmost too.
            SetWindowPos(
                handle,
                HWND_NOTOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
    // tao's minimized flag follows `IsIconic` here; without it tao's show would strip `WS_MINIMIZE`.
    if minimized {
        window.minimize()?
    }
    window.show()
}

/// Shows the panel by the tray icon, Toolbox-like: centred on it, just off the taskbar, inside the work area (so a
/// taskbar on any edge works). Without the icon (`ide` from a shell): the bottom-right corner of the primary monitor.
fn show_panel(panel: &WebviewWindow, icon: Option<Rect>) -> tauri::Result<()> {
    let scale = panel.scale_factor()?;
    let icon = icon.map(|r| (r.position.to_physical::<i32>(scale), r.size.to_physical::<i32>(scale)));
    let monitor = match icon {
        Some((at, _)) => panel.monitor_from_point(at.x.into(), at.y.into())?,
        None => panel.primary_monitor()?,
    };
    if let Some(monitor) = monitor {
        let (area, size, gap) = (monitor.work_area(), panel.outer_size()?, (8.0 * scale) as i32);
        let (width, height) = (size.width as i32, size.height as i32);
        let (left, top) = (area.position.x + gap, area.position.y + gap);
        let (right, bottom) = (
            area.position.x + area.size.width as i32 - width - gap,
            area.position.y + area.size.height as i32 - height - gap,
        );
        let (x, y) = icon.map_or((right, bottom), |(at, icon_size)| {
            (at.x + icon_size.width / 2 - width / 2, at.y - height - gap)
        });
        panel.set_position(PhysicalPosition::new(x.clamp(left, right), y.clamp(top, bottom)))?;
    }
    show(panel)
}

fn show(window: &WebviewWindow) -> tauri::Result<()> {
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

#[cfg(test)]
#[path = "tray_tests.rs"]
mod tests;
