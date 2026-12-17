#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[allow(dead_code)]
#[rustfmt::skip]
#[path = "../../src-tauri/src/capture.rs"]
mod capture;
#[rustfmt::skip]
#[path = "../../src-tauri/src/flow.rs"]
mod flow;
#[rustfmt::skip]
#[path = "../../src-tauri/src/save.rs"]
mod save;
mod countdown;
mod demo;
mod drawing;
mod editor;
mod gallery;
mod icons;
mod ocr;
mod overlay;
mod pixels;
mod preview;
#[cfg(target_os = "macos")]
mod screen_access;
mod settings;
mod storage;
mod theme;
mod tray;
mod updates;

const APP_NAME: &str = if cfg!(feature = "official") {
    "Even vastleggen"
} else {
    "Even vastleggen Native"
};

fn autostart() -> anyhow::Result<auto_launch::AutoLaunch> {
    let mut builder = auto_launch::AutoLaunchBuilder::new();
    builder
        .set_app_name(APP_NAME)
        .set_app_path(&std::env::current_exe()?.display().to_string());
    #[cfg(target_os = "macos")]
    builder.set_macos_launch_mode(auto_launch::MacOSLaunchMode::LaunchAgent);
    Ok(builder.build()?)
}

use async_channel::Sender;
use editor::Editor;
use gpui::{prelude::*, *};
use overlay::{Overlay, Screen};
use pixels::Picture;
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};
use storage::{Action, Appearance, Preferences};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Kind {
    Fullscreen,
    Area,
    Window,
    /// Select an area and copy the text in it, without opening the editor.
    Text,
}

enum ResultImage {
    Full(Picture),
    Screens(Vec<Screen>),
}
enum Event {
    Check,
    Downloading(String),
    Checked(anyhow::Result<Option<updates::Pending>>),
    Key(u32, Instant),
    Menu(String, Instant),
    Captured(String, Result<ResultImage, String>),
    Cancel(String),
    Pick(String, overlay::Pick),
    Expired(String),
    History(Result<(), String>),
    Shortcuts([String; 3]),
    Folder(PathBuf),
    Clear,
    Edit(Picture, Option<PathBuf>),
    Read {
        ticket: String,
        photo: Picture,
        result: Result<usize, String>,
    },
    Exported {
        ticket: String,
        photo: Picture,
        history: Option<PathBuf>,
        result: Result<&'static str, String>,
    },
}
enum History {
    Flush(Sender<()>),
    Write {
        path: PathBuf,
        photo: Picture,
        edits: drawing::Edits,
        original: bool,
    },
    Clear(PathBuf),
    Delete(PathBuf),
}
struct Services {
    update: updates::Status,
    at_login: bool,
    unavailable: [bool; 3],
    commands: Option<Sender<Event>>,
    prefs: Preferences,
    history: Option<Sender<History>>,
}
impl gpui::Global for Services {}
impl Services {
    fn open_settings(&self) {
        if let Some(tx) = &self.commands {
            let _ = tx.try_send(Event::Menu("settings".into(), Instant::now()));
        }
    }
    fn record(&self, path: PathBuf, photo: Picture, edits: drawing::Edits, original: bool) {
        if let Some(worker) = &self.history {
            if self.prefs.keep_history {
                let _ = worker.try_send(History::Write {
                    path,
                    photo,
                    edits,
                    original,
                });
            }
        }
    }
}

fn history_worker(tx: Sender<Event>, cx: &App) -> Sender<History> {
    let (writer, jobs) = async_channel::unbounded();
    cx.background_executor()
        .spawn(async move {
            while let Ok(job) = jobs.recv().await {
                let result = match job {
                    History::Flush(done) => {
                        let _ = done.try_send(());
                        continue;
                    }
                    History::Write {
                        path,
                        photo,
                        edits,
                        original,
                    } => storage::record(&path, &photo, &edits, original),
                    History::Delete(path) => {
                        storage::remove_capture(path).map_err(|e| e.to_string())
                    }
                    History::Clear(dir) => storage::clear_history(&dir).map_err(|e| e.to_string()),
                };
                if tx.send(Event::History(result)).await.is_err() {
                    break;
                }
            }
        })
        .detach();
    writer
}
fn report(error: impl std::fmt::Display, cx: &App) {
    let message = error.to_string();
    eprintln!("{message}");
    cx.spawn(async move |_| {
        rfd::AsyncMessageDialog::new()
            .set_title("Even vastleggen")
            .set_description(message)
            .set_level(rfd::MessageLevel::Error)
            .show()
            .await;
    })
    .detach();
}

