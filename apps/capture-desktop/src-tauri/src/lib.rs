mod capture;
mod flow;
mod history;
mod save;
mod settings;
mod updates;

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use capture::Capture;
use flow::Flow;
use serde::Serialize;
use settings::{AfterCapture, Settings, SettingsState};
use tauri::http::{header, Response, StatusCode};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Share the immutable pixels with history and workers after their window closes.
#[derive(Default)]
struct Captures(Mutex<HashMap<String, Arc<Capture>>>);

impl Captures {
    fn get(&self, id: &str) -> Result<Arc<Capture>, String> {
        self.0.lock().unwrap().get(id).cloned().ok_or_else(|| "Capture not found".into())
    }
}

/// A pickable window, relative to one overlay, in its CSS pixels.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowTarget {
    id: u32,
    title: String,
    app: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Window targets per overlay (window mode only), front to back.
#[derive(Default)]
struct OverlayTargets(Mutex<HashMap<String, Vec<WindowTarget>>>);

#[derive(Clone, Copy, PartialEq)]
enum OverlayMode {
    Area,
    Window,
}

fn current_settings(app: &AppHandle) -> Settings {
    app.state::<SettingsState>().0.lock().unwrap().clone()
}

/// Problems with the registered shortcuts, by settings key ("fullscreen",
/// "area", "window"), as "invalid:<shortcut>", "duplicate:<shortcut>" or
/// "taken:<shortcut>" (in use by another app). The settings window shows them.
#[derive(Default)]
struct ShortcutErrors(Mutex<BTreeMap<&'static str, String>>);

#[derive(Default)]
struct ShortcutsPaused(AtomicBool);

/// Registers the three capture shortcuts, replacing whatever was registered.
/// Each is tried on its own, so one taken by another app does not stop the others.
fn register_shortcuts(app: &AppHandle, shortcuts: &settings::Shortcuts) -> BTreeMap<&'static str, String> {
    app.state::<ShortcutsPaused>().0.store(false, Ordering::Relaxed);
    let manager = app.global_shortcut();
    let _ = manager.unregister_all();
    let mut registered: Vec<Shortcut> = Vec::new();
    let mut errors = BTreeMap::new();
    for (key, text) in ["fullscreen", "area", "window"].into_iter().zip(shortcuts.all()) {
        let Ok(shortcut) = text.parse::<Shortcut>() else {
            errors.insert(key, format!("invalid:{text}"));
            continue;
        };
        if registered.contains(&shortcut) {
            errors.insert(key, format!("duplicate:{text}"));
        } else if let Err(error) = manager.register(shortcut) {
            eprintln!("Shortcut {text} not registered: {error}");
            errors.insert(key, format!("taken:{text}"));
        } else {
            registered.push(shortcut);
        }
    }
    *app.state::<ShortcutErrors>().0.lock().unwrap() = errors.clone();
    errors
}

fn on_shortcut(app: &AppHandle, pressed: &Shortcut) {
    let shortcuts = current_settings(app).shortcuts;
    let is = |text: &str| text.parse::<Shortcut>().is_ok_and(|s| &s == pressed);
    if is(&shortcuts.fullscreen) {
        capture_fullscreen(app);
    } else if is(&shortcuts.area) {
        start_overlay(app, OverlayMode::Area);
    } else if is(&shortcuts.window) {
        start_overlay(app, OverlayMode::Window);
    }
}

/// Checks the macOS permission; returns false (and explains) when missing.
fn ensure_permission(app: &AppHandle) -> bool {
    if capture::permission::granted() {
        return true;
    }
    // First time: the system prompt. Afterwards: our explanation window.
    if capture::permission::request() {
        return true;
    }
    show_permission_window(app);
    false
}

fn show_permission_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("permission") {
        bring_to_front(&window);
        return;
    }
    let built = WebviewWindowBuilder::new(app, "permission", WebviewUrl::App("index.html".into()))
        .title("Even vastleggen")
        .inner_size(460.0, 260.0)
        .resizable(false)
        .center()
        .focused(true)
        .title_bar_style_overlay()
        .build();
    if let Ok(window) = built {
        bring_to_front(&window);
    }
}

/// Global screen coordinates as the capture backend uses them: logical points
/// on macOS, physical pixels elsewhere. Tauri's own physical coordinates can't
/// be compared across monitors on macOS: the cursor is scaled by the primary
/// monitor's factor, each monitor's frame by its own, so with a Retina laptop
/// next to a regular display the cursor seemed to be on no screen at all.
#[cfg(target_os = "macos")]
fn cursor_point(app: &AppHandle) -> Option<(f64, f64)> {
    let cursor = app.cursor_position().ok()?;
    let scale = app.primary_monitor().ok().flatten().map(|m| m.scale_factor()).unwrap_or(1.0);
    Some((cursor.x / scale, cursor.y / scale))
}

#[cfg(not(target_os = "macos"))]
fn cursor_point(app: &AppHandle) -> Option<(f64, f64)> {
    app.cursor_position().ok().map(|c| (c.x, c.y))
}

