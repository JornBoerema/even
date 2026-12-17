use crate::{
    drawing::{self, Backdrop, Document, Edits, Mark, Tool, TOOLS},
    pixels::{self, Picture, Pt, Region},
    storage::{self, Output},
    theme::{Theme, TOP},
    Services,
};
use gpui::{prelude::*, *};
use std::{path::PathBuf, sync::Arc, time::Duration};

mod geometry;
mod text;
mod toolbar;
pub use geometry::{min_size, window_size};
use geometry::{Handle, Layout};
use text::TextEdit;
use toolbar::COLORS;

enum Gesture {
    Draw { minimum: f32 },
    Move { start: Pt },
    Resize { start: Pt, handle: Handle },
}
struct Draft {
    mark: Mark,
    original: Option<usize>,
    gesture: Gesture,
}
#[derive(Clone, Copy)]
enum CropGesture {
    Draw {
        start: Pt,
    },
    Move {
        start: Pt,
        from: Region,
    },
    Resize {
        start: Pt,
        from: Region,
        handle: Handle,
    },
}
/// The crop frame while the crop tool is active. The document only changes
/// when the frame is applied, so one undo step reverts the whole crop.
struct Crop {
    region: Region,
    gesture: Option<CropGesture>,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Menu {
    Style,
    Backdrop,
}
struct Layer {
    mark: Arc<Mark>,
    image: Arc<RenderImage>,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}
impl Layer {
    fn new(mark: Arc<Mark>, photo: &Picture) -> Option<Self> {
        let (x, y, img) = mark.raster(photo)?;
        Some(Self {
            mark,
            x,
            y,
            w: img.width(),
            h: img.height(),
            image: pixels::render(img),
        })
    }
    fn element(&self, scale: f32) -> impl IntoElement {
        img(self.image.clone())
            .object_fit(ObjectFit::Fill)
            .absolute()
            .left(px(self.x as f32 * scale))
            .top(px(self.y as f32 * scale))
            .w(px(self.w as f32 * scale))
            .h(px(self.h as f32 * scale))
    }
}
pub struct Editor {
    focus: FocusHandle,
    photo: Picture,
    history: Option<PathBuf>,
    doc: Document,
    layers: Vec<Layer>,
    draft: Option<Draft>,
    draft_layer: Option<Layer>,
    text: Option<TextEdit>,
    selected: Option<usize>,
    tool: Tool,
    color: u32,
    weight: f32,
    crop: Option<Crop>,
    /// The cropped part of the photo, so rounded corners follow the crop.
    view: Option<(Region, Picture)>,
    last_backdrop: Backdrop,
    menu: Option<Menu>,
    menu_row: Option<usize>,
    message: Option<String>,
    toast_timer: Option<Task<()>>,
    pub(super) previous_app: Option<i32>,
    busy: bool,
    dirty: bool,
}

impl Editor {
    pub fn new(
        photo: Picture,
        history: Option<PathBuf>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        cx.observe_global::<Services>(|_, cx| cx.notify()).detach();
        cx.on_release(|s, cx| {
            cx.drop_image(s.photo.image.clone(), None);
            if let Some((_, view)) = s.view.take() {
                cx.drop_image(view.image, None);
            }
            for layer in s.layers.drain(..).chain(s.draft_layer.take()) {
                cx.drop_image(layer.image, None);
            }
        })
        .detach();
        cx.observe_window_activation(window, |s, w, cx| {
            if !w.is_window_active() && (s.menu.is_some() || s.text.is_some()) {
                s.finish();
                s.menu = None;
                cx.notify();
            }
        })
        .detach();
        Self {
            focus,
            photo,
            history,
            doc: Document::default(),
            layers: vec![],
            draft: None,
            draft_layer: None,
            text: None,
            selected: None,
            tool: Tool::Arrow,
            color: COLORS[0],
            weight: 3.5,
            crop: None,
            view: None,
            last_backdrop: Backdrop::default(),
            menu: None,
            menu_row: None,
            message: None,
            toast_timer: None,
            previous_app: None,
            busy: false,
            dirty: false,
        }
    }

