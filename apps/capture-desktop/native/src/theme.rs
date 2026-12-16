use crate::{storage::Appearance, Services};
use gpui::{prelude::*, *};

pub const TOP: f32 = 48.;

#[derive(Clone, Copy)]
pub struct Theme {
    pub bg: u32,
    pub surface: u32,
    pub ink: u32,
    pub muted: u32,
    pub edge: u32,
    pub hover: u32,
    pub secondary: u32,
    pub accent: u32,
}
impl Theme {
    pub fn from_window(window: &Window, cx: &App) -> Self {
        Self::new(match cx.global::<Services>().prefs.appearance {
            Appearance::System => matches!(
                window.appearance(),
                WindowAppearance::Dark | WindowAppearance::VibrantDark
            ),
            Appearance::Light => false,
            Appearance::Dark => true,
        })
    }
    fn new(dark: bool) -> Self {
        if dark {
            Self {
                bg: 0x0a0a0a,
                surface: 0x171717,
                ink: 0xfafafa,
                muted: 0xa1a1a1,
                edge: 0x232323,
                hover: 0x262626,
                secondary: 0x27272a,
                accent: 0x973c00,
            }
        } else {
            Self {
                bg: 0xffffff,
                surface: 0xffffff,
                ink: 0x0a0a0a,
                muted: 0x737373,
                edge: 0xe5e5e5,
                hover: 0xf5f5f5,
                secondary: 0xf4f4f5,
                accent: 0xbb4d00,
            }
        }
    }
}

impl Theme {
    pub fn header(self) -> Div {
        div()
            .flex_none()
            .h(px(TOP))
            .bg(rgb(self.bg))
            .pb(px(1.))
            // GPUI paints a parent's border over its children, including the menu.
            .child(
                div()
                    .absolute()
                    .left_0()
                    .right_0()
                    .top(px(TOP - 1.))
                    .h(px(1.))
                    .bg(rgb(self.edge)),
            )
            .flex()
            .items_center()
            .pl(px(if cfg!(target_os = "macos") { 92. } else { 16. }))
            .pr(px(12.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .w(px(119.))
                    .relative()
                    .top(px(0.5))
                    .text_size(px(14.15))
                    .text_color(rgb(self.ink))
                    .font_weight(FontWeight::BOLD)
                    .child("Even vastleggen")
                    .child(div().text_color(rgb(self.accent)).child(".")),
            )
    }
}
pub struct Hint(pub String);
impl Render for Hint {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = Theme::from_window(w, cx);
        div()
            .px(px(8.))
            .py(px(4.))
            .rounded(px(5.))
            .shadow_md()
            .bg(rgb(t.surface))
            .border_1()
            .border_color(rgb(t.edge))
            .text_color(rgb(t.ink))
            .text_size(px(12.))
            .child(self.0.clone())
    }
}