/// A monitor's frame (x, y, width, height) in the same coordinates as `cursor_point`.
fn monitor_rect(monitor: &tauri::Monitor) -> (f64, f64, f64, f64) {
    let (pos, size) = (monitor.position(), monitor.size());
    let scale = if cfg!(target_os = "macos") { monitor.scale_factor() } else { 1.0 };
    (pos.x as f64 / scale, pos.y as f64 / scale, size.width as f64 / scale, size.height as f64 / scale)
}

fn rect_contains((x, y, w, h): (f64, f64, f64, f64), (px, py): (f64, f64)) -> bool {
    px >= x && py >= y && px < x + w && py < y + h
}

/// The monitor the mouse is on, or the primary one.
fn monitor_under_cursor(app: &AppHandle) -> Option<tauri::Monitor> {
    let cursor = cursor_point(app);
    app.available_monitors()
        .unwrap_or_default()
        .into_iter()
        .find(|m| cursor.is_some_and(|c| rect_contains(monitor_rect(m), c)))
        .or_else(|| app.primary_monitor().ok().flatten())
}

/// In a menu bar app with no visible windows, deliver directly to AppKit's
/// main queue, independently of when Tao next drains its user-event queue.
fn present(app: &AppHandle, show: impl FnOnce(AppHandle) + Send + 'static) {
    let handle = app.clone();
    #[cfg(target_os = "macos")]
    dispatch2::DispatchQueue::main().exec_async(move || show(handle));
    #[cfg(not(target_os = "macos"))]
    if let Err(error) = app.run_on_main_thread(move || show(handle)) {
        eprintln!("Could not schedule window: {error}");
    }
}

fn report_failure(app: &AppHandle, error: impl std::fmt::Display) {
    eprintln!("Capture failed: {error}");
    let message = match current_settings(app).language() {
        "nl" => "De screenshot kon niet worden gemaakt of geopend. Probeer het opnieuw.",
        _ => "Could not capture or open the screenshot. Please try again.",
    };
    app.dialog().message(message).title("Even vastleggen").kind(MessageDialogKind::Error).show(|_| {});
}

fn begin_capture(app: &AppHandle) -> Option<String> {
    if !ensure_permission(app) {
        return None;
    }
    let id = app.state::<Mutex<Flow>>().lock().unwrap().begin()?;
    // Hide before capturing. Destroying a webview alone is asynchronous.
    dismiss_windows(app, OVERLAY_PREFIX);
    dismiss_windows(app, PREVIEW_PREFIX);
    Some(id)
}

/// Keep capture, PNG encoding, saving and clipboard work off the UI thread.
/// Ignore a late result if a retry has already taken over.
fn run_capture<T: Send + 'static>(
    app: &AppHandle,
    id: String,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
    done: impl FnOnce(&AppHandle, String, T) + Send + 'static,
) {
    // If a platform API hangs or a webview never loads, allow another
    // attempt. The ticket also invalidates any late worker or page callback.
    let watchdog = app.clone();
    let pending = id.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(12)).await;
        present(&watchdog, move |app| {
            if app.state::<Mutex<Flow>>().lock().unwrap().expire(&pending) {
                dismiss_windows(&app, OVERLAY_PREFIX);
                report_failure(&app, "Timed out waiting for capture");
            }
        });
    });

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let ticket = id.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let value = work()?;
            if handle.state::<Mutex<Flow>>().lock().unwrap().working(&ticket) {
                done(&handle, ticket, value);
            }
            Ok::<_, String>(())
        }).await;
        if let Err(error) = result.map_err(|e| e.to_string()).and_then(|r| r) {
            if app.state::<Mutex<Flow>>().lock().unwrap().finish(&id) {
                report_failure(&app, error);
            }
        }
    });
}

fn capture_fullscreen(app: &AppHandle) {
    let Some(id) = begin_capture(app) else { return };
    let cursor = cursor_point(app).unwrap_or((0.0, 0.0));
    run_capture(app, id, move || capture::fullscreen(cursor), deliver);
}

fn write_clipboard(app: &AppHandle, image: &xcap::image::RgbaImage) -> Result<(), String> {
    let image = tauri::image::Image::new(image.as_raw(), image.width(), image.height());
    app.clipboard().write_image(&image).map_err(|e| e.to_string())
}

/// Handles a fresh screenshot as the settings say: open the editor, or copy or
/// save it and confirm with a small preview. If copying or saving fails, the
/// editor opens so nothing is lost.
fn deliver(app: &AppHandle, id: String, capture: Capture) {
    let capture = Arc::new(capture);
    let settings = current_settings(app);
    let history_id = settings.keep_history.then(|| {
        let id = history::new_id();
        history::add(app, &id, capture.clone());
        id
    });
    let result = match settings.after_capture {
        AfterCapture::Editor => return open_editor(app, Some(id), capture, history_id),
        AfterCapture::Copy => write_clipboard(app, &capture.image).map(|_| None),
        AfterCapture::Save => {
            let stamp = chrono::Local::now().format("%Y-%m-%d %H.%M.%S");
            let path = settings.save_folder(app).join(format!("Screenshot {stamp}.png"));
            capture.png().and_then(|png| save::write(path, png, true)).map(Some)
        }
    };
    match result {
        Ok(saved) => show_preview(app, id, capture, saved, history_id),
        Err(error) => {
            eprintln!("After-capture action failed: {error}");
            open_editor(app, Some(id), capture, history_id);
        }
    }
}

