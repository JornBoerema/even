//! Toasts: what happened, in a line, at the bottom of the window.
//!
//! A dark pill in the middle, come up from under the window's edge: a round sign at the left that closes it, the
//! words, and at most one thing to do about it at the right. It goes by
//! itself; what went wrong stays longer, as it takes longer to read.
//!
//! Show one with `ui::toast`, `ui::toast_error` or `ui::toast_with`. The
//! shell draws them over everything else (`layer`).

use std::rc::Rc;
use std::time::Duration;

use gpui_kit::prelude::*;
use gpui_kit::*;

use crate::theme;

/// No more than this many at once: an older one makes room.
const MOST: usize = 3;
const COMING: Duration = Duration::from_millis(320);
const GOING: Duration = Duration::from_millis(220);
/// How far under its place a toast starts and ends: from under the window's edge.
const RISE: f32 = 84.;

type Run = Rc<dyn Fn(&mut Window, &mut App)>;

struct Toast {
    id: u64,
    message: SharedString,
    error: bool,
    action: Option<(SharedString, Run)>,
    going: bool,
}

#[derive(Default)]
pub struct Toasts {
    shown: Vec<Toast>,
    next: u64,
}

struct Host(Entity<Toasts>);

impl Global for Host {}

fn host(cx: &mut App) -> Entity<Toasts> {
    if let Some(host) = cx.try_global::<Host>() {
        return host.0.clone();
    }
    let toasts = cx.new(|_| Toasts::default());
    cx.set_global(Host(toasts.clone()));
    toasts
}

/// Shows a toast. `action` is a word and what it does, as "Undo".
pub fn show(message: SharedString, error: bool, action: Option<(SharedString, Run)>, cx: &mut App) {
    host(cx).update(cx, |toasts, cx| toasts.show(message, error, action, cx));
}

/// Takes every toast away at once: the vault closed, they are about what was in it.
pub fn clear(cx: &mut App) {
    host(cx).update(cx, |toasts, cx| {
        toasts.shown.clear();
        cx.notify();
    });
}

/// Where the toasts are drawn: the last child of the window's root.
pub fn layer(cx: &mut App) -> Div {
    div()
        .absolute()
        .bottom(px(28.))
        .left_0()
        .right_0()
        .px(px(24.))
        .flex()
        .justify_center()
        .child(host(cx))
}

/// `EVEN_DEMO_TOAST` keeps a toast, still and whole, to look at (scripts/shot.sh):
/// a window behind the others draws no frames, so nothing moves there.
fn kept() -> bool {
    cfg!(debug_assertions) && std::env::var_os("EVEN_DEMO_TOAST").is_some()
}

/// How long one stays: longer for more words, for a mistake and for a choice.
fn stay(message: &str, error: bool, action: bool) -> Duration {
    let reading = 3200 + 45 * message.chars().count() as u64;
    let more = if error || action { 2000 } else { 0 };
    Duration::from_millis((reading + more).min(12_000))
}

