use crate::{
    capture::{self, WindowInfo},
    pixels::{Picture, Pt, Region},
    Event, Kind,
};
use async_channel::Sender;
use gpui::{prelude::*, *};
use std::sync::Arc;

pub fn cursor() -> (f64, f64) {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn capture_cursor(x: *mut f64, y: *mut f64);
        }
        let mut point = (0., 0.);
        // AppKit is accessed only from the GPUI foreground event loop.
        unsafe {
            capture_cursor(&mut point.0, &mut point.1);
        }
        point
    }
    #[cfg(target_os = "windows")]
    {
        let mut point = windows_sys::Win32::Foundation::POINT::default();
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut point);
        }
        (point.x as f64, point.y as f64)
    }
}

pub struct Screen {
    pub id: u32,
    pub photo: Picture,
    pub active: bool,
    pub frame: Region,
    windows: Option<Arc<Vec<WindowInfo>>>,
}

pub fn freeze(kind: Kind, cursor: (f64, f64)) -> Result<Vec<Screen>, String> {
    let windows = (kind == Kind::Window).then(|| Arc::new(capture::list_windows()));
    let mut screens = Vec::new();
    for m in xcap::Monitor::all().map_err(|e| e.to_string())? {
        let (Ok(id), Ok(x), Ok(y), Ok(w), Ok(h)) = (m.id(), m.x(), m.y(), m.width(), m.height())
        else {
            continue;
        };
        let frame = Region::between(
            Pt::new(x as f32, y as f32),
            Pt::new(x as f32 + w as f32, y as f32 + h as f32),
        );
        let active = frame.contains(Pt::new(cursor.0 as f32, cursor.1 as f32));
        let Ok(photo) = crate::pixels::monitor(&m) else {
            continue;
        };
        screens.push(Screen {
            id,
            photo,
            frame,
            active,
            windows: windows.clone(),
        });
    }
    if screens.is_empty() {
        return Err("Geen beeldscherm kon worden vastgelegd".into());
    }
    screens.sort_by_key(|s| s.active);
    screens.last_mut().unwrap().active = true;
    Ok(screens)
}

pub enum Pick {
    Region(Picture, Region),
    #[cfg(windows)]
    Window(u32),
}
impl Pick {
    pub fn capture(self) -> Result<Picture, String> {
        match self {
            Pick::Region(photo, r) => photo.crop(r),
            #[cfg(windows)]
            Pick::Window(id) => capture::window(id).map(Picture::from),
        }
    }
}