const PREVIEW_PREFIX: &str = "preview-";

/// A small thumbnail in the bottom-right corner of the screen under the mouse,
/// confirming a copy or save. It never takes focus (you may be about to paste),
/// closes by itself, and opens the editor when clicked.
fn show_preview(app: &AppHandle, id: String, capture: Arc<Capture>, saved: Option<std::path::PathBuf>, history_id: Option<String>) {
    const WIDTH: f64 = 240.0;
    const FOOTER: f64 = 40.0;
    const MARGIN: f64 = 16.0;
    let ratio = capture.image.height() as f64 / capture.image.width().max(1) as f64;
    let height = (WIDTH * ratio).clamp(72.0, 200.0) + FOOTER;
    let mut url = format!("index.html?preview={id}");
    if let Some(history_id) = &history_id {
        url.push_str(&format!("&history={history_id}"));
    }
    if let Some(path) = &saved {
        url.push_str(&format!("&path={}", urlencoding::encode(&path.to_string_lossy())));
    }
    present(app, move |app| {
        if !app.state::<Mutex<Flow>>().lock().unwrap().working(&id) {
            return;
        }
        app.state::<Captures>().0.lock().unwrap().insert(id.clone(), capture);
        let monitor = monitor_under_cursor(&app);
        let (x, y) = match monitor {
            Some(monitor) => {
                let (area, scale) = (monitor.work_area(), monitor.scale_factor());
                (
                    (area.position.x as f64 + area.size.width as f64) / scale - WIDTH - MARGIN,
                    (area.position.y as f64 + area.size.height as f64) / scale - height - MARGIN,
                )
            }
            None => (MARGIN, MARGIN),
        };
        let built = WebviewWindowBuilder::new(&app, format!("{PREVIEW_PREFIX}{id}"), WebviewUrl::App(url.into()))
            .title("Even vastleggen")
            .position(x, y)
            .inner_size(WIDTH, height)
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible_on_all_workspaces(true)
            .focused(false)
            .focusable(false)
            .accept_first_mouse(true)
            // Shown by the page once the thumbnail has loaded.
            .visible(false)
            .build();
        app.state::<Mutex<Flow>>().lock().unwrap().finish(&id);
        if let Err(error) = built {
            forget_capture(&app, &id);
            eprintln!("Preview failed: {error}");
        }
    });
}

/// Opens a capture in a new editor window. `history_id` links it to its history
/// entry, which then gets the annotated version when you copy or save.
fn open_editor(app: &AppHandle, ticket: Option<String>, capture: Arc<Capture>, history_id: Option<String>) {
    // Reopening an older capture must never cancel or release an active shortcut.
    let fresh = ticket.is_some();
    let id = ticket.unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
    let mut url = format!("index.html?capture={id}");
    if let Some(history_id) = history_id {
        url.push_str(&format!("&history={history_id}"));
    }
    // The window is exactly the image (at most its real size, scaled down to
    // fit comfortably) plus the toolbar, so the image fills it edge to edge.
    const TOOLBAR: f64 = 48.0;
    // Wide enough for the annotation toolbar; smaller images are letterboxed.
    const MIN_WIDTH: f64 = 760.0;
    let scale = capture.scale_factor.max(1.0) as f64;
    let (width, height) = (capture.image.width() as f64 / scale, capture.image.height() as f64 / scale);
    present(app, move |app| {
        if fresh && !app.state::<Mutex<Flow>>().lock().unwrap().working(&id) {
            return;
        }
        let monitor = monitor_under_cursor(&app);
        let (max_w, max_h) = monitor.as_ref().map(|m| {
            let area = m.work_area();
            let scale = m.scale_factor();
            ((area.size.width as f64 / scale - 32.).clamp(MIN_WIDTH, 1100.),
             (area.size.height as f64 / scale - TOOLBAR - 64.).clamp(80., 760.))
        }).unwrap_or((1100., 760.));
        let fit = (max_w / width).min(max_h / height).min(1.0);
        let w = (width * fit).max(MIN_WIDTH);
        let h = (height * fit).max(80.0) + TOOLBAR;
        app.state::<Captures>().0.lock().unwrap().insert(id.clone(), capture);
        let builder = WebviewWindowBuilder::new(&app, format!("editor-{id}"), WebviewUrl::App(url.into()))
            .title("Even vastleggen")
            .inner_size(w, h)
            .min_inner_size(MIN_WIDTH, TOOLBAR + 80.0)
            .visible(false)
            .focused(false)
            .title_bar_style_overlay();
        let builder = if let Some(m) = monitor {
            let (area, scale) = (m.work_area(), m.scale_factor());
            builder.position(
                (area.position.x as f64 + area.size.width as f64 / 2.) / scale - w / 2.,
                (area.position.y as f64 + area.size.height as f64 / 2.) / scale - h / 2.,
            )
        } else {
            builder.center()
        };
        match builder.build() {
            Ok(window) => {
                // Configure its Space before the first ordering, then activate it.
                prepare_capture_window(&window, false);
                if !bring_to_front(&window) {
                    let _ = window.destroy();
                    forget_capture(&app, &id);
                    report_failure(&app, "Could not show editor");
                }
            }
            Err(error) => {
                forget_capture(&app, &id);
                report_failure(&app, error);
            }
        }
    });
}

