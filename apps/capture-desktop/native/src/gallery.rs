//! Keep full resolution images off the UI thread. Only visible rows ask GPUI
//! for thumbnails, and the window owns and releases its image cache.
use crate::{
    capture::Capture,
    icons::icon,
    pixels::Picture,
    storage::{self, Entry, Output},
    theme::Theme,
    Event, History, Services,
};
use gpui::{prelude::*, *};
use std::{path::PathBuf, time::Instant};

pub struct Gallery {
    entries: Vec<Entry>,
    cache: Entity<RetainAllImageCache>,
    focus: FocusHandle,
    message: Option<String>,
    pub busy: bool,
}

fn handle(cx: &mut App) -> Option<WindowHandle<Gallery>> {
    cx.windows().iter().find_map(|h| h.downcast::<Gallery>())
}

pub fn refresh(dir: &std::path::Path, cx: &mut AsyncApp) -> anyhow::Result<()> {
    if let Some(window) = cx.update(handle) {
        let entries = storage::entries(dir)?;
        window.update(cx, |s, w, cx| {
            s.cache.update(cx, |cache, cx| cache.clear(w, cx));
            s.entries = entries;
            cx.notify();
        })?;
    }
    Ok(())
}
pub async fn open(dir: PathBuf, cx: &mut AsyncApp) -> anyhow::Result<()> {
    let win = if let Some(win) = cx.update(handle) {
        refresh(&dir, cx)?;
        win
    } else {
        create(storage::entries(&dir)?, true, cx).await?
    };
    win.update(cx, |_, w, cx| {
        cx.activate(true);
        w.activate_window();
    })?;
    Ok(())
}

async fn create(
    entries: Vec<Entry>,
    show: bool,
    cx: &mut AsyncApp,
) -> anyhow::Result<WindowHandle<Gallery>> {
    let bounds = cx.update(|cx| Bounds::centered(None, size(px(920.), px(640.)), cx));
    cx.open_window(
        WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            window_min_size: Some(size(px(500.), px(350.))),
            titlebar: Some(TitlebarOptions {
                title: Some(crate::APP_NAME.into()),
                appears_transparent: cfg!(target_os = "macos"),
                traffic_light_position: Some(point(px(19.), px(17.))),
            }),
            app_owns_titlebar_drag: cfg!(target_os = "macos"),
            show,
            focus: show,
            ..Default::default()
        },
        move |w, cx| {
            cx.new(|cx| {
                let focus = cx.focus_handle();
                focus.focus(w, cx);
                cx.observe_global::<Services>(|_, cx| cx.notify()).detach();
                Gallery {
                    entries,
                    focus,
                    cache: RetainAllImageCache::new(cx),
                    busy: false,
                    message: None,
                }
            })
        },
    )
    .await
}