    fn stroke(&self) -> f32 {
        self.weight * (self.photo.width.max(self.photo.height) as f32 / 1000.).max(1.)
    }
    fn full(&self) -> Region {
        Region::between(
            Pt::default(),
            Pt::new(self.photo.width as f32, self.photo.height as f32),
        )
    }
    /// While cropping the whole photo shows, without a backdrop.
    fn layout(&self, viewport: Size<Pixels>) -> Layout {
        if self.crop.is_some() {
            return Layout::new(viewport, &self.photo);
        }
        let area = self.doc.now.area(&self.photo);
        let pad = self
            .doc
            .now
            .backdrop
            .map_or(0., |b| b.padding(area.width(), area.height()));
        Layout::framed(viewport, area, pad)
    }
    fn clamp(&self, p: Pt) -> Pt {
        Pt::new(
            p.x.clamp(0., self.photo.width as f32),
            p.y.clamp(0., self.photo.height as f32),
        )
    }
    fn enter_crop(&mut self) {
        self.selected = None;
        self.crop = Some(Crop {
            region: self.doc.now.area(&self.photo),
            gesture: None,
        });
    }
    fn apply_crop(&mut self) {
        if let Some(c) = self.crop.take() {
            let crop = drawing::crop_region(c.region, &self.photo);
            self.doc.apply(Edits {
                crop,
                ..self.doc.now.clone()
            });
            self.dirty = true;
        }
    }
    fn begin_crop(&mut self, p: Pt) {
        let full = self.full();
        let Some(c) = &mut self.crop else { return };
        let p = Pt::new(p.x.clamp(0., full.b.x), p.y.clamp(0., full.b.y));
        c.gesture = Some(if c.region != full && c.region.contains(p) {
            CropGesture::Move {
                start: p,
                from: c.region,
            }
        } else {
            CropGesture::Draw { start: p }
        });
    }
    fn resize_crop(&mut self, handle: Handle, start: Pt, cx: &mut Context<Self>) {
        if let Some(c) = self.crop.as_mut().filter(|_| !self.busy) {
            c.gesture = Some(CropGesture::Resize {
                start,
                from: c.region,
                handle,
            });
            cx.notify();
        }
    }
    fn drag_crop(&mut self, p: Pt) -> bool {
        let (w, h) = (self.photo.width as f32, self.photo.height as f32);
        let q = self.clamp(p);
        let Some(c) = &mut self.crop else {
            return false;
        };
        let Some(gesture) = c.gesture else {
            return false;
        };
        c.region = match gesture {
            CropGesture::Draw { start } => Region::between(start, q),
            CropGesture::Move { start, from } => {
                let dx = (p.x - start.x).clamp(-from.a.x, w - from.b.x);
                let dy = (p.y - start.y).clamp(-from.a.y, h - from.b.y);
                Region::between(
                    Pt::new(from.a.x + dx, from.a.y + dy),
                    Pt::new(from.b.x + dx, from.b.y + dy),
                )
            }
            CropGesture::Resize {
                start,
                from,
                handle,
            } => {
                let [a, b] = handle.resize(from, p.x - start.x, p.y - start.y);
                Region::between(
                    Pt::new(a.x.max(0.), a.y.max(0.)),
                    Pt::new(b.x.min(w), b.y.min(h)),
                )
            }
        };
        true
    }
    fn end_crop(&mut self) {
        let full = self.full();
        if let Some(c) = &mut self.crop {
            if c.gesture.take().is_some() && (c.region.width() < 4. || c.region.height() < 4.) {
                c.region = full;
            }
        }
    }
    fn set_backdrop(&mut self, backdrop: Option<Backdrop>) {
        if let Some(b) = backdrop {
            self.last_backdrop = b;
        }
        self.doc.apply(Edits {
            backdrop,
            ..self.doc.now.clone()
        });
        self.dirty = true;
    }
    fn read_text(&mut self, cx: &mut Context<Self>) {
        let tr = cx.global::<Services>().prefs.tr();
        let photo = self.photo.clone();
        let edits = Edits {
            backdrop: None,
            ..self.doc.now.clone()
        };
        self.busy = true;
        self.toast_timer = None;
        self.message = Some(tr("Tekst herkennen…", "Reading text…").into());
        cx.notify();
        cx.spawn(async move |view, cx| {
            let result = cx
                .background_executor()
                .spawn(async move { crate::ocr::copy(&drawing::export(&photo, &edits)) })
                .await;
            let _ = view.update(cx, |s, cx| {
                s.busy = false;
                let message = match result {
                    Ok(0) => tr("Geen tekst gevonden", "No text found").into(),
                    Ok(1) => tr("Tekst gekopieerd (1 regel)", "Text copied (1 line)").into(),
                    Ok(n) => format!(
                        "{} ({n} {})",
                        tr("Tekst gekopieerd", "Text copied"),
                        tr("regels", "lines")
                    ),
                    Err(e) => e,
                };
                s.notify(message, cx);
            });
        })
        .detach();
    }
    fn begin(
        &mut self,
        layout: Layout,
        ev: &MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy {
            return;
        }
        let p = layout.at(ev.position);
        if self.crop.is_some() {
            self.begin_crop(p);
            cx.notify();
            return;
        }
        if let Some(text) = &mut self.text {
            if text.click(p, ev, layout.scale) {
                window.notify_text_selection_changed(&self.focus);
                cx.notify();
                return;
            }
            self.finish();
            cx.notify();
            return;
        }
        self.message = None;
        self.selected = None;
        self.dirty = true;
        cx.notify();
        let area = self.doc.now.area(&self.photo);
        let visible = p.x >= area.a.x && p.x < area.b.x && p.y >= area.a.y && p.y < area.b.y;
        if self.tool == Tool::Select {
            self.selected = self
                .doc
                .now
                .marks
                .iter()
                .rposition(|m| m.hit(p, 2. / layout.scale));
            if let Some(i) = self.selected {
                let mark = (*self.doc.now.marks[i]).clone();
                if ev.click_count == 2 && mark.tool == Tool::Text {
                    self.text = Some(TextEdit::new(mark, Some(i)));
                } else {
                    self.draft = Some(Draft {
                        mark,
                        original: Some(i),
                        gesture: Gesture::Move { start: p },
                    });
                }
            }
        } else if visible {
            let mut mark = Mark::new(self.tool, p, self.color, self.stroke());
            match self.tool {
                Tool::Text => self.text = Some(TextEdit::new(mark, None)),
                Tool::Step => {
                    mark.text = self.doc.next_step().to_string();
                    let mut next = self.doc.now.marks.clone();
                    next.push(Arc::new(mark));
                    self.doc.commit(next);
                }
                _ => {
                    self.draft = Some(Draft {
                        mark,
                        original: None,
                        gesture: Gesture::Draw {
                            minimum: 3. / layout.scale,
                        },
                    })
                }
            }
        }
    }
    fn resize(&mut self, handle: Handle, start: Pt, cx: &mut Context<Self>) {
        if let Some(i) = self.selected.filter(|_| !self.busy) {
            self.draft = Some(Draft {
                mark: (*self.doc.now.marks[i]).clone(),
                original: Some(i),
                gesture: Gesture::Resize { start, handle },
            });
            self.dirty = true;
            cx.notify();
        }
    }
    fn drag(&mut self, p: Pt, shift: bool, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        if self.drag_crop(p) {
            cx.notify();
            return;
        }
        if let Some(text) = &mut self.text {
            text.drag(p);
            cx.notify();
            return;
        }
        if let Some(d) = self.draft.as_mut() {
            match d.gesture {
                Gesture::Move { start } => {
                    let source = &self.doc.now.marks[d.original.unwrap()];
                    let bounds = source.bounds();
                    let dx = (p.x - start.x)
                        .clamp(-bounds.b.x + 1., self.photo.width as f32 - bounds.a.x - 1.);
                    let dy = (p.y - start.y)
                        .clamp(-bounds.b.y + 1., self.photo.height as f32 - bounds.a.y - 1.);
                    for (to, from) in d.mark.points.iter_mut().zip(&source.points) {
                        *to = Pt::new(from.x + dx, from.y + dy);
                    }
                }
                Gesture::Resize { handle, start } => {
                    let source = &self.doc.now.marks[d.original.unwrap()];
                    let r = source.frame();
                    d.mark
                        .points
                        .copy_from_slice(&handle.resize(r, p.x - start.x, p.y - start.y));
                }
                Gesture::Draw { .. } => d.mark.drag(p, shift),
            }
            self.dirty = true;
            cx.notify();
        }
    }
    fn finish(&mut self) {
        if let Some(text) = self.text.take() {
            let mut mark = text.mark;
            mark.text = mark.text.trim().to_owned();
            let mut next = self.doc.now.marks.clone();
            match (text.original, mark.text.is_empty()) {
                (Some(i), true) => {
                    next.remove(i);
                    self.selected = None;
                }
                (Some(i), false) => next[i] = Arc::new(mark),
                (None, false) => next.push(Arc::new(mark)),
                (None, true) => {}
            }
            self.doc.commit(next);
            self.dirty = true;
        }
        if let Some(d) = self.draft.take() {
            self.dirty = true;
            if let Gesture::Draw { minimum } = d.gesture {
                if !d.mark.valid(minimum) {
                    return;
                }
            }
            let mut next = self.doc.now.marks.clone();
            if let Some(i) = d.original {
                next[i] = Arc::new(d.mark)
            } else {
                next.push(Arc::new(d.mark))
            }
            self.doc.commit(next);
        }
    }