#[tauri::command]
fn editor_ready(id: String, flow: State<Mutex<Flow>>) {
    flow.lock().unwrap().finish(&id);
}

const OVERLAY_PREFIX: &str = "overlay-";

/// Area and window selection: freeze every monitor first (and list the windows
/// before our overlays cover them), then show one borderless window per monitor
/// with that frozen image, so nothing moves while selecting.
fn start_overlay(app: &AppHandle, mode: OverlayMode) {
    let Some(ticket) = begin_capture(app) else { return };
    let monitors = app.available_monitors().unwrap_or_default();
    let cursor = cursor_point(app);
    run_capture(app, ticket, move || {
        let windows = if mode == OverlayMode::Window { capture::list_windows() } else { Vec::new() };
        let mut frozen = Vec::new();
        for monitor in monitors {
            let rect = monitor_rect(&monitor);
            let under_cursor = cursor.is_some_and(|c| rect_contains(rect, c));
            match capture::monitor_containing(rect.0 + rect.2 / 2.0, rect.1 + rect.3 / 2.0) {
                Ok(capture) => frozen.push((capture, monitor, under_cursor)),
                Err(error) => eprintln!("Capture failed: {error}"),
            }
        }
        if frozen.is_empty() {
            return Err("No screen could be captured".into());
        }
        // The first overlay receives keyboard focus after all images load.
        frozen.sort_by_key(|(_, _, under_cursor)| !under_cursor);
        Ok((windows, frozen))
    }, move |app, ticket, (windows, frozen)| {
        present(app, move |app| {
            let flow = app.state::<Mutex<Flow>>();
            // Register the whole group first. WebView2 can process messages
            // from the first webview while the second one is being built.
            let ids: Vec<_> = frozen.iter().map(|_| uuid::Uuid::new_v4().simple().to_string()).collect();
            if !flow.lock().unwrap().select(&ticket, ids.clone()) {
                return;
            }
            for (id, (capture, monitor, _)) in ids.into_iter().zip(frozen) {
                if !flow.lock().unwrap().contains(&id) {
                    return;
                }
                let (pos, size, scale) = (*monitor.position(), *monitor.size(), monitor.scale_factor());
                app.state::<Captures>().0.lock().unwrap().insert(id.clone(), Arc::new(capture));
                if mode == OverlayMode::Window {
                    let targets = window_targets(&windows, pos, size, scale);
                    app.state::<OverlayTargets>().0.lock().unwrap().insert(id.clone(), targets);
                }
                let mode_param = if mode == OverlayMode::Window { "&mode=window" } else { "" };
                let label = format!("{OVERLAY_PREFIX}{id}");
                let url = format!("index.html?overlay={id}{mode_param}");
                let built = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
                    .title("Even vastleggen")
                    .position(pos.x as f64 / scale, pos.y as f64 / scale)
                    .inner_size(size.width as f64 / scale, size.height as f64 / scale)
                    .decorations(false)
                    .resizable(false)
                    .shadow(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .visible_on_all_workspaces(true)
                    .accept_first_mouse(true)
                    .visible(false)
                    .focused(false)
                    .build();
                match built {
                    Ok(window) if flow.lock().unwrap().contains(&id) => prepare_capture_window(&window, true),
                    Ok(window) => {
                        let _ = window.destroy();
                        return;
                    }
                    Err(error) => {
                        forget_capture(&app, &id);
                        if cancel_selection(&app, &id) {
                            report_failure(&app, error);
                        }
                        return;
                    }
                }
            }
        });
    });
}

/// Windows on one monitor, converted to that overlay's CSS pixels.
/// Window positions are logical points on macOS and physical pixels on Windows.
fn window_targets(
    windows: &[capture::WindowInfo],
    pos: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    scale: f64,
) -> Vec<WindowTarget> {
    let (width, height) = (size.width as f64 / scale, size.height as f64 / scale);
    windows
        .iter()
        .map(|w| {
            #[cfg(target_os = "macos")]
            let (x, y, w_, h_) = (w.x - pos.x as f64 / scale, w.y - pos.y as f64 / scale, w.width, w.height);
            #[cfg(not(target_os = "macos"))]
            let (x, y, w_, h_) = ((w.x - pos.x as f64) / scale, (w.y - pos.y as f64) / scale, w.width / scale, w.height / scale);
            WindowTarget { id: w.id, title: w.title.clone(), app: w.app.clone(), x, y, width: w_, height: h_ }
        })
        .filter(|t| t.x < width && t.y < height && t.x + t.width > 0.0 && t.y + t.height > 0.0)
        .collect()
}

/// Shows a window in front of other apps. A menu bar app (no Dock icon) is not
/// activated by macOS on its own, so a new window would open behind the app you
/// were using; activate ours first.
fn bring_to_front(window: &tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::{class, msg_send, runtime::AnyObject};
        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let hidden: bool = msg_send![app, isHidden];
        if hidden {
            let _: () = msg_send![app, unhideWithoutActivation];
        }
        let _: () = msg_send![app, activateIgnoringOtherApps: true];
    }
    if let Err(error) = window.show() {
        eprintln!("Could not show window: {error}");
        return false;
    }
    if let Err(error) = window.set_focus() {
        eprintln!("Could not focus window: {error}");
    }
    true
}