/// The display under the mouse, where new windows should appear.
fn cursor_display(cx: &App) -> Option<std::rc::Rc<dyn PlatformDisplay>> {
    let (x, y) = overlay::cursor();
    xcap::Monitor::from_point(x.floor() as i32, y.floor() as i32)
        .ok()
        .and_then(|m| m.id().ok())
        .and_then(|id| {
            cx.displays()
                .into_iter()
                .find(|d| u64::from(d.id()) as u32 == id)
        })
        .or_else(|| cx.active_display())
        .or_else(|| cx.primary_display())
}

async fn open_editor(
    photo: Picture,
    history: Option<PathBuf>,
    focus: bool,
    show: bool,
    previous_app: Option<i32>,
    cx: &mut AsyncApp,
) -> anyhow::Result<WindowHandle<Editor>> {
    let (display_id, bounds) = cx.update(|cx| {
        let display = cursor_display(cx);
        let visible = display
            .as_ref()
            .map(|d| d.visible_bounds().size)
            .unwrap_or(size(px(1400.), px(900.)));
        let id = display.map(|d| d.id());
        let mut bounds = Bounds::centered(id, editor::window_size(&photo, visible), cx);
        // Keep AppKit from expanding fractional frame edges to whole points.
        bounds.origin = bounds.origin.map(|p| p.round());
        bounds.size = bounds.size.map(|p| p.round());
        (id, bounds)
    });
    let options = WindowOptions {
        display_id,
        window_bounds: Some(WindowBounds::Windowed(bounds)),
        window_min_size: Some(editor::min_size()),
        titlebar: Some(TitlebarOptions {
            title: Some("Even vastleggen".into()),
            appears_transparent: cfg!(target_os = "macos"),
            traffic_light_position: Some(point(px(19.), px(17.))),
        }),
        app_owns_titlebar_drag: cfg!(target_os = "macos"),
        focus,
        show,
        ..Default::default()
    };
    let handle = cx
        .open_window(options, move |w, cx| {
            cx.new(|cx| Editor::new(photo, history, w, cx))
        })
        .await?;
    if focus {
        handle.update(cx, |editor, w, cx| {
            editor.previous_app = previous_app;
            cx.activate(true);
            w.activate_window();
        })?;
    }
    Ok(handle)
}

