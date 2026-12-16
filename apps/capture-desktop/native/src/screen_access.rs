//! Permission is requested by the running app bundle. Test and demo windows
//! never ask macOS for recording access or read the desktop.
use crate::{capture::permission, theme::Theme};
use gpui::{prelude::*, *};
use std::path::PathBuf;

const SETTINGS: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

struct ScreenAccess {
    bundle: Option<PathBuf>,
    granted: bool,
    focus: FocusHandle,
}

fn existing(cx: &mut App) -> Option<WindowHandle<ScreenAccess>> {
    cx.windows()
        .iter()
        .find_map(|h| h.downcast::<ScreenAccess>())
}

pub fn close(cx: &mut AsyncApp) -> bool {
    cx.update(existing)
        .is_some_and(|handle| handle.update(cx, |_, w, _| w.remove_window()).is_ok())
}

pub async fn open(cx: &mut AsyncApp) -> anyhow::Result<()> {
    let granted = permission::granted();
    let handle = match cx.update(existing) {
        Some(handle) => handle,
        None => {
            let bundle = cx.update(|cx| {
                cx.app_path()
                    .ok()
                    .filter(|p| p.extension().is_some_and(|ext| ext == "app"))
            });
            create(bundle, granted, true, cx).await?
        }
    };
    handle.update(cx, |view: &mut ScreenAccess, w, cx| {
        cx.activate(true);
        w.activate_window();
        view.granted = granted;
        cx.notify();
    })?;
    // Request only after activation, so the system sheet stays in front.
    // No pending capture is resumed when access is subsequently enabled.
    if !granted && permission::request() {
        handle.update(cx, |view, _, cx| {
            view.granted = true;
            cx.notify();
        })?;
    }
    Ok(())
}

async fn create(
    bundle: Option<PathBuf>,
    granted: bool,
    show: bool,
    cx: &mut AsyncApp,
) -> anyhow::Result<WindowHandle<ScreenAccess>> {
    let bounds = cx.update(|cx| Bounds::centered(None, size(px(520.), px(260.)), cx));
    cx.open_window(
        WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            titlebar: Some(TitlebarOptions {
                title: Some(crate::APP_NAME.into()),
                appears_transparent: true,
                traffic_light_position: Some(point(px(19.), px(17.))),
            }),
            app_owns_titlebar_drag: true,
            is_resizable: false,
            show,
            focus: show,
            ..Default::default()
        },
        move |w, cx| {
            cx.new(|cx| {
                let focus = cx.focus_handle();
                focus.focus(w, cx);
                if show {
                    cx.observe_window_activation(w, |view: &mut ScreenAccess, w, cx| {
                        if w.is_window_active() {
                            view.granted = permission::granted();
                            cx.notify();
                        }
                    })
                    .detach();
                }
                ScreenAccess {
                    bundle,
                    granted,
                    focus,
                }
            })
        },
    )
    .await
}

impl Render for ScreenAccess {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = Theme::from_window(w, cx);
        let tr = cx.global::<crate::Services>().prefs.tr();
        let button = |id: &'static str, text: &'static str, primary: bool| {
            div()
                .id(id)
                .cursor_pointer()
                .flex()
                .items_center()
                .px(px(12.))
                .h(px(32.))
                .rounded(px(7.))
                .text_size(px(13.))
                .font_weight(FontWeight::MEDIUM)
                .bg(rgb(if primary { t.ink } else { t.bg }))
                .text_color(rgb(if primary { t.bg } else { t.ink }))
                .hover(|d| d.opacity(0.8))
                .child(text)
        };
        let mut actions = div().flex().gap(px(4.));
        let (title, info) = if self.granted {
            (tr("Schermopname is toegestaan","Screen recording is allowed"), tr("Je kunt het venster sluiten en een screenshot maken via de menubalk of je sneltoetsen.","Close this window and take a screenshot using the menu bar or a keyboard shortcut."))
        } else {
            actions = actions.child(
                button(
                    "settings",
                    tr("Open Systeeminstellingen", "Open System Settings"),
                    true,
                )
                .on_click(|_, _, cx| cx.open_url(SETTINGS)),
            );
            let info = if let Some(path) = self.bundle.clone() {
                actions = actions.child(
                    button(
                        "finder",
                        tr("Toon app in Finder", "Show app in Finder"),
                        false,
                    )
                    .on_click(move |_, _, cx| cx.reveal_path(&path)),
                );
                tr("Zet de app aan bij schermopname. Ontbreekt de app in de lijst? Klik onder de lijst op + en kies de app die je via ‘Toon app in Finder’ vindt. Herstart de app als macOS daarom vraagt.","Allow the app under Screen & System Audio Recording. If the app is missing, click + below the list and choose the app shown by “Show app in Finder”. Restart the app if prompted.")
            } else {
                tr("Bij starten vanuit een terminal kan macOS de terminal om toegang vragen. Start de Mac-app via pnpm dev:capture:native om Even vastleggen Native zelf toe te voegen.","When running from a terminal, macOS may request access for the terminal. Start the bundled app using pnpm dev:capture:native instead.")
            };
            (
                tr("Toegang tot schermopname", "Screen recording access"),
                info,
            )
        };
        actions = actions.child(
            button(
                "close",
                if self.granted {
                    tr("Gereed", "Done")
                } else {
                    "Later"
                },
                self.granted,
            )
            .on_click(|_, w, _| w.remove_window()),
        );
        div()
            .track_focus(&self.focus)
            .font_family("Inter")
            .size_full()
            .flex()
            .flex_col()
            .bg(rgb(t.bg))
            .text_color(rgb(t.ink))
            .on_key_down(|e, w, _| {
                if e.keystroke.key == "escape"
                    || (e.keystroke.modifiers.platform && e.keystroke.key == "w")
                {
                    w.remove_window();
                }
            })
            .child(
                t.header()
                    .relative()
                    .on_mouse_down(MouseButton::Left, |_, w, _| w.start_window_move()),
            )
            .child(
                div()
                    .p(px(24.))
                    .flex_1()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .child(
                        div()
                            .text_size(px(18.))
                            .font_weight(FontWeight::BOLD)
                            .child(title),
                    )
                    .child(
                        div()
                            .text_size(px(14.))
                            .line_height(px(20.))
                            .text_color(rgb(t.muted))
                            .child(info),
                    )
                    .child(div().flex_1())
                    .child(actions),
            )
    }
}

pub async fn check_sample(cx: &mut AsyncApp) -> anyhow::Result<()> {
    let path = PathBuf::from("Even vastleggen Native.app");
    let handle = create(Some(path), false, false, cx).await?;
    anyhow::ensure!(cx.update(existing) == Some(handle));
    #[cfg(feature = "visual-test")]
    crate::demo::snapshot(handle.into(), cx, "screen-access.png")?;
    anyhow::ensure!(close(cx) && !close(cx));
    Ok(())
}