impl Toasts {
    fn show(
        &mut self,
        message: SharedString,
        error: bool,
        action: Option<(SharedString, Run)>,
        cx: &mut Context<Self>,
    ) {
        // The same words twice in a row are one toast, not a pile.
        self.shown.retain(|toast| toast.message != message);
        while self.shown.len() >= MOST {
            self.shown.remove(0);
        }
        let id = self.next;
        self.next += 1;
        let stay = stay(&message, error, action.is_some());
        self.shown.push(Toast {
            id,
            message,
            error,
            action,
            going: false,
        });
        cx.notify();
        if kept() {
            return;
        }
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(stay).await;
            let _ = this.update(cx, |this, cx| this.dismiss(id, cx));
        })
        .detach();
    }

    /// Lets one fade, then takes it away.
    fn dismiss(&mut self, id: u64, cx: &mut Context<Self>) {
        let Some(toast) = self.shown.iter_mut().find(|toast| toast.id == id && !toast.going) else {
            return;
        };
        toast.going = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(GOING).await;
            let _ = this.update(cx, |this, cx| {
                this.shown.retain(|toast| toast.id != id);
                cx.notify();
            });
        })
        .detach();
    }

    fn render_toast(&self, toast: &Toast, cx: &mut Context<Self>) -> impl IntoElement {
        let id = toast.id;
        let white = rgba(0xffffffff);
        // The round sign: a tick for done, a cross for not. Either closes the toast.
        let sign = div()
            .id(("toast-close", id))
            .flex_none()
            .size(px(32.))
            .rounded_full()
            .border_1()
            .border_color(rgba(0xffffff38))
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .hover(|el| el.bg(rgba(0xffffff1f)))
            .child(
                theme::hi(if toast.error { "cancel-01" } else { "tick-02" })
                    .size(px(15.))
                    .text_color(white),
            )
            .on_click(cx.listener(move |this, _, _, cx| this.dismiss(id, cx)));
        let action = toast.action.clone().map(|(label, run)| {
            div()
                .id(("toast-action", id))
                .flex_none()
                .h(px(32.))
                .px(px(14.))
                .rounded_full()
                .bg(white)
                .text_color(rgba(0x141416ff))
                .text_size(px(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .flex()
                .items_center()
                .cursor_pointer()
                .hover(|el| el.bg(rgba(0xffffffd9)))
                .child(label)
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.dismiss(id, cx);
                    run(window, cx);
                }))
        });
        let wide = action.is_some();
        let pill = div()
            .id(("toast", id))
            .occlude()
            .max_w(px(560.))
            .min_h(px(52.))
            .pl(px(10.))
            .pr(px(if wide { 10. } else { 22. }))
            .py(px(10.))
            .flex()
            .items_center()
            .gap(px(12.))
            // A pill at one line; at more lines the same corners make a soft box.
            .rounded(px(26.))
            .bg(rgba(if theme::is_dark() { 0x2e2e33ff } else { 0x18181bff }))
            .border_1()
            .border_color(rgba(if theme::is_dark() { 0xffffff1f } else { 0x00000000 }))
            .shadow_lg()
            .text_color(white)
            .text_size(px(14.))
            .font_weight(FontWeight::MEDIUM)
            .child(sign)
            .child(div().min_w_0().line_height(px(20.)).child(toast.message.clone()))
            .children(action.map(|action| div().flex_none().pl(px(8.)).child(action)));
        // It comes up from under the window's edge and goes back down there.
        if kept() {
            pill.into_any_element()
        } else if toast.going {
            pill.with_animation(
                ("toast-out", id),
                Animation::new(GOING).with_easing(quadratic),
                |pill, delta| pill.opacity(1. - delta).relative().top(px(delta * RISE)),
            )
            .into_any_element()
        } else {
            pill.with_animation(
                ("toast-in", id),
                Animation::new(COMING).with_easing(ease_out_quint()),
                |pill, delta| pill.opacity(delta.min(1.)).relative().top(px((1. - delta) * RISE)),
            )
            .into_any_element()
        }
    }
}

impl Render for Toasts {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let toasts: Vec<_> = self.shown.iter().map(|toast| self.render_toast(toast, cx)).collect();
        div()
            .flex()
            .flex_col()
            .items_center()
            .gap(px(8.))
            .font_family(theme::FONT)
            .children(toasts)
    }
}

#[cfg(test)]
mod tests {
    use super::stay;

    #[test]
    fn a_mistake_and_more_words_stay_longer() {
        assert!(stay("Saved", true, false) > stay("Saved", false, false));
        assert!(stay("Saved", false, true) > stay("Saved", false, false));
        assert!(stay(&"word ".repeat(20), false, false) > stay("Saved", false, false));
        assert_eq!(stay(&"word ".repeat(2000), true, true).as_millis(), 12_000);
    }
}