struct Controller {
    pending: Option<updates::Pending>,
    manual_check: bool,
    tx: Sender<Event>,
    dir: PathBuf,
    tray: tray::Tray,
    flow: flow::Flow,
    previous_app: Option<i32>,
    overlays: Vec<WindowHandle<Overlay>>,
    preview: Option<WindowHandle<preview::Preview>>,
    countdown: Option<WindowHandle<countdown::Countdown>>,
    /// What the capture in progress is for.
    kind: Kind,
    ready: Instant,
    _lock: fs::File,
}
impl Controller {
    fn init(cx: &mut App) -> anyhow::Result<()> {
        let dir = storage::data_dir()?;
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("app.lock"))?;
        if fs2::FileExt::try_lock_exclusive(&lock).is_err() {
            cx.quit();
            return Ok(());
        }
        let fresh = !dir.join("settings.json").exists();
        let prefs = Preferences::read(&dir)?;
        if fresh {
            prefs.save(&dir)?;
        }
        let (tx, rx) = async_channel::unbounded();
        let tray = tray::Tray::new(tx.clone(), &prefs)?;
        tray.menu(&prefs, &dir.join("history"), &updates::Status::Idle)?;
        updates::watch(tx.clone(), cx);
        let history = Some(history_worker(tx.clone(), cx));
        cx.set_global(Services {
            update: updates::Status::Idle,
            at_login: autostart()
                .and_then(|a| Ok(a.is_enabled()?))
                .unwrap_or(false),
            unavailable: tray.unavailable(),
            commands: Some(tx.clone()),
            prefs,
            history,
        });
        let mut controller = Self {
            pending: None,
            manual_check: false,
            dir,
            tray,
            flow: flow::Flow::default(),
            previous_app: None,
            overlays: vec![],
            tx,
            preview: None,
            countdown: None,
            kind: Kind::Area,
            ready: Instant::now(),
            _lock: lock,
        };
        cx.spawn(async move |cx| {
            let show_settings =
                cfg!(feature = "official") && fresh && capture::permission::granted();
            if show_settings {
                if let Err(e) = settings::open(controller.tx.clone(), cx).await {
                    cx.update(|cx| report(e, cx));
                }
            }
            #[cfg(target_os = "macos")]
            if !capture::permission::granted() {
                if let Err(e) = screen_access::open(cx).await {
                    cx.update(|cx| report(e, cx));
                }
            }
            while let Ok(event) = rx.recv().await {
                if let Err(e) = controller.handle(event, cx).await {
                    cx.update(|cx| report(e, cx));
                }
            }
        })
        .detach();
        Ok(())
    }
    fn close_overlays(&mut self, cx: &mut AsyncApp) {
        for panel in self.overlays.drain(..) {
            let _ = panel.update(cx, |_, w, _| w.remove_window());
        }
    }
    fn work(
        &self,
        ticket: String,
        cx: &AsyncApp,
        work: impl FnOnce() -> Result<ResultImage, String> + Send + 'static,
    ) {
        let timer = cx.background_executor().timer(Duration::from_secs(12));
        let deadline = self.tx.clone();
        let id = ticket.clone();
        cx.background_executor()
            .spawn(async move {
                timer.await;
                let _ = deadline.try_send(Event::Expired(id));
            })
            .detach();
        let tx = self.tx.clone();
        cx.background_executor()
            .spawn(async move {
                let _ = tx.try_send(Event::Captured(ticket, work()));
            })
            .detach();
    }
    fn start(
        &mut self,
        kind: Kind,
        when: Instant,
        menu: bool,
        cx: &mut AsyncApp,
    ) -> anyhow::Result<()> {
        // GPUI can briefly be occupied creating a window. Reject events posted
        // before that editor was drawn, even if they reach us after it opens.
        if when < self.ready {
            return Ok(());
        }
        let Some(ticket) = self.flow.begin() else {
            return Ok(());
        };
        self.kind = kind;
        #[cfg(target_os = "macos")]
        {
            unsafe extern "C" {
                fn capture_frontmost_pid() -> i32;
            }
            // Remember the active app before any selection panels appear.
            self.previous_app = Some(unsafe { capture_frontmost_pid() });
        }
        let had_preview = self
            .preview
            .take()
            .is_some_and(|handle| handle.update(cx, |_, w, _| w.remove_window()).is_ok());
        let had_overlay = !self.overlays.is_empty();
        self.close_overlays(cx);
        #[cfg(target_os = "macos")]
        if !capture::permission::granted() {
            self.flow.finish(&ticket);
            self.ready = Instant::now();
            self.tx
                .try_send(Event::Menu("screen-access".into(), self.ready))?;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        let had_preview = screen_access::close(cx) || had_preview;
        let cursor = overlay::cursor();
        self.work(ticket, cx, move || {
            if menu || had_preview || had_overlay {
                std::thread::sleep(Duration::from_millis(if menu { 160 } else { 50 }));
            }
            match kind {
                Kind::Fullscreen => pixels::fullscreen(cursor).map(ResultImage::Full),
                _ => overlay::freeze(kind, cursor).map(ResultImage::Screens),
            }
        });
        Ok(())
    }
    async fn select(
        &mut self,
        ticket: &str,
        screens: Vec<Screen>,
        cx: &mut AsyncApp,
    ) -> anyhow::Result<()> {
        let ids: Vec<_> = (0..screens.len())
            .map(|i| format!("{ticket}-{i}"))
            .collect();
        if !self.flow.select(ticket, ids.clone()) {
            anyhow::bail!("Geen beeldscherm gevonden.")
        }
        for (screen, id) in screens.into_iter().zip(ids) {
            let options = cx.update(|cx| Overlay::options(&screen, cx));
            let (tx, label) = (self.tx.clone(), id.clone());
            let panel = cx
                .open_window(options, move |w, cx| {
                    cx.new(|cx| Overlay::new(screen, label, tx, w, cx))
                })
                .await;
            match panel {
                Ok(window) => {
                    self.overlays.push(window);
                    self.flow.ready(&id);
                }
                Err(e) => {
                    self.flow.cancel(&id);
                    self.close_overlays(cx);
                    return Err(e);
                }
            }
        }
        Ok(())
    }
    fn deliver(
        &self,
        ticket: &str,
        photo: Picture,
        cx: &mut AsyncApp,
    ) -> Option<(Picture, Option<PathBuf>)> {
        let prefs = cx.update(|cx| cx.global::<Services>().prefs.clone());
        let tr = prefs.tr();
        let history = prefs
            .keep_history
            .then(|| storage::history_path(&self.dir.join("history"), photo.scale));
        if let Some(path) = history.clone() {
            cx.update(|cx| {
                cx.global::<Services>()
                    .record(path, photo.clone(), Default::default(), true)
            });
        }
        let output = match prefs.after_capture {
            Action::Editor => return Some((photo, history)),
            Action::Save => storage::Output::File {
                path: prefs.folder().join(storage::filename(prefs.format)),
                automatic: true,
            },
            Action::Copy => storage::Output::Copy,
        };
        let tx = self.tx.clone();
        let ticket = ticket.to_owned();
        cx.background_executor()
            .spawn(async move {
                let status = match output {
                    storage::Output::Copy => tr("Gekopieerd", "Copied"),
                    storage::Output::File { .. } => tr("Opgeslagen", "Saved"),
                };
                let result = storage::write(&photo, &Default::default(), output).map(|_| status);
                let _ = tx.try_send(Event::Exported {
                    ticket,
                    photo,
                    history,
                    result,
                });
            })
            .detach();
        None
    }
    async fn handle(&mut self, event: Event, cx: &mut AsyncApp) -> anyhow::Result<()> {
        match event {
            Event::Check => self.start_check(false, cx)?,
            Event::Downloading(version) => {
                self.status(updates::Status::Downloading(version), cx)?
            }
            Event::Checked(result) => {
                let manual = std::mem::take(&mut self.manual_check);
                match result {
                    Ok(Some(update)) => {
                        let version = update.version.clone();
                        self.pending = Some(update);
                        self.status(updates::Status::Ready(version), cx)?;
                    }
                    Ok(None) => self.status(updates::Status::Current, cx)?,
                    Err(error) => {
                        self.status(updates::Status::Failed, cx)?;
                        if manual {
                            anyhow::bail!("Bijwerken mislukt. {error}");
                        }
                        eprintln!("Bijwerken mislukt. {error}");
                    }
                }
            }
            Event::Key(id, when) => {
                if let Some(kind) = self.tray.kind(id) {
                    self.start(kind, when, false, cx)?;
                }
            }
            Event::Menu(id, when) => self.menu(&id, when, cx).await?,
            Event::Expired(ticket) => {
                if self.flow.expire(&ticket) {
                    self.close_overlays(cx);
                    self.ready = Instant::now();
                    anyhow::bail!("Schermopname duurde te lang. Probeer het opnieuw.");
                }
            }
            Event::Captured(ticket, result) => {
                if !self.flow.working(&ticket) {
                    return Ok(());
                }
                let result = match result {
                    Ok(ResultImage::Screens(screens)) => self.select(&ticket, screens, cx).await,
                    Ok(ResultImage::Full(photo)) if self.kind == Kind::Text => {
                        // Keep the ticket until the text is on the clipboard.
                        let (tx, ticket) = (self.tx.clone(), ticket.clone());
                        let pixels = photo.rgba();
                        cx.background_executor()
                            .spawn(async move {
                                let result = ocr::copy(&pixels);
                                let _ = tx.try_send(Event::Read {
                                    ticket,
                                    photo,
                                    result,
                                });
                            })
                            .detach();
                        return Ok(());
                    }
                    Ok(ResultImage::Full(photo)) => {
                        // Automatic output keeps this ticket until the background
                        // write completes. Neither a late preview nor an old
                        // selection may appear on top of a subsequent capture.
                        let Some((photo, path)) = self.deliver(&ticket, photo, cx) else {
                            return Ok(());
                        };
                        open_editor(photo, path, true, true, self.previous_app, cx)
                            .await
                            .map(|_| ())
                    }
                    Err(e) => Err(anyhow::anyhow!(e)),
                };
                self.flow.finish(&ticket);
                self.ready = Instant::now();
                result?;
            }
            Event::Pick(id, pick) => {
                if let Some(ticket) = self.flow.submit(&id) {
                    self.close_overlays(cx);
                    self.work(ticket, cx, move || pick.capture().map(ResultImage::Full));
                }
            }
            Event::Cancel(id) => {
                if self.flow.cancel(&id) {
                    self.close_overlays(cx);
                    self.ready = Instant::now();
                }
            }
            Event::History(result) => {
                gallery::refresh(&self.dir.join("history"), cx)?;
                result.map_err(anyhow::Error::msg)?;
                cx.update(|cx| {
                    self.tray.menu(
                        &cx.global::<Services>().prefs,
                        &self.dir.join("history"),
                        &cx.global::<Services>().update,
                    )
                })?;
            }
            Event::Edit(photo, history) => {
                open_editor(photo, history, true, true, self.previous_app, cx).await?;
            }
            Event::Read {
                ticket,
                photo,
                result,
            } => {
                if !self.flow.finish(&ticket) {
                    return Ok(());
                }
                self.ready = Instant::now();
                let tr = cx.update(|cx| cx.global::<Services>().prefs.tr());
                let status = match result.map_err(anyhow::Error::msg)? {
                    0 => tr("Geen tekst gevonden", "No text found"),
                    _ => tr("Tekst gekopieerd", "Text copied"),
                };
                self.preview = Some(
                    preview::Preview::open(photo, None, status, self.tx.clone(), true, cx).await?,
                );
            }
            Event::Exported {
                ticket,
                photo,
                history,
                result,
            } => {
                if !self.flow.finish(&ticket) {
                    return Ok(());
                }
                match result {
                    Ok(status) => {
                        self.preview = Some(
                            preview::Preview::open(
                                photo,
                                history,
                                status,
                                self.tx.clone(),
                                true,
                                cx,
                            )
                            .await?,
                        )
                    }
                    Err(error) => {
                        open_editor(photo, history, true, true, self.previous_app, cx).await?;
                        anyhow::bail!(error);
                    }
                }
                self.ready = Instant::now();
            }
            Event::Folder(folder) => self.change(cx, |p| p.save_folder = Some(folder))?,
            Event::Shortcuts(keys) => {
                let old = cx.update(|cx| cx.global::<Services>().prefs.shortcuts.clone());
                self.tray.register(&keys, &old)?;
                if let Err(e) = self.change(cx, |p| p.shortcuts = keys) {
                    self.tray.register(&old, &old)?;
                    return Err(e);
                }
            }
            Event::Clear => cx.update(|cx| {
                if let Some(worker) = &cx.global::<Services>().history {
                    let _ = worker.try_send(History::Clear(self.dir.join("history")));
                }
            }),
        }
        Ok(())
    }
    fn change(&self, cx: &AsyncApp, update: impl FnOnce(&mut Preferences)) -> anyhow::Result<()> {
        cx.update_global::<Services, _>(|service, _| {
            let mut next = service.prefs.clone();
            update(&mut next);
            next.save(&self.dir)?;
            service.prefs = next;
            service.unavailable = self.tray.unavailable();
            self.tray
                .menu(&service.prefs, &self.dir.join("history"), &service.update)
        })
    }
    async fn menu(&mut self, id: &str, when: Instant, cx: &mut AsyncApp) -> anyhow::Result<()> {
        match id {
            "screen" => self.start(Kind::Fullscreen, when, true, cx)?,
            "area" => self.start(Kind::Area, when, true, cx)?,
            "window" => self.start(Kind::Window, when, true, cx)?,
            "text" if ocr::AVAILABLE => self.start(Kind::Text, when, true, cx)?,
            "timer/screen" | "timer/area" | "timer/window" => {
                if let Some(old) = self.countdown.take() {
                    let _ = old.update(cx, |_, w, _| w.remove_window());
                }
                let seconds = cx.update(|cx| cx.global::<Services>().prefs.timer);
                let target = match id {
                    "timer/screen" => "screen",
                    "timer/area" => "area",
                    _ => "window",
                };
                self.countdown =
                    Some(countdown::start(seconds, target, self.tx.clone(), true, cx).await?);
            }
            "edit" => self.change(cx, |p| p.after_capture = Action::Editor)?,
            "copy" => self.change(cx, |p| p.after_capture = Action::Copy)?,
            "save" => self.change(cx, |p| p.after_capture = Action::Save)?,
            "ask" => self.change(cx, |p| p.ask_where_to_save = !p.ask_where_to_save)?,
            "keep" => self.change(cx, |p| p.keep_history = !p.keep_history)?,
            "update" => self.start_check(true, cx)?,
            "install-update" if self.pending.is_some() => self.install_update(cx).await?,
            "login" => {
                let login = autostart()?;
                if login.is_enabled()? {
                    login.disable()?;
                } else {
                    login.enable()?;
                }
                let enabled = login.is_enabled()?;
                cx.update_global::<Services, _>(|service, _| service.at_login = enabled);
            }
            "settings" => settings::open(self.tx.clone(), cx).await?,
            #[cfg(target_os = "macos")]
            "screen-access" => screen_access::open(cx).await?,
            "desktop" => self.change(cx, |p| p.save_folder = None)?,
            "auto" => self.change(cx, |p| p.language = None)?,
            "en" | "nl" => self.change(cx, |p| p.language = Some(id.to_owned()))?,
            "system" => self.change(cx, |p| p.appearance = Appearance::System)?,
            "light" => self.change(cx, |p| p.appearance = Appearance::Light)?,
            "dark" => self.change(cx, |p| p.appearance = Appearance::Dark)?,
            _ if id.starts_with("format/") => {
                if let Some(format) = storage::Format::ALL.into_iter().find(|f| f.id() == id) {
                    self.change(cx, |p| p.format = format)?;
                }
            }
            _ if id.starts_with("delay/") => {
                if let Some(seconds) = id[6..].parse().ok().filter(|s| storage::TIMERS.contains(s))
                {
                    self.change(cx, |p| p.timer = seconds)?;
                }
            }
            "folder" => {
                let tx = self.tx.clone();
                cx.spawn(async move |_| {
                    if let Some(dir) = rfd::AsyncFileDialog::new().pick_folder().await {
                        let _ = tx.try_send(Event::Folder(dir.path().into()));
                    }
                })
                .detach();
            }
            "show" => cx.update(|cx| cx.open_with_system(&cx.global::<Services>().prefs.folder())),
            "gallery" => gallery::open(self.dir.join("history"), cx).await?,
            "all" => {
                let dir = self.dir.join("history");
                fs::create_dir_all(&dir)?;
                cx.update(|cx| cx.open_with_system(&dir));
            }
            "clear" => {
                let tr = cx.update(|cx| cx.global::<Services>().prefs.tr());
                let tx = self.tx.clone();
                cx.spawn(async move |_| {
                    let result = rfd::AsyncMessageDialog::new()
                        .set_title(tr("Geschiedenis wissen?","Clear history?"))
                        .set_description(
                            tr("Alle screenshots in je geschiedenis worden verwijderd. Elders opgeslagen bestanden blijven bewaard.","All screenshots in your history will be removed. Files saved elsewhere will be kept."),
                        )
                        .set_buttons(rfd::MessageButtons::OkCancel)
                        .show()
                        .await;
                    if result == rfd::MessageDialogResult::Ok {
                        let _ = tx.try_send(Event::Clear);
                    }
                })
                .detach();
            }
            "quit" => cx.update(|cx| cx.quit()),
            _ => {
                if let Some(name) = id.strip_prefix("recent/") {
                    let path = self.dir.join("history").join(name);
                    let file = path.clone();
                    let photo = cx
                        .background_executor()
                        .spawn(async move {
                            capture::Capture::from_png(
                                fs::read(&file).map_err(|e| e.to_string())?,
                                storage::capture_scale(&file),
                            )
                            .map(Picture::from)
                        })
                        .await
                        .map_err(anyhow::Error::msg)?;
                    open_editor(photo, Some(path), true, true, None, cx).await?;
                }
            }
        }
        Ok(())
    }
}

