use crate::{
    drawing::{Document, Mark, Tool, TOOLS},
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
    menu: bool,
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
            for layer in s.layers.drain(..).chain(s.draft_layer.take()) {
                cx.drop_image(layer.image, None);
            }
        })
        .detach();
        cx.observe_window_activation(window, |s, w, cx| {
            if !w.is_window_active() && (s.menu || s.text.is_some()) {
                s.finish();
                s.menu = false;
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
            menu: false,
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
        if self.tool == Tool::Select {
            self.selected = self
                .doc
                .marks
                .iter()
                .rposition(|m| m.hit(p, 2. / layout.scale));
            if let Some(i) = self.selected {
                let mark = (*self.doc.marks[i]).clone();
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
        } else if p.x >= 0.
            && p.x < self.photo.width as f32
            && p.y >= 0.
            && p.y < self.photo.height as f32
        {
            let mut mark = Mark::new(self.tool, p, self.color, self.stroke());
            match self.tool {
                Tool::Text => self.text = Some(TextEdit::new(mark, None)),
                Tool::Step => {
                    mark.text = self.doc.next_step().to_string();
                    let mut next = self.doc.marks.clone();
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
                mark: (*self.doc.marks[i]).clone(),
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
        if let Some(text) = &mut self.text {
            text.drag(p);
            cx.notify();
            return;
        }
        if let Some(d) = self.draft.as_mut() {
            match d.gesture {
                Gesture::Move { start } => {
                    let source = &self.doc.marks[d.original.unwrap()];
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
                    let source = &self.doc.marks[d.original.unwrap()];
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
            let mut next = self.doc.marks.clone();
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
            let mut next = self.doc.marks.clone();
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
            let mut next = self.doc.marks.clone();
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
        let prefs = cx.global::<Services>().prefs.clone();
        let tr = prefs.tr();
        let photo = self.photo.clone();
        let marks = self.doc.marks.clone();
        let history = self.history.clone();
        self.busy = true;
        self.message = None;
        cx.notify();
        let dialog = (!copy && prefs.ask_where_to_save).then(|| {
            rfd::AsyncFileDialog::new()
                .set_directory(prefs.folder())
                .set_file_name(storage::filename())
                .add_filter("PNG", &["png"])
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
                Output::chosen(file.path())
            } else {
                Output::File {
                    path: prefs.folder().join(storage::filename()),
                    automatic: true,
                }
            };
            let work = cx.background_executor().spawn(async move {
                let result = storage::write(&photo, &marks, output);
                (result, photo, marks)
            });
            let (result, photo, marks) = work.await;
            if result.is_ok() {
                if let Some(path) = history {
                    cx.update_global::<Services, _>(|service, _| {
                        service.record(path, photo, marks, false)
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
        self.finish();
        self.message = None;
        let open = key == "style" && !self.menu;
        self.menu = open;
        self.menu_row = None;
        match key {
            "save" | "copy" => self.output(key == "copy", w, cx),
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
                    let mut next = self.doc.marks.clone();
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
        if self.menu {
            self.menu_key(key, cx);
            cx.stop_propagation();
            return;
        }
        if self.text.is_some() {
            self.text_key(k, cmd, w, cx);
            return;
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
        for mark in &self.doc.marks {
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
    fn selection(&self, layout: Layout, cx: &mut Context<Self>) -> Option<Div> {
        let i = self.selected?;
        let mark = self
            .draft
            .as_ref()
            .map(|d| &d.mark)
            .unwrap_or(&self.doc.marks[i]);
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
        let viewport = window.viewport_size();
        let layout = Layout::new(viewport, &self.photo);
        let scale = layout.scale;
        let theme = Theme::from_window(window, cx);
        let mut picture = div()
            .absolute()
            .left(px(layout.left))
            .top(px(layout.top - TOP))
            .w(px(layout.width))
            .h(px(layout.height))
            .child(
                img(self.photo.image.clone())
                    .object_fit(ObjectFit::Fill)
                    .size_full()
                    .absolute(),
            );
        let replacing = self
            .draft
            .as_ref()
            .and_then(|d| d.original)
            .or_else(|| self.text.as_ref().and_then(|t| t.original));
        for layer in &self.layers {
            if replacing.is_some_and(|i| Arc::ptr_eq(&self.doc.marks[i], &layer.mark)) {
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
        let stage = div()
            .absolute()
            .top(px(TOP))
            .bottom_0()
            .left_0()
            .right_0()
            .overflow_hidden()
            .bg(rgb(0))
            .cursor(if self.tool == Tool::Select {
                CursorStyle::Arrow
            } else {
                CursorStyle::Crosshair
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |s, ev: &MouseDownEvent, w, cx| s.begin(layout, ev, w, cx)),
            )
            .child(picture);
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
                    if s.draft.is_some() {
                        s.finish();
                        cx.notify();
                    }
                }),
            )
            .child(stage)
            .when(self.message.is_some(), |d| d.child(self.toast(theme)))
            .when(self.menu, |d| {
                d.child(div().absolute().size_full().occlude().on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|s, _, _, cx| {
                        s.menu = false;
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
            self.doc.marks.get(2).is_some_and(|m| m.text == expected),
            "Expected revised label {expected:?}, got {:?}",
            self.doc.marks.get(2)
        );
        Ok(())
    }
    pub fn check_rectangle(&self, w: &Window, color: u32, size: f32) -> anyhow::Result<()> {
        let scale = Layout::new(w.viewport_size(), &self.photo).scale;
        let rect = self.doc.marks.last().unwrap();
        anyhow::ensure!(
            rect.tool == Tool::Rect
                && self.selected == Some(3)
                && (rect.frame().width() * scale - 250.).abs() < 1.
                && (rect.frame().height() * scale - 132.).abs() < 1.
                && rect.color == color
                && (rect.weight - size * 1.92).abs() < 0.01
                && !self.menu,
            "Incorrect rectangle {rect:?}, selection {:?}, menu {}",
            self.selected,
            self.menu
        );
        Ok(())
    }
    pub fn check_sample(&self, n: usize) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.doc.marks.len() == n,
            "Expected {n} marks, got {:?}",
            self.doc.marks
        );
        anyhow::ensure!(
            self.doc.marks[0].tool == Tool::Arrow && self.doc.marks[1].tool == Tool::Step
        );
        if n == 3 {
            anyhow::ensure!(self.doc.marks[2].text == "zon");
        }
        Ok(())
    }
}