pub struct Overlay {
    screen: Screen,
    start: Option<Pt>,
    pointer: Pt,
    focus: FocusHandle,
    id: String,
    tx: Sender<Event>,
}
impl Overlay {
    pub fn options(screen: &Screen, cx: &App) -> WindowOptions {
        let display = cx
            .displays()
            .into_iter()
            .find(|d| u64::from(d.id()) as u32 == screen.id);
        let bounds = display.as_ref().map(|d| d.bounds()).unwrap_or_else(|| {
            Bounds::new(
                point(px(screen.frame.a.x), px(screen.frame.a.y)),
                size(px(screen.frame.width()), px(screen.frame.height())),
            )
        });
        WindowOptions {
            display_id: display.map(|d| d.id()),
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            focus: screen.active,
            kind: WindowKind::PopUp,
            titlebar: None,
            is_resizable: false,
            is_minimizable: false,
            is_movable: false,
            ..Default::default()
        }
    }
    pub fn new(
        screen: Screen,
        id: String,
        tx: Sender<Event>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        #[cfg(target_os = "macos")]
        {
            use raw_window_handle::{HasWindowHandle, RawWindowHandle};
            extern "C" {
                fn capture_overlay(view: *mut std::ffi::c_void, display: u32, active: bool);
            }
            if let Ok(handle) = HasWindowHandle::window_handle(w) {
                if let RawWindowHandle::AppKit(raw) = handle.as_raw() {
                    // GPUI owns the NSView for the entire duration of this call.
                    unsafe {
                        capture_overlay(raw.ns_view.as_ptr(), screen.id, screen.active);
                    }
                }
            }
        }
        let focus = cx.focus_handle();
        focus.focus(w, cx);
        cx.on_release(|s, cx| {
            cx.drop_image(s.screen.photo.image.clone(), None);
            s.cancel();
        })
        .detach();
        let pointer = pt(w.mouse_position());
        Self {
            screen,
            start: None,
            pointer,
            focus,
            id,
            tx,
        }
    }
    fn cancel(&self) {
        let _ = self.tx.try_send(Event::Cancel(self.id.clone()));
    }
    fn hit(&self, p: Pt, size: Size<Pixels>) -> Option<(&WindowInfo, Region)> {
        let frame = self.screen.frame;
        let width = f32::from(size.width);
        let height = f32::from(size.height);
        let local = |x: f64, y: f64| {
            Pt::new(
                (x as f32 - frame.a.x) * width / frame.width(),
                (y as f32 - frame.a.y) * height / frame.height(),
            )
        };
        self.screen.windows.as_ref()?.iter().find_map(|win| {
            let r = Region::between(
                local(win.x, win.y),
                local(win.x + win.width, win.y + win.height),
            );
            if !r.contains(p) {
                return None;
            }
            Some((
                win,
                Region::between(
                    Pt::new(r.a.x.max(0.), r.a.y.max(0.)),
                    Pt::new(r.b.x.min(width), r.b.y.min(height)),
                ),
            ))
        })
    }
    fn image_region(&self, r: Region, size: Size<Pixels>) -> Region {
        let map = |p: Pt| {
            Pt::new(
                p.x * self.screen.photo.width as f32 / f32::from(size.width),
                p.y * self.screen.photo.height as f32 / f32::from(size.height),
            )
        };
        Region::between(map(r.a), map(r.b))
    }
    fn submit(&mut self, point: Pt, w: &mut Window, cx: &mut Context<Self>) {
        let size = w.viewport_size();
        let pick = if self.screen.windows.is_some() {
            let Some((_win, _region)) = self.hit(point, size) else {
                return;
            };
            #[cfg(windows)]
            {
                Pick::Window(_win.id)
            }
            #[cfg(target_os = "macos")]
            {
                Pick::Region(self.screen.photo.clone(), self.image_region(_region, size))
            }
        } else {
            let Some(start) = self.start.take() else {
                return;
            };
            let region = Region::between(start, point);
            if region.width() < 2. || region.height() < 2. {
                cx.notify();
                return;
            }
            Pick::Region(self.screen.photo.clone(), self.image_region(region, size))
        };
        let _ = self.tx.try_send(Event::Pick(self.id.clone(), pick));
    }
}
fn pt(p: Point<Pixels>) -> Pt {
    Pt::new(p.x.into(), p.y.into())
}
fn block(x: f32, y: f32, w: f32, h: f32, color: u32) -> Div {
    div()
        .absolute()
        .left(px(x))
        .top(px(y))
        .w(px(w.max(0.)))
        .h(px(h.max(0.)))
        .bg(rgba(color))
}
impl Render for Overlay {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let tr = cx.global::<crate::Services>().prefs.tr();
        let size = w.viewport_size();
        let (width, height) = (f32::from(size.width), f32::from(size.height));
        let p = self.pointer;
        let hit = self.hit(p, size);
        let region = hit
            .map(|(_, r)| r)
            .or_else(|| self.start.map(|a| Region::between(a, p)));
        let mode = self.screen.windows.is_some();
        let mut root = div()
            .size_full()
            .relative()
            .track_focus(&self.focus)
            .overflow_hidden()
            .cursor(if mode {
                CursorStyle::PointingHand
            } else {
                CursorStyle::Crosshair
            })
            .on_key_down(cx.listener(|s, e: &KeyDownEvent, _, _| {
                if e.keystroke.key == "escape" {
                    s.cancel();
                }
            }))
            .on_mouse_down(MouseButton::Right, cx.listener(|s, _, _, _| s.cancel()))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|s, e: &MouseDownEvent, _, cx| {
                    if s.screen.windows.is_none() {
                        s.start = Some(pt(e.position));
                        s.pointer = pt(e.position);
                        cx.notify();
                    }
                }),
            )
            .on_mouse_move(cx.listener(|s, e: &MouseMoveEvent, _, cx| {
                s.pointer = pt(e.position);
                cx.notify();
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|s, e: &MouseUpEvent, w, cx| s.submit(pt(e.position), w, cx)),
            )
            .child(
                img(self.screen.photo.image.clone())
                    .object_fit(ObjectFit::Fill)
                    .absolute()
                    .size_full(),
            );
        let shade = 0x10121b68;
        let mut label = if mode {
            tr("Klik op een venster", "Click a window").to_string()
        } else {
            tr("Sleep om een gebied te kiezen", "Drag to select an area").to_string()
        };
        if let Some(r) = region {
            let (a, b) = (r.a, r.b);
            root = root
                .child(block(0., 0., width, a.y, shade))
                .child(block(0., b.y, width, height - b.y, shade))
                .child(block(0., a.y, a.x, r.height(), shade))
                .child(block(b.x, a.y, width - b.x, r.height(), shade))
                .child(
                    block(
                        a.x,
                        a.y,
                        r.width(),
                        r.height(),
                        if mode { 0xf77a241a } else { 0 },
                    )
                    .border_2()
                    .border_color(rgb(0xff8234)),
                );
            let physical = self.image_region(r, size);
            label = format!("{:.0} × {:.0} px", physical.width(), physical.height());
            if let Some((info, _)) = hit {
                label = format!("{}  ·  {}", info.app, label);
            }
        } else {
            root = root.child(block(0., 0., width, height, shade));
            if !mode {
                root = root
                    .child(block(p.x, 0., 1., height, 0xffffff88))
                    .child(block(0., p.y, width, 1., 0xffffff88));
            }
        }
        if p.x >= 0. && p.y >= 0. && p.x <= width && p.y <= height {
            root = root.child(
                div()
                    .absolute()
                    .left(px((p.x + 16.).min(width - 290.).max(0.)))
                    .top(px(if p.y > height - 64. {
                        p.y - 48.
                    } else {
                        p.y + 20.
                    }))
                    .bg(rgba(0x171719ed))
                    .text_color(rgb(0xffffff))
                    .text_size(px(13.))
                    .rounded(px(8.))
                    .py(px(7.))
                    .px(px(12.))
                    .child(label),
            );
        }
        root
    }
}