async fn test_mode(mode: String, cx: &mut AsyncApp) -> anyhow::Result<()> {
    let demo = mode == "--demo";
    let real = mode == "--benchmark-capture";
    if demo || mode == "--smoke" {
        let handle = open_editor(demo::picture(), None, demo, mode != "--smoke", None, cx).await?;
        if !demo {
            demo::exercise(handle, cx)?;
            settings::check_sample(cx).await?;
            #[cfg(target_os = "macos")]
            screen_access::check_sample(cx).await?;
            #[cfg(feature = "visual-test")]
            gallery::check_sample(cx).await?;
            #[cfg(feature = "visual-test")]
            {
                handle.update(cx, |_, w, _| w.resize(size(px(1100.), px(666.))))?;
                cx.background_executor()
                    .timer(Duration::from_millis(50))
                    .await;
                demo::snapshot(handle.into(), cx, "editor-light.png")?;
            }
            overlay::check_sample(cx).await?;
            preview::check_sample(cx).await?;
            countdown::check_sample(cx).await?;
            println!("GPUI smoke test OK");
            cx.update(|cx| cx.quit());
        }
        return Ok(());
    }
    if real && !capture::permission::granted() {
        anyhow::bail!("Geen schermopnametoegang")
    }
    let mut refs = vec![];
    for iteration in 1..=6 {
        let raw = (!real).then(|| demo::sample(3840, 2160));
        let start = Instant::now();
        let cursor = overlay::cursor();
        let photo = cx
            .background_executor()
            .spawn(async move {
                raw.map_or_else(|| pixels::fullscreen(cursor), |p| Ok(Picture::from(p)))
            })
            .await
            .map_err(anyhow::Error::msg)?;
        let captured = start.elapsed();
        let dimensions = (photo.width, photo.height);
        refs.push(std::sync::Arc::downgrade(&photo.image));
        let handle = open_editor(photo, None, false, false, None, cx).await?;
        println!(
            "{iteration}  {}×{}  pixels={captured:.2?}  first_draw={:.2?}",
            dimensions.0,
            dimensions.1,
            start.elapsed()
        );
        handle.update(cx, |_, w, _| w.remove_window())?;
        cx.background_executor()
            .timer(Duration::from_millis(100))
            .await;
    }
    anyhow::ensure!(
        refs.iter().all(|w| w.strong_count() == 0),
        "Screenshot still retained"
    );
    println!("closed");
    cx.background_executor().timer(Duration::from_secs(3)).await;
    cx.update(|cx| cx.quit());
    Ok(())
}