/// A menu bar app can be invoked from another Space, including a full-screen
/// application. Set collection behaviour while the window is still hidden.
#[cfg(target_os = "macos")]
fn prepare_capture_window(window: &tauri::WebviewWindow, overlay: bool) {
    use objc2::{msg_send, runtime::AnyObject};
    const MOVE_TO_ACTIVE_SPACE: usize = 1 << 1;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
    const SCREEN_SAVER_LEVEL: isize = 1000;
    if let Ok(ns_window) = window.ns_window() {
        let ns_window = ns_window as *mut AnyObject;
        // SAFETY: present() runs on the main queue and the Tauri window is live.
        unsafe {
            let behavior: usize = msg_send![ns_window, collectionBehavior];
            let spaces = if overlay { behavior } else { MOVE_TO_ACTIVE_SPACE };
            let _: () = msg_send![ns_window, setCollectionBehavior: spaces | FULL_SCREEN_AUXILIARY];
            if overlay {
                let _: () = msg_send![ns_window, setLevel: SCREEN_SAVER_LEVEL];
            }
        }
    }
}
#[cfg(not(target_os = "macos"))]
fn prepare_capture_window(_window: &tauri::WebviewWindow, _overlay: bool) {}

fn dismiss_windows(app: &AppHandle, prefix: &str) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(prefix) {
            let _ = window.hide();
            let _ = window.destroy();
        }
    }
}

fn forget_capture(app: &AppHandle, id: &str) {
    app.state::<Captures>().0.lock().unwrap().remove(id);
    app.state::<OverlayTargets>().0.lock().unwrap().remove(id);
    app.state::<Mutex<Flow>>().lock().unwrap().finish(id);
}

fn cancel_selection(app: &AppHandle, id: &str) -> bool {
    let cancelled = app.state::<Mutex<Flow>>().lock().unwrap().cancel(id);
    if cancelled {
        dismiss_windows(app, OVERLAY_PREFIX);
    }
    cancelled
}

#[tauri::command]
fn overlay_ready(id: String, app: AppHandle) {
    let ids = app.state::<Mutex<Flow>>().lock().unwrap().ready(&id);
    let Some(ids) = ids else { return };
    for (index, overlay) in ids.iter().enumerate().rev() {
        let shown = app.get_webview_window(&format!("{OVERLAY_PREFIX}{overlay}")).is_some_and(|window| {
            if index == 0 { bring_to_front(&window) } else { window.show().is_ok() }
        });
        if !shown {
            if cancel_selection(&app, &id) {
                report_failure(&app, "Could not show selection");
            }
            return;
        }
    }
}

/// macOS-only overlay title bar (traffic lights over our own toolbar).
trait TitleBarStyle {
    fn title_bar_style_overlay(self) -> Self;
}
impl<'a, R: tauri::Runtime, M: Manager<R>> TitleBarStyle for WebviewWindowBuilder<'a, R, M> {
    fn title_bar_style_overlay(self) -> Self {
        // Traffic lights vertically centred in our 48px toolbar with equal space above, below and to the left.
        #[cfg(target_os = "macos")]
        return self
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(19.0, 27.0));
        #[cfg(not(target_os = "macos"))]
        return self;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CaptureInfo {
    width: u32,
    height: u32,
    scale_factor: f32,
}

#[tauri::command]
fn capture_info(id: String, captures: State<Captures>) -> Result<CaptureInfo, String> {
    let capture = captures.get(&id)?;
    Ok(CaptureInfo { width: capture.image.width(), height: capture.image.height(), scale_factor: capture.scale_factor })
}

#[tauri::command(async)]
fn copy_capture(id: String, app: AppHandle, captures: State<Captures>) -> Result<(), String> {
    let capture = captures.get(&id)?;
    write_clipboard(&app, &capture.image)
}

/// Raw request body of an invoke (a PNG exported by the editor canvas).
fn png_body(request: &tauri::ipc::Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        _ => Err("Expected PNG bytes".into()),
    }
}

/// Copies an annotated screenshot (PNG from the editor) to the clipboard.
#[tauri::command(async)]
fn copy_png(request: tauri::ipc::Request<'_>, app: AppHandle) -> Result<(), String> {
    let png = png_body(&request)?;
    let image = xcap::image::load_from_memory(&png).map_err(|e| e.to_string())?.into_rgba8();
    write_clipboard(&app, &image)?;
    update_history(&app, &request, png);
    Ok(())
}

/// The history entry (header `x-history`) takes over the annotated version.
fn update_history(app: &AppHandle, request: &tauri::ipc::Request<'_>, png: Vec<u8>) {
    if let Some(id) = request.headers().get("x-history").and_then(|v| v.to_str().ok()) {
        if let Err(error) = history::replace(app, id, png) {
            eprintln!("History not updated: {error}");
        }
    }
}