impl Gallery {
    fn action(
        &mut self,
        action: &'static str,
        path: PathBuf,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy {
            return;
        }
        let svc = cx.global::<Services>();
        let prefs = svc.prefs.clone();
        let tr = prefs.tr();
        if action == "open" {
            if let (Some(tx), Some(name)) =
                (&svc.commands, path.file_name().and_then(|n| n.to_str()))
            {
                let _ = tx.try_send(Event::Menu(format!("recent/{name}"), Instant::now()));
            }
            return;
        }
        let history = svc.history.clone();
        let format = prefs.format;
        let save_dialog = (action == "save" && prefs.ask_where_to_save)
            .then(|| format.dialog().set_parent(w).set_directory(prefs.folder()));
        self.busy = true;
        self.message = None;
        cx.notify();
        cx.spawn(async move |view, cx| {
            let work = async {
                if action == "delete" {
                    let answer = rfd::AsyncMessageDialog::new()
                        .set_title(tr("Screenshot verwijderen?", "Delete screenshot?"))
                        .set_description(tr(
                            "Dit verwijdert de opname uit je geschiedenis.",
                            "This removes the screenshot from your history.",
                        ))
                        .set_buttons(rfd::MessageButtons::OkCancel)
                        .show()
                        .await;
                    if answer == rfd::MessageDialogResult::Ok {
                        if let Some(writer) = history {
                            writer
                                .send(History::Delete(path))
                                .await
                                .map_err(|e| e.to_string())?;
                        }
                    }
                    return Ok(None);
                }
                let output = if action == "copy" {
                    Output::Copy
                } else if let Some(dialog) = save_dialog {
                    let Some(chosen) = dialog.save_file().await else {
                        return Ok(None);
                    };
                    Output::chosen(chosen.path(), format)
                } else {
                    Output::File {
                        path: prefs.folder().join(storage::filename(format)),
                        automatic: true,
                    }
                };
                let target = cx
                    .background_executor()
                    .spawn(async move {
                        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
                        match output {
                            // History is PNG: copy those bytes unchanged.
                            Output::File { path, automatic }
                                if storage::Format::from_path(&path)
                                    == Some(storage::Format::Png) =>
                            {
                                crate::save::write(path, &bytes, automatic).map(Some)
                            }
                            output => storage::write(
                                &Picture::from(Capture::from_png(bytes, 1.)?),
                                &Default::default(),
                                output,
                            ),
                        }
                    })
                    .await?;
                Ok::<_, String>(Some(match target {
                    Some(file) => format!("{} {}", tr("Opgeslagen in", "Saved to"), file.display()),
                    None => tr("Gekopieerd", "Copied").into(),
                }))
            }
            .await;
            let _ = view.update(cx, |s, cx| {
                s.message = work.unwrap_or_else(Some);
                s.busy = false;
                cx.notify();
            });
        })
        .detach();
    }

    fn tile(&self, i: usize, width: f32, t: Theme, cx: &Context<Self>) -> impl IntoElement {
        let entry = &self.entries[i];
        let path = entry.path.clone();
        let thumb = path.with_extension("thumb.png");
        let preview = if thumb.is_file() { thumb } else { path.clone() };
        let tr = cx.global::<Services>().prefs.tr();
        let mut tools = div()
            .absolute()
            .top(px(6.))
            .right(px(6.))
            .flex()
            .gap(px(4.))
            .invisible()
            .group_hover("tile", |s| s.visible());
        for (action, tip) in [
            ("copy", tr("Kopiëren", "Copy")),
            ("save", tr("Opslaan", "Save")),
            ("delete", tr("Verwijderen", "Delete")),
        ] {
            let item = path.clone();
            tools = tools.child(
                div()
                    .id((action, i))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(6.))
                    .size(px(26.))
                    .bg(rgb(t.bg))
                    .hover(|d| d.bg(rgb(t.hover)))
                    .cursor_pointer()
                    .tooltip(move |_, cx| cx.new(|_| crate::theme::Hint(tip.into())).into())
                    .child(icon(action).text_color(rgb(t.ink)))
                    .on_click(cx.listener(move |s, _, w, cx| {
                        cx.stop_propagation();
                        s.action(action, item.clone(), w, cx)
                    })),
            );
        }
        div()
            .w(px(width))
            .flex()
            .flex_col()
            .gap(px(5.))
            .child(
                div()
                    .id(("capture", i))
                    .group("tile")
                    .relative()
                    .rounded(px(8.))
                    .overflow_hidden()
                    .bg(rgb(t.secondary))
                    .w_full()
                    .h(px(width * 0.75))
                    .cursor_pointer()
                    .child(
                        img(preview)
                            .image_cache(&self.cache)
                            .object_fit(ObjectFit::Contain)
                            .size_full(),
                    )
                    .child(tools)
                    .on_click(
                        cx.listener(move |s, _, w, cx| s.action("open", path.clone(), w, cx)),
                    ),
            )
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(rgb(t.muted))
                    .child(entry.time.clone()),
            )
    }
}