fn main() {
    #[cfg(target_os = "macos")]
    {
        use libmimalloc_sys as _;
        extern "C" {
            fn capture_configure_memory();
        }
        // Configure the Rust allocator once before starting the GPUI event loop.
        unsafe {
            capture_configure_memory();
        }
    }
    let mode = std::env::args().nth(1).unwrap_or_default();
    let platform = gpui_platform::current_platform(false);
    platform.set_activation_policy(ActivationPolicy::Accessory);
    let quit = if mode == "--demo" {
        QuitMode::LastWindowClosed
    } else {
        QuitMode::Explicit
    };
    Application::with_platform(platform)
        .with_quit_mode(quit)
        .run(move |cx| {
            if let Err(e) = cx.text_system().add_fonts(vec![
                std::borrow::Cow::Borrowed(include_bytes!(
                    "../../../even-native/assets/fonts/Inter-Regular.ttf"
                )),
                std::borrow::Cow::Borrowed(include_bytes!(
                    "../../../even-native/assets/fonts/Inter-Bold.ttf"
                )),
            ]) {
                eprintln!("Inter laden mislukt: {e}");
            }

            if matches!(
                mode.as_str(),
                "--demo" | "--benchmark" | "--benchmark-capture" | "--smoke"
            ) {
                cx.set_global(Services {
                    update: updates::Status::Idle,
                    at_login: false,
                    unavailable: [false; 3],
                    commands: None,
                    prefs: Preferences::default(),
                    history: None,
                });
                cx.spawn(async move |cx| {
                    if let Err(e) = test_mode(mode, cx).await {
                        eprintln!("{e}");
                        std::process::exit(1);
                    }
                })
                .detach();
            } else if let Err(e) = Controller::init(cx) {
                eprintln!("{e}");
                cx.spawn(async move |cx| {
                    rfd::AsyncMessageDialog::new()
                        .set_title("Even vastleggen")
                        .set_description(e.to_string())
                        .show()
                        .await;
                    cx.update(|cx| cx.quit());
                })
                .detach();
            }
        });
}
#[cfg(target_os = "macos")]
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;