/// Saves an annotated screenshot; the path comes URL-encoded in `x-path`.
#[tauri::command(async)]
fn save_png(request: tauri::ipc::Request<'_>, app: AppHandle) -> Result<PathBuf, String> {
    let path = request.headers().get("x-path").and_then(|v| v.to_str().ok()).ok_or("Missing path")?;
    let path = urlencoding::decode(path).map_err(|e| e.to_string())?;
    let png = png_body(&request)?;
    let automatic = request.headers().contains_key("x-automatic");
    let path = save::write(PathBuf::from(path.as_ref()), &png, automatic)?;
    update_history(&app, &request, png);
    Ok(path)
}

#[tauri::command(async)]
fn save_capture(id: String, path: PathBuf, automatic: bool, captures: State<Captures>) -> Result<PathBuf, String> {
    let capture = captures.get(&id)?;
    save::write(path, capture.png()?, automatic)
}

#[tauri::command]
fn overlay_targets(id: String, targets: State<OverlayTargets>) -> Vec<WindowTarget> {
    targets.0.lock().unwrap().get(&id).cloned().unwrap_or_default()
}

/// Claim the frozen image before destroying its webview. A second mouse-up
/// or a late IPC message from a previous selection cannot submit it again.
#[tauri::command]
fn finish_selection(id: String, window_id: Option<u32>, selection: capture::Selection, app: AppHandle) {
    let ticket = app.state::<Mutex<Flow>>().lock().unwrap().submit(&id);
    let Some(ticket) = ticket else { return };
    let frozen = app.state::<Captures>().get(&id);
    dismiss_windows(&app, OVERLAY_PREFIX);
    run_capture(&app, ticket, move || {
        // Windows can capture the entire window, even its obscured parts.
        // On macOS use the frozen screen, also the fallback on Windows.
        #[cfg(not(target_os = "macos"))]
        if let Some(id) = window_id {
            if let Ok(capture) = capture::window(id) {
                return Ok(capture);
            }
        }
        #[cfg(target_os = "macos")]
        let _ = window_id;
        selection.crop(frozen?.as_ref())
    }, deliver);
}

/// Moves the capture of a preview into a new editor window.
#[tauri::command(async)]
fn edit_preview(id: String, history_id: Option<String>, app: AppHandle) -> Result<(), String> {
    let capture = app.state::<Captures>().0.lock().unwrap().remove(&id).ok_or("Capture not found")?;
    if let Some(window) = app.get_webview_window(&format!("{PREVIEW_PREFIX}{id}")) {
        let _ = window.close();
    }
    open_editor(&app, None, capture, history_id);
    Ok(())
}

#[tauri::command(async)]
fn history_list(app: AppHandle) -> Vec<history::Entry> {
    history::list(&app)
}

#[tauri::command]
async fn history_open(id: String, app: AppHandle) -> Result<(), String> {
    let capture = history::open(&app, &id)?;
    open_editor(&app, None, Arc::new(capture), Some(id));
    Ok(())
}

#[tauri::command]
async fn history_copy(id: String, app: AppHandle) -> Result<(), String> {
    write_clipboard(&app, &history::open(&app, &id)?.image)
}

#[tauri::command(async)]
fn history_save(id: String, path: PathBuf, automatic: bool, app: AppHandle) -> Result<PathBuf, String> {
    let png = std::fs::read(history::file(&app, &id)?).map_err(|e| e.to_string())?;
    save::write(path, &png, automatic)
}

#[tauri::command(async)]
fn history_delete(id: String, app: AppHandle) -> Result<(), String> {
    history::delete(&app, &id)
}

#[tauri::command(async)]
fn history_clear(app: AppHandle) -> Result<(), String> {
    history::clear(&app)
}

#[tauri::command(async)]
fn open_history(app: AppHandle) {
    present(&app, |app| show_history_window(&app));
}

fn show_history_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("history") {
        let _ = window.unminimize();
        bring_to_front(&window);
        return;
    }
    let built = WebviewWindowBuilder::new(app, "history", WebviewUrl::App("index.html?history".into()))
        .title("Even vastleggen")
        .inner_size(920.0, 640.0)
        .min_inner_size(520.0, 400.0)
        .center()
        .focused(true)
        .title_bar_style_overlay()
        .build();
    if let Ok(window) = built {
        bring_to_front(&window);
    }
}