impl Render for Gallery {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = Theme::from_window(w, cx);
        let prefs = &cx.global::<Services>().prefs;
        let tr = prefs.tr();
        let width = f32::from(w.viewport_size().width) - 40.;
        let columns = (((width + 16.) / 196.).floor() as usize).max(1);
        let tile = (width - 16. * (columns - 1) as f32) / columns as f32;
        let mut rows = Vec::new();
        let mut start = 0;
        while start < self.entries.len() {
            let day = &self.entries[start].date;
            let end = (start..(start + columns).min(self.entries.len()))
                .find(|&i| self.entries[i].date != *day)
                .unwrap_or((start + columns).min(self.entries.len()));
            rows.push(start..end);
            start = end;
        }
        let message = self
            .message
            .clone()
            .unwrap_or_else(|| format!("{} screenshots", self.entries.len()));
        let mut root = div()
            .size_full()
            .flex()
            .flex_col()
            .track_focus(&self.focus)
            .font_family("Inter")
            .bg(rgb(t.bg))
            .text_color(rgb(t.ink))
            .text_size(px(14.))
            .on_key_down(|e, w, _| {
                if e.keystroke.key == "escape"
                    || (e.keystroke.key == "w" && e.keystroke.modifiers.platform)
                {
                    w.remove_window()
                }
            })
            .child(
                t.header()
                    .relative()
                    .on_mouse_down(MouseButton::Left, |_, w, _| w.start_window_move())
                    .child(
                        div()
                            .ml(px(8.))
                            .text_color(rgb(t.muted))
                            .child(tr("Geschiedenis", "History")),
                    )
                    .child(
                        div()
                            .flex_1()
                            .ml(px(16.))
                            .truncate()
                            .text_right()
                            .text_size(px(12.))
                            .text_color(rgb(t.muted))
                            .child(message),
                    ),
            );
        if rows.is_empty() {
            let empty = if prefs.keep_history {
                tr("Nog geen screenshots", "No screenshots yet")
            } else {
                tr("Geschiedenis staat uit", "History is off")
            };
            root = root.child(
                div()
                    .flex_1()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(empty),
            );
        } else {
            root = root.child(
                uniform_list(
                    "days",
                    rows.len(),
                    cx.processor(move |s, range: std::ops::Range<usize>, w, cx| {
                        if s.cache.read(cx).len() > 72 {
                            s.cache.update(cx, |cache, cx| cache.clear(w, cx));
                        }
                        range
                            .map(|j| {
                                let indices = rows[j].clone();
                                let first = indices.start;
                                let today = chrono::Local::now().date_naive();
                                let date = &s.entries[first].date;
                                let heading = if first != 0 && s.entries[first - 1].date == *date {
                                    String::new()
                                } else if date == &today.to_string() {
                                    tr("Vandaag", "Today").into()
                                } else if date == &today.pred_opt().unwrap().to_string() {
                                    tr("Gisteren", "Yesterday").into()
                                } else {
                                    date.clone()
                                };
                                div()
                                    .px(px(20.))
                                    .pt(px(14.))
                                    .h(px(tile * 0.75 + 74.))
                                    .child(
                                        div()
                                            .h(px(28.))
                                            .font_weight(FontWeight::MEDIUM)
                                            .child(heading),
                                    )
                                    .child(
                                        div()
                                            .flex()
                                            .gap(px(16.))
                                            .children(indices.map(|i| s.tile(i, tile, t, cx))),
                                    )
                            })
                            .collect()
                    }),
                )
                .flex_1(),
            );
        }
        root
    }
}

#[cfg(feature = "visual-test")]
pub async fn check_sample(cx: &mut AsyncApp) -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let photo = crate::demo::picture();
    for _ in 0..5 {
        storage::record(
            &storage::history_path(dir.path(), 2.),
            &photo,
            &Default::default(),
            true,
        )
        .map_err(anyhow::Error::msg)?;
    }
    let entries = storage::entries(dir.path())?;
    anyhow::ensure!(entries.len() == 5);
    let win = create(entries, false, cx).await?;
    crate::demo::snapshot(win.into(), cx, "history-test.png")?;
    cx.background_executor()
        .timer(std::time::Duration::from_millis(160))
        .await;
    crate::demo::snapshot(win.into(), cx, "history-test.png")?;
    win.update(cx, |_, w, _| w.remove_window())?;
    Ok(())
}
