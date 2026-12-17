use crate::{
    storage::{Action, Appearance, Format, TIMERS},
    theme::Theme,
    Event, Services,
};
use async_channel::Sender;
use gpui::{prelude::*, *};
use std::time::Instant;

pub async fn open(tx: Sender<Event>, cx: &mut AsyncApp) -> anyhow::Result<()> {
    let existing = cx.update(|cx| cx.windows().iter().find_map(|h| h.downcast::<Settings>()));
    let handle = match existing {
        Some(handle) => handle,
        None => create(tx, true, cx).await?,
    };
    handle.update(cx, |_, w, cx| {
        cx.activate(true);
        w.activate_window();
    })?;
    Ok(())
}

async fn create(
    tx: Sender<Event>,
    show: bool,
    cx: &mut AsyncApp,
) -> anyhow::Result<WindowHandle<Settings>> {
    let bounds = cx.update(|cx| {
        Bounds::centered(None, size(px(640.), px(if show { 720. } else { 840. })), cx)
    });
    cx.open_window(
        WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            window_min_size: Some(size(px(520.), px(420.))),
            titlebar: Some(TitlebarOptions {
                title: Some("Even vastleggen".into()),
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
                Settings {
                    tx,
                    focus,
                    active: None,
                }
            })
        },
    )
    .await
}

struct Settings {
    tx: Sender<Event>,
    focus: FocusHandle,
    active: Option<usize>,
}
pub async fn check_sample(cx: &mut AsyncApp) -> anyhow::Result<()> {
    let (tx, rx) = async_channel::unbounded();
    let panel: AnyWindowHandle = create(tx, false, cx).await?.into();
    panel.update(cx, |_, w, cx| {
        w.refresh();
        w.draw(cx).clear(cx);
    })?;
    crate::demo::drag(panel, cx, (510., 724.), (510., 724.))?;
    anyhow::ensure!(
        matches!(rx.try_recv(), Ok(Event::Menu(id, _)) if id == "light"),
        "Light appearance control did not dispatch"
    );
    cx.update_global::<Services, _>(|s, _| s.prefs.appearance = Appearance::Light);
    #[cfg(feature = "visual-test")]
    crate::demo::snapshot(panel, cx, "settings-test.png")?;
    for (status, action) in [
        (crate::updates::Status::Idle, "update"),
        (
            crate::updates::Status::Ready("0.4.0".into()),
            "install-update",
        ),
    ] {
        cx.update_global::<Services, _>(|s, _| s.update = status);
        let y = panel.update(cx, |_, w, cx| {
            w.refresh();
            w.draw(cx).clear(cx);
            f32::from(w.viewport_size().height) - 30.
        })?;
        crate::demo::drag(panel, cx, (548., y), (548., y))?;
        anyhow::ensure!(
            matches!(rx.try_recv(),Ok(Event::Menu(id,_)) if id==action),
            "Expected {action}"
        );
    }
    cx.update_global::<Services, _>(|s, _| s.update = crate::updates::Status::Idle);
    panel.update(cx, |_, w, _| w.remove_window())?;
    Ok(())
}
impl Settings {
    fn key(&mut self, e: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        let key = &e.keystroke;
        if key.key == "escape" {
            if self.active.take().is_some() {
                cx.notify();
            } else {
                w.remove_window();
            }
            return;
        }
        let Some(i) = self.active else { return };
        let m = key.modifiers;
        if !(m.platform || m.control || m.alt) {
            return;
        }
        let mut next = String::new();
        for (pressed, name) in [
            (m.platform, "Super+"),
            (m.control, "Ctrl+"),
            (m.alt, "Alt+"),
            (m.shift, "Shift+"),
        ] {
            if pressed {
                next.push_str(name);
            }
        }
        next.push_str(&key.key.to_uppercase());
        if next.parse::<global_hotkey::hotkey::HotKey>().is_ok() {
            let mut keys = cx.global::<Services>().prefs.shortcuts.clone();
            keys[i] = next;
            let _ = self.tx.try_send(Event::Shortcuts(keys));
            self.active = None;
            cx.notify();
        }
    }
}