/// Shows a saved file in Finder or Explorer.
#[tauri::command]
fn reveal_file(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let child = std::process::Command::new("open").arg("-R").arg(&path).spawn();
    // Explorer wants `/select,"C:\path with spaces.png"`; the default quoting
    // ("/select,C:\path with spaces.png") makes it open Documents instead.
    #[cfg(target_os = "windows")]
    let child = {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", path.replace('/', "\\")))
            .spawn()
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let child = std::process::Command::new("xdg-open")
        .arg(std::path::Path::new(&path).parent().unwrap_or(std::path::Path::new("/")))
        .spawn();
    child.map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn close_overlays(id: String, failed: bool, app: AppHandle) {
    if cancel_selection(&app, &id) && failed {
        report_failure(&app, "Selection image could not be loaded");
    }
}

#[tauri::command]
fn open_screen_recording_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Settings plus the things that live outside the settings file.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsView {
    #[serde(flatten)]
    settings: Settings,
    launch_at_login: bool,
    /// The folder screenshots actually go to (the Desktop when none is chosen).
    save_folder_path: String,
    shortcut_errors: BTreeMap<&'static str, String>,
}

fn settings_view(app: &AppHandle, settings: Settings) -> SettingsView {
    SettingsView {
        launch_at_login: app.autolaunch().is_enabled().unwrap_or(false),
        save_folder_path: settings.save_folder(app).to_string_lossy().into_owned(),
        shortcut_errors: app.state::<ShortcutErrors>().0.lock().unwrap().clone(),
        settings,
    }
}

#[tauri::command]
fn get_settings(app: AppHandle) -> SettingsView {
    settings_view(&app, current_settings(&app))
}

/// Saves new settings. Shortcuts are registered first; if a changed one cannot
/// be used, the old ones come back and nothing is saved.
#[tauri::command]
fn update_settings(settings: Settings, app: AppHandle) -> Result<SettingsView, String> {
    let previous = current_settings(&app);
    // The language is reported separately (set_language); keep it.
    let settings = Settings { language: previous.language.clone(), ..settings };
    if settings.shortcuts != previous.shortcuts {
        settings.shortcuts.validate_changes(&previous.shortcuts)?;
        let errors = register_shortcuts(&app, &settings.shortcuts);
        let old = previous.shortcuts.all();
        let changed = ["fullscreen", "area", "window"]
            .into_iter()
            .zip(settings.shortcuts.all())
            .zip(old)
            .find_map(|((key, new), old)| (new != old).then(|| errors.get(key)).flatten());
        if let Some(error) = changed {
            let error = error.clone();
            register_shortcuts(&app, &previous.shortcuts);
            return Err(error);
        }
    }
    if let Err(error) = settings::store(&app, &settings) {
        if settings.shortcuts != previous.shortcuts {
            register_shortcuts(&app, &previous.shortcuts);
        }
        return Err(error);
    }
    *app.state::<SettingsState>().0.lock().unwrap() = settings.clone();
    refresh_tray(&app);
    Ok(settings_view(&app, settings))
}

#[tauri::command]
fn set_launch_at_login(enabled: bool, app: AppHandle) -> Result<bool, String> {
    let autolaunch = app.autolaunch();
    let result = if enabled { autolaunch.enable() } else { autolaunch.disable() };
    result.map_err(|e| e.to_string())?;
    autolaunch.is_enabled().map_err(|e| e.to_string())
}

/// The windows own the language choice; the tray menu follows it.
#[tauri::command]
fn set_language(language: String, app: AppHandle) -> Result<(), String> {
    let state = app.state::<SettingsState>();
    let settings = {
        let mut settings = state.0.lock().unwrap();
        if settings.language.as_deref() == Some(language.as_str()) {
            return Ok(());
        }
        settings.language = Some(language);
        settings.clone()
    };
    settings::store(&app, &settings)?;
    refresh_tray(&app);
    Ok(())
}

/// While a new shortcut is being recorded, the current ones must not fire.
#[tauri::command]
fn suspend_shortcuts(app: AppHandle) {
    app.state::<ShortcutsPaused>().0.store(true, Ordering::Relaxed);
    let _ = app.global_shortcut().unregister_all();
}

#[tauri::command]
fn resume_shortcuts(app: AppHandle) {
    if app.state::<ShortcutsPaused>().0.swap(false, Ordering::Relaxed) {
        register_shortcuts(&app, &current_settings(&app).shortcuts);
    }
}

#[tauri::command(async)]
fn open_settings(app: AppHandle) {
    present(&app, |app| show_settings_window(&app));
}

fn show_settings_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.unminimize();
        bring_to_front(&window);
        return;
    }
    let built = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("index.html?settings".into()))
        .title("Even vastleggen")
        .inner_size(640.0, 680.0)
        .min_inner_size(520.0, 420.0)
        .center()
        .focused(true)
        .title_bar_style_overlay()
        .build();
    if let Ok(window) = built {
        bring_to_front(&window);
    }
}

/// Tray menu texts; the menu follows the language of the windows.
struct TrayLabels {
    fullscreen: &'static str,
    area: &'static str,
    window: &'static str,
    settings: &'static str,
    history: &'static str,
    update: fn(&str) -> String,
    quit: &'static str,
}

fn tray_labels(language: &str) -> TrayLabels {
    match language {
        "nl" => TrayLabels {
            fullscreen: "Scherm vastleggen",
            area: "Gebied vastleggen",
            window: "Venster vastleggen",
            settings: "Instellingen…",
            history: "Geschiedenis…",
            update: |version| format!("Herstarten om bij te werken naar {version}"),
            quit: "Even vastleggen afsluiten",
        },
        _ => TrayLabels {
            fullscreen: "Capture screen",
            area: "Capture area",
            window: "Capture window",
            settings: "Settings…",
            history: "History…",
            update: |version| format!("Restart to update to {version}"),
            quit: "Quit Even vastleggen",
        },
    }
}

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let settings = current_settings(app);
    let labels = tray_labels(settings.language());
    let shortcuts = &settings.shortcuts;
    // Accelerators are only shown next to the items; the global shortcuts do the work.
    let item = |id: &str, label: &str, accelerator: Option<&str>| {
        MenuItem::with_id(app, id, label, true, accelerator)
            .or_else(|_| MenuItem::with_id(app, id, label, true, None::<&str>))
    };
    let menu = Menu::with_items(
        app,
        &[
            &item("fullscreen", labels.fullscreen, Some(&shortcuts.fullscreen))?,
            &item("area", labels.area, Some(&shortcuts.area))?,
            &item("window", labels.window, Some(&shortcuts.window))?,
            &PredefinedMenuItem::separator(app)?,
            &item("history", labels.history, None)?,
            &item("settings", labels.settings, Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
        ],
    )?;
    if let Some(version) = app.state::<updates::UpdateState>().ready_version() {
        menu.append(&item("update", &(labels.update)(&version), None)?)?;
    }
    menu.append(&item("quit", labels.quit, None)?)?;
    Ok(menu)
}

