use super::*;
use crate::icons::icon;

pub const COLORS: [u32; 7] = [
    0xef4444, 0xf07a2b, 0xfacc15, 0x22c55e, 0x3b82f6, 0x111111, 0xffffff,
];
const SIZES: [(&str, f32, f32); 3] = [("Dun", 2., 2.), ("Normaal", 3.5, 4.), ("Dik", 6., 6.)];

use crate::theme::Hint;
impl Editor {
    pub(super) fn toolbar(
        &self,
        width: f32,
        height: f32,
        theme: Theme,
        cx: &mut Context<Self>,
    ) -> Div {
        let tr = cx.global::<Services>().prefs.tr();
        let button = |key: &'static str, tip: String, active: bool, enabled: bool| {
            let open = key == "style" && self.menu;
            let ink = if active {
                theme.accent
            } else if open {
                theme.ink
            } else {
                theme.muted
            };
            let mut item = div()
                .id(key)
                .group(key)
                .size(px(28.))
                .flex()
                .items_center()
                .justify_center()
                .text_color(rgb(ink))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .tooltip(move |_, cx| cx.new(|_| Hint(tip.clone())).into());
            let mut face = div()
                .size(px(26.))
                .rounded(px(7.))
                .flex()
                .items_center()
                .justify_center()
                .when(active, |d| d.bg(rgb(theme.secondary)))
                .when(open, |d| d.bg(rgb(theme.hover)));
            face = match key {
                "n" => face.child(
                    div()
                        .size(px(16.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded_full()
                        .border(px(1.5))
                        .border_color(rgb(ink))
                        .text_size(px(9.))
                        .line_height(px(12.))
                        .font_weight(FontWeight::BOLD)
                        .child("1"),
                ),
                "style" => face.child(
                    div()
                        .size(px(18.))
                        .rounded_full()
                        .bg(rgba((theme.ink << 8) | 51))
                        .flex()
                        .justify_center()
                        .items_center()
                        .child(div().size(px(16.)).rounded_full().bg(rgb(self.color))),
                ),
                _ => face.child(
                    icon(key)
                        .text_color(rgb(ink))
                        .when(enabled && !active, |d| {
                            d.group_hover(key, |d| d.text_color(rgb(theme.ink)))
                        }),
                ),
            };
            if enabled && !self.busy {
                face = face
                    .hover(move |d| d.bg(rgb(if active { theme.secondary } else { theme.hover })));
                item = item
                    .cursor_pointer()
                    .hover(move |d| {
                        if active {
                            d
                        } else {
                            d.text_color(rgb(theme.ink))
                        }
                    })
                    .on_click(cx.listener(move |s, _, w, cx| s.action(key, w, cx)));
            } else {
                item = item.opacity(0.5);
            }
            item.child(face)
        };
        let cmd = if cfg!(target_os = "macos") {
            "⌘"
        } else {
            "Ctrl+"
        };
        let mut tools = div().flex().items_center().gap(px(2.));
        for (tool, key, nl, en) in TOOLS {
            let label = tr(nl, en);
            tools = tools.child(button(
                key,
                format!("{label} ({})", key.to_uppercase()),
                self.tool == tool,
                true,
            ));
        }
        tools = tools
            .child(div().h(px(20.)).w(px(1.)).bg(rgb(theme.edge)).mx(px(6.)))
            .child(
                div()
                    .relative()
                    .child(button(
                        "style",
                        tr("Kleur en dikte", "Colour and thickness").into(),
                        false,
                        true,
                    ))
                    .when(self.menu, |wrap| {
                        wrap.child(self.style_menu(height, theme, cx))
                    }),
            )
            .child(button(
                "undo",
                format!("{} ({cmd}Z)", tr("Ongedaan maken", "Undo")),
                false,
                self.doc.can_undo(),
            ))
            .child(button(
                "redo",
                format!("{} ({cmd}⇧Z)", tr("Opnieuw", "Redo")),
                false,
                self.doc.can_redo(),
            ));
        let mut header = theme
            .header()
            .absolute()
            .top_0()
            .left_0()
            .right_0()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|s, e: &MouseDownEvent, w, cx| {
                    if s.menu {
                        s.menu = false;
                        cx.notify();
                        return;
                    }
                    s.finish();
                    cx.notify();
                    if e.click_count == 2 {
                        w.zoom_window();
                    } else {
                        w.start_window_move();
                    }
                }),
            );
        if width >= 1024. {
            header = header.child(
                div()
                    .ml(px(8.))
                    .text_color(rgb(theme.muted))
                    .font_features(FontFeatures(Arc::new(vec![("tnum".into(), 1)])))
                    .text_size(px(12.))
                    .child(format!("{} × {}", self.photo.width, self.photo.height)),
            );
        }
        header
            .child(div().flex_1())
            .child(tools)
            .child(div().flex_1())
            .child(
                div()
                    .flex()
                    .gap(px(4.))
                    .child(button(
                        "save",
                        format!("{} ({cmd}S)", tr("Opslaan", "Save")),
                        false,
                        true,
                    ))
                    .child(button(
                        "copy",
                        format!("{} ({cmd}C)", tr("Kopiëren", "Copy")),
                        false,
                        true,
                    )),
            )
    }

    pub(super) fn style_menu(&self, height: f32, t: Theme, cx: &Context<Self>) -> impl IntoElement {
        let tr = cx.global::<Services>().prefs.tr();
        let label = |title: &'static str| {
            div()
                .h(px(24.))
                .flex()
                .items_center()
                .px(px(8.))
                .text_size(px(12.))
                .text_color(rgb(t.muted))
                .font_weight(FontWeight::MEDIUM)
                .child(title)
        };
        let mut swatches = div().flex().h(px(28.)).px(px(8.)).justify_between();
        for (i, color) in COLORS.into_iter().enumerate() {
            let selected = color == self.color;
            swatches = swatches.child(
                div()
                    .id(("color", i))
                    .size(px(20.))
                    .relative()
                    .cursor_pointer()
                    .child(
                        div()
                            .absolute()
                            .left(px(-3.))
                            .top(px(-3.))
                            .size(px(26.))
                            .rounded_full()
                            .when(selected, |d| d.border_2().border_color(rgb(t.accent))),
                    )
                    .child(
                        div()
                            .absolute()
                            .left(px(-1.))
                            .top(px(-1.))
                            .size(px(22.))
                            .rounded_full()
                            .bg(rgba((t.ink << 8) | 38))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(div().size(px(20.)).rounded_full().bg(rgb(color))),
                    )
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.color = color;
                        s.style(true);
                        cx.notify();
                    })),
            );
        }
        let mut choices = div()
            .flex()
            .flex_col()
            .flex_none()
            .p(px(4.))
            .child(label(tr("Kleur", "Colour")))
            .child(swatches)
            .child(div().my(px(4.)).mx(px(-4.)).h(px(1.)).bg(rgb(t.edge)))
            .child(label(tr("Dikte", "Thickness")));
        for (i, (name, weight, thickness)) in SIZES.into_iter().enumerate() {
            let current = weight == self.weight;
            let color = if current { t.accent } else { t.ink };
            choices = choices.child(
                div()
                    .id(("weight", i))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .px(px(8.))
                    .h(px(32.))
                    .rounded(px(6.))
                    .text_size(px(14.))
                    .text_color(rgb(color))
                    .when(self.menu_row == Some(i), |d| d.bg(rgb(t.hover)))
                    .hover(|d| d.bg(rgb(t.hover)))
                    .on_click(cx.listener(move |s, _, _, cx| s.choose_size(i, cx)))
                    .child(
                        div()
                            .w(px(20.))
                            .h(px(thickness))
                            .rounded_full()
                            .bg(rgb(color)),
                    )
                    .child(tr(name, ["Thin", "Medium", "Thick"][i])),
            );
        }
        div()
            .id("style-menu")
            .absolute()
            .right_0()
            .top(px(32.))
            .w(px(192.))
            .max_h(px((height - 46.).max(60.)))
            .overflow_y_scroll()
            .bg(rgb(t.surface))
            .rounded(px(10.))
            .shadow_lg()
            .occlude()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(choices)
    }
    pub(super) fn choose_size(&mut self, i: usize, cx: &mut Context<Self>) {
        self.weight = SIZES[i].1;
        self.style(false);
        self.menu = false;
        cx.notify();
    }
    pub(super) fn menu_key(&mut self, key: &str, cx: &mut Context<Self>) {
        match key {
            "down" | "tab" => self.menu_row = Some(self.menu_row.map_or(0, |i| (i + 1) % 3)),
            "up" => self.menu_row = Some(self.menu_row.map_or(2, |i| (i + 2) % 3)),
            "enter" | "return" | "space" => {
                if let Some(i) = self.menu_row {
                    self.choose_size(i, cx);
                }
            }
            "escape" => self.menu = false,
            _ => return,
        }
        cx.notify();
    }
    pub(super) fn toast(&self, t: Theme) -> impl IntoElement {
        let message = self.message.as_ref().unwrap();
        div()
            .absolute()
            .bottom(px(24.))
            .left_0()
            .right_0()
            .flex()
            .justify_center()
            .child(
                div()
                    .w(px(356.))
                    .bg(rgb(t.bg))
                    .rounded(px(8.))
                    .px(px(16.))
                    .py(px(14.))
                    .text_size(px(13.))
                    .text_color(rgb(t.ink))
                    .shadow_lg()
                    .border_1()
                    .border_color(rgb(t.edge))
                    .child(message.clone()),
            )
    }
}
