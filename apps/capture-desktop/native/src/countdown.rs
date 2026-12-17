//! The self-timer: a small count in the middle of the screen under the mouse.
//! Clicking it cancels the capture. It closes before the screenshot is taken.
use crate::Event;
use async_channel::Sender;
use gpui::{prelude::*, *};
use std::time::{Duration, Instant};

pub struct Countdown {
    left: u8,
}

impl Render for Countdown {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let tr = cx.global::<crate::Services>().prefs.tr();
        div()
            .id("countdown")
            .size_full()
            .font_family("Inter")
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(2.))
            .rounded(px(22.))
            .bg(rgba(0x1c1c1ee8))
            .text_color(rgb(0xffffff))
            .cursor_pointer()
            .child(
                div()
                    .text_size(px(60.))
                    .line_height(px(66.))
                    .font_weight(FontWeight::BOLD)
                    .font_features(FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)])))
                    .child(self.left.to_string()),
            )
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(rgb(0xa1a1a1))
                    .child(tr("Klik om te stoppen", "Click to cancel")),
            )
            .on_click(|_, w, _| w.remove_window())
    }
}

/// Count down, then ask the controller for the capture `id` (as the tray menu
/// would). Closing the window first cancels it.
pub async fn start(
    seconds: u8,
    id: &'static str,
    tx: Sender<Event>,
    show: bool,
    cx: &mut AsyncApp,
) -> anyhow::Result<WindowHandle<Countdown>> {
    let options = cx.update(|cx| {
        let display = crate::cursor_display(cx);
        let frame = display
            .as_ref()
            .map(|d| d.visible_bounds())
            .unwrap_or_default();
        WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(Bounds::centered_at(
                frame.center(),
                size(px(150.), px(150.)),
            ))),
            display_id: display.map(|d| d.id()),
            kind: WindowKind::PopUp,
            focus: false,
            show,
            is_movable: false,
            is_resizable: false,
            is_minimizable: false,
            titlebar: None,
            window_background: WindowBackgroundAppearance::Transparent,
            ..Default::default()
        }
    });
    let handle = cx
        .open_window(options, move |_, cx| {
            cx.new(|_| Countdown { left: seconds })
        })
        .await?;
    cx.spawn(async move |cx| {
        for n in (1..=seconds).rev() {
            let shown = handle.update(cx, |s, _, cx| {
                s.left = n;
                cx.notify();
            });
            if shown.is_err() {
                return;
            }
            cx.background_executor().timer(Duration::from_secs(1)).await;
        }
        if handle.update(cx, |_, w, _| w.remove_window()).is_ok() {
            let _ = tx.try_send(Event::Menu(id.into(), Instant::now()));
        }
    })
    .detach();
    Ok(handle)
}

pub async fn check_sample(cx: &mut AsyncApp) -> anyhow::Result<()> {
    let (tx, rx) = async_channel::unbounded();
    let handle = start(1, "area", tx.clone(), false, cx).await?;
    #[cfg(feature = "visual-test")]
    crate::demo::snapshot(handle.into(), cx, "countdown-test.png")?;
    let _ = handle;
    let event = rx.recv().await?;
    anyhow::ensure!(
        matches!(event, Event::Menu(ref id, _) if id == "area"),
        "The timer did not start the capture"
    );
    // Clicking the count cancels: no capture follows.
    let handle = start(1, "area", tx, false, cx).await?;
    crate::demo::drag(handle.into(), cx, (75., 75.), (75., 75.))?;
    cx.background_executor()
        .timer(Duration::from_millis(1300))
        .await;
    anyhow::ensure!(rx.try_recv().is_err(), "A cancelled timer still captured");
    Ok(())
}