pub(crate) fn refresh_tray(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main"), tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        // Opening the app again (it has no Dock icon) shows its settings.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_settings_window(app)))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        on_shortcut(app, shortcut);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(ShortcutsPaused::default())
        .manage(Mutex::new(Flow::default()))
        .manage(Captures::default())
        .manage(updates::UpdateState::default())
        .manage(OverlayTargets::default())
        // capture://localhost/<id> (macOS) or http://capture.localhost/<id> (Windows):
        // serves the PNG straight to the editor, without base64 over IPC.
        // capture://localhost/thumb/<history id> serves a history thumbnail.
        .register_asynchronous_uri_scheme_protocol("capture", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                // convertFileSrc encodes the slash in thumb/<id>.
                let path = request.uri().path();
                let decoded = urlencoding::decode(path).unwrap_or_else(|_| path.into());
                let id = decoded.trim_start_matches('/');
                let png = if let Some(history_id) = id.strip_prefix("thumb/") {
                    history::valid_id(history_id)
                        .then(|| history::thumb_path(&app, history_id))
                        .flatten()
                        .and_then(|path| std::fs::read(path).ok())
                } else {
                    app.state::<Captures>().get(id).ok().and_then(|capture| capture.png().ok().map(<[u8]>::to_vec))
                };
                let response = Response::builder()
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(header::CONTENT_TYPE, "image/png");
                responder.respond(match png {
                    Some(png) => response.body(png).unwrap(),
                    None => response.status(StatusCode::NOT_FOUND).body(Vec::new()).unwrap(),
                });
            });
        })
        .invoke_handler(tauri::generate_handler![
            capture_info,
            copy_capture,
            save_capture,
            copy_png,
            save_png,
            editor_ready,
            overlay_ready,
            overlay_targets,
            finish_selection,
            close_overlays,
            open_screen_recording_settings,
            get_settings,
            update_settings,
            set_launch_at_login,
            set_language,
            suspend_shortcuts,
            resume_shortcuts,
            open_settings,
            edit_preview,
            reveal_file,
            history_list,
            history_open,
            history_copy,
            history_save,
            history_delete,
            history_clear,
            open_history,
            updates::update_status,
            updates::check_for_update,
            updates::install_update
        ])
        .on_window_event(|window, event| {
            if !matches!(event, tauri::WindowEvent::Destroyed) {
                return;
            }
            let app = window.app_handle();
            let label = window.label();
            if label == "settings" {
                // A native close can tear down the webview before React's cleanup.
                resume_shortcuts(app.clone());
            } else if let Some(id) = label.strip_prefix(OVERLAY_PREFIX) {
                forget_capture(app, id);
                cancel_selection(app, id);
            } else if let Some(id) = label.strip_prefix("editor-").or_else(|| label.strip_prefix(PREVIEW_PREFIX)) {
                forget_capture(app, id);
            }
        })
        .setup(|app| {
            // A menu bar / tray app: no Dock icon on macOS.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle();
            let (settings, existed) = settings::load(handle);
            app.manage(history::load(handle));
            app.manage(SettingsState(std::sync::Mutex::new(settings.clone())));
            // A shortcut taken by another app should not stop the app; the
            // settings window shows which one and lets you pick another.
            app.manage(ShortcutErrors::default());
            register_shortcuts(handle, &settings.shortcuts);

            TrayIconBuilder::with_id("main")
                .icon(tauri::include_image!("icons/tray.png"))
                .icon_as_template(true)
                .tooltip("Even vastleggen")
                .menu(&tray_menu(handle)?)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "fullscreen" => capture_fullscreen(app),
                    "area" => start_overlay(app, OverlayMode::Area),
                    "window" => start_overlay(app, OverlayMode::Window),
                    "settings" => show_settings_window(app),
                    "history" => show_history_window(app),
                    "update" => {
                        if let Err(error) = updates::install(app) {
                            eprintln!("Update failed: {error}");
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            updates::watch(handle);

            // First launch: show the settings, so it is clear the app is running
            // (it lives in the menu bar) and which shortcuts to use.
            if !existed {
                let _ = settings::store(handle, &settings);
                show_settings_window(handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Even vastleggen");

    app.run(|_app, event| {
        // Stay running in the menu bar when the last editor window closes.
        if let RunEvent::ExitRequested { api, code, .. } = event {
            if code.is_none() {
                api.prevent_exit();
            }
        }
    });
}