// Exercise selection and coordinate conversion in a hidden native panel.
pub async fn check_sample(cx: &mut AsyncApp) -> anyhow::Result<()> {
    let (id, frame) = cx.update(|cx| {
        let display = cx.primary_display().unwrap();
        let size = display.bounds().size;
        (
            u64::from(display.id()) as u32,
            Region::between(
                Pt::default(),
                Pt::new(size.width.into(), size.height.into()),
            ),
        )
    });
    let screen = Screen {
        id,
        active: false,
        frame,
        windows: None,
        photo: crate::demo::picture(),
    };
    let mut options = cx.update(|cx| Overlay::options(&screen, cx));
    options.show = false;
    let (tx, rx) = async_channel::unbounded();
    let panel = cx
        .open_window(options, move |w, cx| {
            cx.new(|cx| Overlay::new(screen, "test".into(), tx, w, cx))
        })
        .await?;
    let (width, height) = panel.update(cx, |_, w, _| {
        (
            f32::from(w.viewport_size().width),
            f32::from(w.viewport_size().height),
        )
    })?;
    crate::demo::drag(
        panel.into(),
        cx,
        (width * 0.75, height * 0.75),
        (width * 0.25, height * 0.25),
    )?;
    let Ok(Event::Pick(_, selection)) = rx.try_recv() else {
        anyhow::bail!("No selection from GPUI")
    };
    let crop = selection.capture().map_err(anyhow::Error::msg)?;
    anyhow::ensure!((crop.width, crop.height) == (960, 540));
    panel.update(cx, |_, w, _| w.remove_window())?;
    Ok(())
}