impl Render for Settings {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = Theme::from_window(w, cx);
        let service = cx.global::<Services>();
        let prefs = &service.prefs;
        let tr = prefs.tr();
        let section = |name: &'static str| {
            div()
                .font_weight(FontWeight::BOLD)
                .text_size(px(16.))
                .child(name)
        };
        let row = || {
            div()
                .flex()
                .flex_none()
                .items_center()
                .justify_between()
                .gap(px(10.))
                .min_h(px(36.))
        };
        let button = |active: bool| {
            div()
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(px(7.))
                .border_1()
                .border_color(rgb(t.edge))
                .bg(rgb(if active { t.ink } else { t.bg }))
                .text_color(rgb(if active { t.bg } else { t.ink }))
                .cursor_pointer()
                .px(px(12.))
                .h(px(32.))
                .text_size(px(13.))
        };
        let option = |id: &'static str, text: &'static str, active: bool| {
            button(active)
                .id(id)
                .when(!active, |b| b.hover(|d| d.bg(rgb(t.hover))))
                .child(text)
                .on_click(cx.listener(move |s, _, _, cx| {
                    s.active = None;
                    let _ = s.tx.try_send(Event::Menu(id.into(), Instant::now()));
                    cx.notify();
                }))
        };
        let toggle = |id: &'static str, label: &'static str, on: bool| {
            row()
                .id(id)
                .cursor_pointer()
                .child(label)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .rounded_full()
                        .px(px(2.))
                        .w(px(32.))
                        .h(px(18.))
                        .bg(rgb(if on { t.accent } else { t.edge }))
                        .when(on, |d| d.justify_end())
                        .child(div().rounded_full().bg(rgb(0xffffff)).size(px(14.))),
                )
                .on_click(cx.listener(move |s, _, _, cx| {
                    s.active = None;
                    let _ = s.tx.try_send(Event::Menu(id.into(), Instant::now()));
                    cx.notify();
                }))
        };
        let mut keys = div()
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(section(tr("Sneltoetsen", "Shortcuts")))
            .child(div().text_size(px(13.)).text_color(rgb(t.muted)).child(
                if self.active.is_some() {
                    tr(
                        "Druk op een nieuwe combinatie, of Esc om te annuleren.",
                        "Press a new shortcut, or Esc to cancel.",
                    )
                } else {
                    tr(
                        "Klik op een toetscombinatie om deze te wijzigen.",
                        "Click a shortcut to change it.",
                    )
                },
            ));
        for (i, label) in [
            tr("Scherm vastleggen", "Capture screen"),
            tr("Gebied vastleggen", "Capture area"),
            tr("Venster vastleggen", "Capture window"),
        ]
        .into_iter()
        .enumerate()
        {
            let active = self.active == Some(i);
            let name = if active {
                tr("Druk op toetsen…", "Press keys…").into()
            } else {
                let label = crate::storage::shortcut_label(&prefs.shortcuts[i]);
                if service.unavailable[i] {
                    format!("{label} {}", tr("bezet", "in use"))
                } else {
                    label
                }
            };
            keys = keys.child(
                row().child(label).child(
                    button(active)
                        .id(i)
                        .min_w(px(112.))
                        .child(name)
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.active = Some(i);
                            cx.notify();
                        })),
                ),
            );
        }
        let after = prefs.after_capture;
        let mode = prefs.appearance;
        let options = || div().flex().gap(px(4.));
        let group = || {
            div()
                .w_full()
                .flex()
                .flex_col()
                .flex_none()
                .gap(px(6.))
                .mt(px(24.))
        };
        let body = div()
            .id("options")
            .flex_1()
            .overflow_y_scroll()
            .p(px(24.))
            .child(keys)
            .child(
                group()
                    .child(section(tr("Na het vastleggen", "After capture")))
                    .child(
                        row().child(tr("Daarna", "Action")).child(
                            options()
                                .child(option(
                                    "edit",
                                    tr("Editor openen", "Open editor"),
                                    after == Action::Editor,
                                ))
                                .child(option(
                                    "copy",
                                    tr("Kopiëren", "Copy"),
                                    after == Action::Copy,
                                ))
                                .child(option(
                                    "save",
                                    tr("Opslaan in map", "Save to folder"),
                                    after == Action::Save,
                                )),
                        ),
                    )
                    .child(
                        row()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .child(tr("Opslagmap", "Save folder"))
                                    .child(
                                        div()
                                            .truncate()
                                            .text_size(px(12.))
                                            .text_color(rgb(t.muted))
                                            .child(prefs.folder().display().to_string()),
                                    ),
                            )
                            .child(
                                options()
                                    .when(prefs.save_folder.is_some(), |o| {
                                        o.child(option(
                                            "desktop",
                                            tr("Bureaublad gebruiken", "Use Desktop"),
                                            false,
                                        ))
                                    })
                                    .child(option("folder", tr("Kiezen…", "Choose…"), false)),
                            ),
                    )
                    .child(row().child(tr("Bestandsformaat", "File format")).child(
                        Format::ALL.into_iter().fold(options(), |o, f| {
                            o.child(option(f.id(), f.name(), prefs.format == f))
                        }),
                    ))
                    .child(toggle(
                        "ask",
                        tr("Vragen waar op te slaan", "Ask where to save"),
                        prefs.ask_where_to_save,
                    ))
                    .child(
                        row().child(tr("Timer", "Timer")).child(
                            TIMERS
                                .into_iter()
                                .zip([("delay/3", "3 s"), ("delay/5", "5 s"), ("delay/10", "10 s")])
                                .fold(options(), |o, (seconds, (id, label))| {
                                    o.child(option(id, label, prefs.timer == seconds))
                                }),
                        ),
                    ),
            )
            .child(
                group()
                    .child(section(tr("Geschiedenis", "History")))
                    .child(toggle(
                        "keep",
                        tr("Geschiedenis bijhouden", "Keep history"),
                        prefs.keep_history,
                    ))
                    .child(
                        row()
                            .child(tr("Opgeslagen screenshots", "Saved screenshots"))
                            .child(
                                options()
                                    .child(option("gallery", tr("Bekijken", "View"), false))
                                    .child(option("clear", tr("Wissen…", "Clear…"), false)),
                            ),
                    ),
            )
            .child(
                group()
                    .child(section(tr("Algemeen", "General")))
                    .child(
                        row().child(tr("Weergave", "Appearance")).child(
                            options()
                                .child(option(
                                    "system",
                                    tr("Systeem", "System"),
                                    mode == Appearance::System,
                                ))
                                .child(option(
                                    "light",
                                    tr("Licht", "Light"),
                                    mode == Appearance::Light,
                                ))
                                .child(option(
                                    "dark",
                                    tr("Donker", "Dark"),
                                    mode == Appearance::Dark,
                                )),
                        ),
                    )
                    .child(
                        row().child(tr("Taal", "Language")).child(
                            options()
                                .child(option(
                                    "auto",
                                    tr("Systeem", "System"),
                                    prefs.language.is_none(),
                                ))
                                .child(option(
                                    "nl",
                                    "Nederlands",
                                    prefs.language.as_deref() == Some("nl"),
                                ))
                                .child(option(
                                    "en",
                                    "English",
                                    prefs.language.as_deref() == Some("en"),
                                )),
                        ),
                    )
                    .child(toggle(
                        "login",
                        tr("Openen bij inloggen", "Open at login"),
                        service.at_login,
                    )),
            );
        let update_action = service.update.action();
        let footer = row()
            .border_t_1()
            .border_color(rgb(t.edge))
            .px(px(24.))
            .h(px(60.))
            .child(div().text_color(rgb(t.muted)).child(format!(
                "{} {}",
                tr("Versie", "Version"),
                crate::updates::VERSION
            )))
            .child(
                button(matches!(service.update, crate::updates::Status::Ready(_)))
                    .id("update")
                    .child(service.update.label(tr))
                    .when(service.update.busy(), |b| {
                        b.cursor(CursorStyle::Arrow).opacity(0.7)
                    })
                    .when(!service.update.busy(), |b| {
                        b.on_click(cx.listener(move |s, _, _, _| {
                            let _ =
                                s.tx.try_send(Event::Menu(update_action.into(), Instant::now()));
                        }))
                    }),
            );
        div()
            .track_focus(&self.focus)
            .font_family("Inter")
            .flex()
            .flex_col()
            .size_full()
            .bg(rgb(t.bg))
            .text_color(rgb(t.ink))
            .text_size(px(14.))
            .on_key_down(cx.listener(Self::key))
            .child(
                t.header()
                    .relative()
                    .on_mouse_down(MouseButton::Left, |e, w, _| {
                        if e.click_count == 2 {
                            w.zoom_window();
                        } else {
                            w.start_window_move();
                        }
                    })
                    .child(
                        div()
                            .ml(px(8.))
                            .text_color(rgb(t.muted))
                            .child(tr("Instellingen", "Settings")),
                    ),
            )
            .child(body)
            .child(footer)
    }
}