    fn style(&mut self, change_color: bool) {
        if let Some(i) = self.selected {
            let mut next = self.doc.now.marks.clone();
            let mark = Arc::make_mut(&mut next[i]);
            if change_color {
                mark.color = self.color;
            } else {
                mark.weight = self.stroke();
            }
            self.doc.commit(next);
            self.dirty = true;
        }
    }
    fn notify(&mut self, message: String, cx: &mut Context<Self>) {
        self.message = Some(message);
        self.toast_timer = Some(cx.spawn(async move |view, cx| {
            cx.background_executor().timer(Duration::from_secs(4)).await;
            let _ = view.update(cx, |s, cx| {
                s.message = None;
                cx.notify();
            });
        }));
        cx.notify();
    }
    fn output(&mut self, copy: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.finish();
        self.apply_crop();
        let prefs = cx.global::<Services>().prefs.clone();
        let tr = prefs.tr();
        let photo = self.photo.clone();
        let edits = self.doc.now.clone();
        let history = self.history.clone();
        let format = prefs.format;
        self.busy = true;
        self.message = None;
        cx.notify();
        let dialog = (!copy && prefs.ask_where_to_save).then(|| {
            format
                .dialog()
                .set_directory(prefs.folder())
                .set_parent(window)
        });
        cx.spawn(async move |view, cx| {
            let output = if copy {
                Output::Copy
            } else if let Some(dialog) = dialog {
                let Some(file) = dialog.save_file().await else {
                    let _ = view.update(cx, |s, cx| {
                        s.busy = false;
                        cx.notify();
                    });
                    return;
                };
                Output::chosen(file.path(), format)
            } else {
                Output::File {
                    path: prefs.folder().join(storage::filename(format)),
                    automatic: true,
                }
            };
            let work = cx.background_executor().spawn(async move {
                let result = storage::write(&photo, &edits, output);
                (result, photo, edits)
            });
            let (result, photo, edits) = work.await;
            if result.is_ok() {
                if let Some(path) = history {
                    cx.update_global::<Services, _>(|service, _| {
                        service.record(path, photo, edits, false)
                    });
                }
            }
            let _ = view.update_in(cx, |s, window, cx| {
                s.busy = false;
                match result {
                    Ok(_) if copy => {
                        #[cfg(target_os = "macos")]
                        if let Some(pid) = s.previous_app.filter(|_| window.is_window_active()) {
                            unsafe extern "C" {
                                fn capture_restore_focus(pid: i32);
                            }
                            unsafe { capture_restore_focus(pid) };
                        }
                        window.remove_window();
                    }
                    Ok(Some(path)) => s.notify(
                        format!("{} {}", tr("Opgeslagen in", "Saved to"), path.display()),
                        cx,
                    ),
                    Ok(None) => {}
                    Err(e) => s.notify(
                        format!("{} {e}", tr("Er ging iets mis.", "Something went wrong.")),
                        cx,
                    ),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn action(&mut self, key: &str, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let cropping = self.crop.is_some();
        self.finish();
        self.apply_crop();
        self.message = None;
        let menu = match key {
            "style" => Some(Menu::Style),
            "backdrop" => Some(Menu::Backdrop),
            _ => None,
        };
        let current = self.menu;
        self.menu = menu.filter(|m| current != Some(*m));
        self.menu_row = None;
        match key {
            "save" | "copy" => self.output(key == "copy", w, cx),
            // C again leaves the crop tool, keeping the frame.
            "c" if !cropping => self.enter_crop(),
            "ocr" if crate::ocr::AVAILABLE => self.read_text(cx),
            "undo" | "redo" => {
                self.selected = None;
                if key == "undo" {
                    self.doc.undo();
                } else {
                    self.doc.redo();
                }
                self.dirty = true;
            }
            "delete" => {
                if let Some(i) = self.selected.take() {
                    let mut next = self.doc.now.marks.clone();
                    next.remove(i);
                    self.doc.commit(next);
                    self.dirty = true;
                }
            }
            _ => {
                if let Some((tool, _, _, _)) = TOOLS.iter().find(|t| t.1 == key) {
                    if *tool != Tool::Select {
                        self.selected = None;
                    }
                    self.tool = *tool;
                }
            }
        }
        cx.notify();
    }
    fn key(&mut self, ev: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        let k = &ev.keystroke;
        let key = k.key.as_str();
        let cmd = if cfg!(target_os = "macos") {
            k.modifiers.platform
        } else {
            k.modifiers.control
        };
        if self.busy {
            return;
        }
        if self.menu.is_some() {
            self.menu_key(key, cx);
            cx.stop_propagation();
            return;
        }
        if self.text.is_some() {
            self.text_key(k, cmd, w, cx);
            return;
        }
        if self.crop.is_some() && !cmd {
            match key {
                "enter" | "return" => self.action("c", w, cx),
                "escape" => {
                    self.crop = None;
                    cx.notify();
                }
                "backspace" | "delete" => {
                    let full = self.full();
                    if let Some(c) = &mut self.crop {
                        c.region = full;
                    }
                    cx.notify();
                }
                _ => {}
            }
            if matches!(key, "enter" | "return" | "escape" | "backspace" | "delete") {
                cx.stop_propagation();
                return;
            }
        }
        if key == "escape" {
            if self.draft.take().is_some() || self.selected.is_some() {
                self.selected = None;
                self.dirty = true;
                cx.notify();
            } else {
                w.remove_window();
            }
        } else if cmd {
            match key {
                "c" if k.modifiers.shift && !ev.is_held => self.action("ocr", w, cx),
                "c" if !ev.is_held => self.action("copy", w, cx),
                "s" if !ev.is_held => self.action("save", w, cx),
                "w" => w.remove_window(),
                "," if !ev.is_held => cx.global::<Services>().open_settings(),
                "z" if !k.modifiers.shift => self.action("undo", w, cx),
                "z" | "y" => self.action("redo", w, cx),
                _ => return,
            }
        } else {
            match key {
                "backspace" | "delete" => self.action("delete", w, cx),
                "c" if !k.modifiers.alt => self.action("c", w, cx),
                _ if !k.modifiers.alt && TOOLS.iter().any(|t| t.1.eq_ignore_ascii_case(key)) => {
                    self.action(&key.to_ascii_lowercase(), w, cx)
                }
                _ => return,
            }
        }
        cx.stop_propagation();
    }
    // Only the active annotation changes while dragging. Never re-upload the
    // screenshot or retain GPU textures in the undo stack.
    fn refresh_layers(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.dirty {
            return;
        }
        self.dirty = false;
        let mut old = std::mem::take(&mut self.layers);
        for mark in &self.doc.now.marks {
            if let Some(i) = old.iter().position(|l| Arc::ptr_eq(&l.mark, mark)) {
                self.layers.push(old.swap_remove(i));
            } else if let Some(layer) = Layer::new(mark.clone(), &self.photo) {
                self.layers.push(layer);
            }
        }
        for layer in old.into_iter().chain(self.draft_layer.take()) {
            cx.drop_image(layer.image, Some(window));
        }
        if let Some(d) = &self.draft {
            self.draft_layer = Layer::new(Arc::new(d.mark.clone()), &self.photo);
        }
    }
    fn refresh_view(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let crop = self.doc.now.crop;
        if self.view.as_ref().map(|v| v.0) == crop {
            return;
        }
        if let Some((_, old)) = self.view.take() {
            cx.drop_image(old.image, Some(window));
        }
        if let Some(region) = crop {
            if let Ok(picture) = self.photo.crop(region) {
                self.view = Some((region, picture));
            }
        }
    }
    /// The dimmed surroundings, the frame and its grips while cropping.
    fn crop_frame(&self, layout: Layout, cx: &mut Context<Self>) -> Option<Div> {
        let r = self.crop.as_ref()?.region;
        let s = layout.scale;
        let (w, h) = (self.photo.width as f32 * s, self.photo.height as f32 * s);
        let shade = |x: f32, y: f32, width: f32, height: f32| {
            div()
                .absolute()
                .left(px(x))
                .top(px(y))
                .w(px(width.max(0.)))
                .h(px(height.max(0.)))
                .bg(rgba(0x0000_0090))
        };
        let (l, t, rw, rh) = (r.a.x * s, r.a.y * s, r.width() * s, r.height() * s);
        let line = || div().absolute().bg(rgba(0xffff_ff55));
        let mut frame = div()
            .absolute()
            .left(px(l))
            .top(px(t))
            .w(px(rw))
            .h(px(rh))
            .child(line().left(px(rw / 3.)).top_0().bottom_0().w(px(1.)))
            .child(line().left(px(rw * 2. / 3.)).top_0().bottom_0().w(px(1.)))
            .child(line().top(px(rh / 3.)).left_0().right_0().h(px(1.)))
            .child(line().top(px(rh * 2. / 3.)).left_0().right_0().h(px(1.)))
            .child(
                div()
                    .absolute()
                    .size_full()
                    .border_1()
                    .border_color(rgb(0xffffff)),
            )
            .child(
                div()
                    .absolute()
                    .left_0()
                    .top(px(if t >= 26. { -24. } else { 6. }))
                    .when(t < 26., |d| d.left(px(6.)))
                    .px(px(6.))
                    .py(px(2.))
                    .rounded(px(4.))
                    .bg(rgba(0x0000_00b0))
                    .text_color(rgb(0xffffff))
                    .text_size(px(11.))
                    .font_features(FontFeatures(Arc::new(vec![("tnum".into(), 1)])))
                    .child(format!("{} × {}", r.width().round(), r.height().round())),
            );
        for handle in Handle::ALL {
            let c = handle.center(r);
            frame = frame.child(
                div()
                    .absolute()
                    .left(px((c.x - r.a.x) * s - 5.))
                    .top(px((c.y - r.a.y) * s - 5.))
                    .size(px(10.))
                    .rounded(px(2.))
                    .bg(rgb(0xffffff))
                    .border_1()
                    .border_color(rgb(0x404040))
                    .cursor(handle.cursor())
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |s, e: &MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            s.resize_crop(handle, layout.at(e.position), cx);
                        }),
                    ),
            );
        }
        Some(
            div()
                .absolute()
                .size_full()
                .child(shade(0., 0., w, t))
                .child(shade(0., t + rh, w, h - t - rh))
                .child(shade(0., t, l, rh))
                .child(shade(l + rw, t, w - l - rw, rh))
                .child(frame),
        )
    }
    fn selection(&self, layout: Layout, cx: &mut Context<Self>) -> Option<Div> {
        let i = self.selected?;
        let mark = self
            .draft
            .as_ref()
            .map(|d| &d.mark)
            .unwrap_or(&self.doc.now.marks[i]);
        if !matches!(mark.tool, Tool::Rect | Tool::Oval | Tool::Mosaic) {
            return None;
        }
        let r = mark.frame();
        let s = layout.scale;
        let orange = rgb(0xf07a2b);
        let mut frame = div()
            .absolute()
            .left(px(r.a.x * s))
            .top(px(r.a.y * s))
            .w(px(r.width() * s))
            .h(px(r.height() * s))
            .child(div().absolute().size_full().border_1().border_color(orange));
        for h in Handle::ALL {
            let center = h.center(r);
            frame = frame.child(
                div()
                    .absolute()
                    .left(px((center.x - r.a.x) * s - 4.))
                    .top(px((center.y - r.a.y) * s - 4.))
                    .size(px(8.))
                    .rounded_full()
                    .bg(rgb(0xffffff))
                    .border_1()
                    .border_color(orange)
                    .cursor(h.cursor())
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |s, e: &MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            s.resize(h, layout.at(e.position), cx);
                        }),
                    ),
            );
        }
        Some(frame)
    }
}
impl Render for Editor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.refresh_layers(window, cx);
        self.refresh_view(window, cx);
        let viewport = window.viewport_size();
        let layout = self.layout(viewport);
        let scale = layout.scale;
        let theme = Theme::from_window(window, cx);
        let cropping = self.crop.is_some();
        let cropped = self.doc.now.crop.is_some() && !cropping;
        let backdrop = self.doc.now.backdrop.filter(|_| !cropping);
        let area = if cropping {
            self.full()
        } else {
            self.doc.now.area(&self.photo)
        };
        let radius = backdrop.map_or(0., |b| {
            b.radius(self.photo.scale, area.width(), area.height()) * scale
        });
        let shown = match &self.view {
            Some((_, view)) if cropped => view.image.clone(),
            _ => self.photo.image.clone(),
        };
        // Image pixels inside this element map 1:1 to the photo, so annotations,
        // selection and text input are positioned the same with or without a crop.
        let mut picture = div()
            .absolute()
            .left(px(-layout.origin.x * scale))
            .top(px(-layout.origin.y * scale))
            .w(px(self.photo.width as f32 * scale))
            .h(px(self.photo.height as f32 * scale))
            .child(
                img(shown)
                    .object_fit(ObjectFit::Fill)
                    .absolute()
                    .left(px(area.a.x * scale))
                    .top(px(area.a.y * scale))
                    .w(px(area.width() * scale))
                    .h(px(area.height() * scale))
                    .rounded(px(radius)),
            );
        let replacing = self
            .draft
            .as_ref()
            .and_then(|d| d.original)
            .or_else(|| self.text.as_ref().and_then(|t| t.original));
        for layer in &self.layers {
            if replacing.is_some_and(|i| Arc::ptr_eq(&self.doc.now.marks[i], &layer.mark)) {
                if let Some(active) = &self.draft_layer {
                    picture = picture.child(active.element(scale));
                }
            } else {
                picture = picture.child(layer.element(scale));
            }
        }
        if replacing.is_none() {
            if let Some(layer) = &self.draft_layer {
                picture = picture.child(layer.element(scale));
            }
        }
        if let Some(selection) = self.selection(layout, cx) {
            picture = picture.child(selection);
        }
        if let Some(edit) = &self.text {
            picture = picture.child(edit.render_input(layout, cx));
        }
        if let Some(frame) = self.crop_frame(layout, cx) {
            picture = picture.child(frame);
        }
        let content = div()
            .absolute()
            .left(px(layout.left))
            .top(px(layout.top - TOP))
            .w(px(layout.width))
            .h(px(layout.height))
            .when(cropped, |d| d.overflow_hidden())
            .child(picture);
        let backdrop = backdrop.map(|b| {
            let pad = layout.pad * scale;
            let (from, to) = b.colors();
            let (sigma, dy) = b.shadow(layout.pad);
            div()
                .absolute()
                .left(px(layout.left - pad))
                .top(px(layout.top - TOP - pad))
                .w(px(layout.width + 2. * pad))
                .h(px(layout.height + 2. * pad))
                .bg(linear_gradient(
                    135.,
                    linear_color_stop(rgb(from), 0.),
                    linear_color_stop(rgb(to), 1.),
                ))
                .child(
                    div()
                        .absolute()
                        .left(px(pad))
                        .top(px(pad))
                        .w(px(layout.width))
                        .h(px(layout.height))
                        .rounded(px(radius))
                        .shadow(vec![BoxShadow {
                            color: hsla(0., 0., 0., 0.35),
                            offset: point(px(0.), px(dy * scale)),
                            blur_radius: px(2. * sigma * scale),
                            spread_radius: px(0.),
                            inset: false,
                        }]),
                )
        });
        let stage = div()
            .absolute()
            .top(px(TOP))
            .bottom_0()
            .left_0()
            .right_0()
            .overflow_hidden()
            .bg(rgb(0))
            .cursor(if self.tool == Tool::Select && !cropping {
                CursorStyle::Arrow
            } else {
                CursorStyle::Crosshair
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |s, ev: &MouseDownEvent, w, cx| s.begin(layout, ev, w, cx)),
            )
            .children(backdrop)
            .child(content);
        div()
            .track_focus(&self.focus)
            .relative()
            .size_full()
            .font_family("Inter")
            .on_key_down(cx.listener(Self::key))
            .on_mouse_move(cx.listener(move |s, e: &MouseMoveEvent, _, cx| {
                if e.dragging() {
                    s.drag(layout.at(e.position), e.modifiers.shift, cx);
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(move |s, e: &MouseUpEvent, _, cx| {
                    if let Some(text) = &mut s.text {
                        text.dragging = false;
                    }
                    if s.drag_crop(layout.at(e.position)) {
                        s.end_crop();
                        cx.notify();
                    }
                    if s.draft.is_some() {
                        s.drag(layout.at(e.position), e.modifiers.shift, cx);
                        s.finish();
                        cx.notify();
                    }
                }),
            )
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|s, _, _, cx| {
                    if let Some(text) = &mut s.text {
                        text.dragging = false;
                    }
                    if s.crop.as_ref().is_some_and(|c| c.gesture.is_some()) {
                        s.end_crop();
                        cx.notify();
                    }
                    if s.draft.is_some() {
                        s.finish();
                        cx.notify();
                    }
                }),
            )
            .child(stage)
            .when(self.message.is_some(), |d| d.child(self.toast(theme)))
            .when(self.menu.is_some(), |d| {
                d.child(div().absolute().size_full().occlude().on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|s, _, _, cx| {
                        s.menu = None;
                        cx.notify();
                    }),
                ))
            })
            .child(self.toolbar(viewport.width.into(), viewport.height.into(), theme, cx))
    }
}
impl Editor {
    pub fn check_label(&self, expected: &str) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.doc
                .now
                .marks
                .get(2)
                .is_some_and(|m| m.text == expected),
            "Expected revised label {expected:?}, got {:?}",
            self.doc.now.marks.get(2)
        );
        Ok(())
    }
    pub fn check_rectangle(&self, w: &Window, color: u32, size: f32) -> anyhow::Result<()> {
        let scale = self.layout(w.viewport_size()).scale;
        let rect = self.doc.now.marks.last().unwrap();
        anyhow::ensure!(
            rect.tool == Tool::Rect
                && self.selected == Some(3)
                && (rect.frame().width() * scale - 250.).abs() < 1.
                && (rect.frame().height() * scale - 132.).abs() < 1.
                && rect.color == color
                && (rect.weight - size * 1.92).abs() < 0.01
                && self.menu.is_none(),
            "Incorrect rectangle {rect:?}, selection {:?}, menu open {}",
            self.selected,
            self.menu.is_some()
        );
        Ok(())
    }
    pub fn check_sample(&self, n: usize) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.doc.now.marks.len() == n,
            "Expected {n} marks, got {:?}",
            self.doc.now.marks
        );
        anyhow::ensure!(
            self.doc.now.marks[0].tool == Tool::Arrow && self.doc.now.marks[1].tool == Tool::Step
        );
        if n == 3 {
            anyhow::ensure!(self.doc.now.marks[2].text == "zon");
        }
        Ok(())
    }
    pub fn check_crop(&self, size: Option<(f32, f32)>, cropping: bool) -> anyhow::Result<()> {
        let crop = self.doc.now.crop.map(|r| (r.width(), r.height()));
        anyhow::ensure!(
            crop == size && self.crop.is_some() == cropping,
            "Expected crop {size:?} (cropping {cropping}), got {crop:?} (cropping {})",
            self.crop.is_some()
        );
        Ok(())
    }
    pub fn check_backdrop(&self, expected: Option<Backdrop>) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.doc.now.backdrop == expected,
            "Expected backdrop {expected:?}, got {:?}",
            self.doc.now.backdrop
        );
        Ok(())
    }
}
