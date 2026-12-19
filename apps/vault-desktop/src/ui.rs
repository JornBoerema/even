//! The building blocks, as packages/ui has them on the web: buttons, the
//! floating panel, sidebar rows, settings sections, dialogs, fields, tooltips
//! and toasts. Each takes the look from the web's classes named in its comment.
//!
//! For menus, switches and checkboxes use gpui-component
//! (`gpui_kit::component`): it reads Even's colours from `theme::apply`.
//! Never a native dropdown: a select is [`select`].

use gpui_kit::component::input::{Input, InputState, Textarea, TextareaState};
use gpui_kit::component::tooltip::Tooltip;
use gpui_kit::prelude::*;
use gpui_kit::*;

use crate::i18n::t;
use crate::theme;

/// The web's Button variants (packages/ui/src/components/button.tsx).
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Variant {
    /// Filled with the brand colour.
    Primary,
    /// An edge, no fill.
    Outline,
    /// Nothing until hovered.
    Ghost,
    /// For what cannot be undone.
    Destructive,
}

/// A button, 32 points tall (the web's default size). `.on_click(…)` it;
/// `.opacity(0.5)` and no handler when disabled (see [`disabled`]).
pub fn button(id: impl Into<ElementId>, label: impl Into<SharedString>, variant: Variant) -> Stateful<Div> {
    button_base(id, variant)
        .h(px(32.))
        .px(px(12.))
        .gap(px(6.))
        .text_size(px(13.))
        .child(label.into())
}

/// A button with a sign before its label.
pub fn button_with_icon(
    id: impl Into<ElementId>,
    icon: &str,
    label: impl Into<SharedString>,
    variant: Variant,
) -> Stateful<Div> {
    button_base(id, variant)
        .h(px(32.))
        .pl(px(10.))
        .pr(px(12.))
        .gap(px(6.))
        .text_size(px(13.))
        .child(theme::hi(icon).text_color(variant_foreground(variant)))
        .child(label.into())
}

/// A square button with only a sign: the web's `size="icon-sm"` (28 points).
/// Give it a tooltip that names it.
pub fn icon_button(id: impl Into<ElementId>, icon: &str) -> Stateful<Div> {
    button_base(id, Variant::Ghost)
        .size(px(28.))
        .child(theme::hi(icon).text_color(theme::muted()))
}

/// As [`icon_button`], small enough for a line of small text: the button and its sign in points.
pub fn icon_button_sized(id: impl Into<ElementId>, icon: &str, size: f32, sign: f32) -> Stateful<Div> {
    button_base(id, Variant::Ghost)
        .size(px(size))
        .rounded(theme::RADIUS_SM)
        .child(theme::hi(icon).size(px(sign)).text_color(theme::muted()))
}

/// As [`icon_button`], with the sign in a colour of its own (a starred favourite).
pub fn icon_button_in(id: impl Into<ElementId>, icon: &str, color: Rgba) -> Stateful<Div> {
    button_base(id, Variant::Ghost)
        .size(px(28.))
        .child(theme::hi(icon).text_color(color))
}

fn variant_foreground(variant: Variant) -> Rgba {
    match variant {
        Variant::Primary => theme::primary_foreground(),
        Variant::Destructive => theme::danger(),
        _ => theme::foreground(),
    }
}

fn button_base(id: impl Into<ElementId>, variant: Variant) -> Stateful<Div> {
    let base = div()
        .id(id)
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(theme::RADIUS_MD)
        .font_weight(FontWeight::MEDIUM)
        .text_color(variant_foreground(variant))
        .cursor_pointer();
    match variant {
        Variant::Primary => base
            .bg(theme::primary())
            .hover(|el| el.bg(theme::with_alpha(theme::primary(), 0.9))),
        Variant::Outline => base
            .border_1()
            .border_color(theme::input())
            .bg(theme::background())
            .hover(|el| el.bg(theme::muted_bg())),
        Variant::Ghost => base.hover(|el| el.bg(theme::muted_bg())),
        Variant::Destructive => base
            .bg(theme::mix(theme::danger(), 10.))
            .hover(|el| el.bg(theme::mix(theme::danger(), 20.))),
    }
}

/// How a button looks while it can't be pressed. Leave its handler off too.
pub fn disabled<E: Styled>(element: E) -> E {
    element.opacity(0.5).cursor_default()
}

/// A tooltip with plain text: `.tooltip(ui::tip("Archive"))`.
pub fn tip(text: impl Into<SharedString>) -> impl Fn(&mut Window, &mut App) -> AnyView + 'static {
    let text: SharedString = text.into();
    move |window, cx| Tooltip::new(text.clone()).build(window, cx)
}

/// The web's `.floating-panel`: the raised surface of sidebars and panes.
pub fn floating_panel() -> Div {
    div()
        .bg(theme::sidebar())
        .rounded(theme::RADIUS)
        .border_1()
        .border_color(theme::border())
        .shadow_sm()
        .overflow_hidden()
}

/// The web's `.list-sidebar`: a floating panel 248 wide with the sidebar's padding.
/// Put it in a column with `m(px(8.))` around, as [`sidebar_shell`] does.
pub fn list_sidebar() -> Div {
    floating_panel()
        .w(px(248.))
        .flex_none()
        .flex()
        .flex_col()
        .gap(px(8.))
        .pt(px(22.))
        .px(px(16.))
        .pb(px(16.))
}

/// The web's `.list-link`: a sidebar row with a sign and a label. Add a count
/// or shortcut with [`list_count`] as a further child.
/// The sign keeps `color`, chosen or not: each kind of item has its own.
pub fn list_link(
    id: impl Into<ElementId>,
    icon: &str,
    color: Rgba,
    label: impl Into<SharedString>,
    selected: bool,
) -> Stateful<Div> {
    list_row(id, selected)
        .child(theme::hi(icon).size(px(17.)).text_color(color))
        .child(div().flex_1().min_w_0().truncate().child(label.into()))
}

/// "Restart to update", once a new version waits: the web's `.shell-update`, in
/// the accent so it is seen without shouting.
pub fn update_row(version: String, installing: bool) -> Stateful<Div> {
    let row = div()
        .id("update")
        .flex()
        .flex_none()
        .items_center()
        .gap(px(8.))
        .w_full()
        .px(px(10.))
        .py(px(7.))
        .rounded(theme::RADIUS)
        .bg(theme::mix(theme::primary_mark(), 14.))
        .text_size(px(13.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(theme::primary_mark())
        .child(theme::hi("refresh").size(px(16.)).text_color(theme::primary_mark()))
        .child(div().flex_1().min_w_0().truncate().child(if installing {
            t("Restarting…", "Herstarten…")
        } else {
            t("Restart to update", "Herstart voor update")
        }))
        .child(
            div()
                .text_size(px(12.))
                .font_weight(FontWeight::NORMAL)
                .opacity(0.7)
                .child(version),
        );
    if installing {
        disabled(row)
    } else {
        row.cursor_pointer()
            .hover(|el| el.bg(theme::mix(theme::primary_mark(), 22.)))
    }
}

/// The small word above a group of rows, in the sidebar and in the list.
pub fn section_label(text: impl Into<SharedString>) -> Div {
    div()
        .flex_none()
        .px(px(10.))
        .pt(px(14.))
        .pb(px(4.))
        .text_size(px(11.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(theme::faint())
        .child(text.into())
}

/// A `.list-link` without the sign, for rows that draw their own start.
pub fn list_row(id: impl Into<ElementId>, selected: bool) -> Stateful<Div> {
    div()
        .id(id)
        .flex()
        .flex_none()
        .items_center()
        .gap(px(10.))
        .w_full()
        .min_h(px(34.))
        .px(px(10.))
        .py(px(6.))
        .text_size(px(14.))
        .rounded(theme::RADIUS)
        .cursor_pointer()
        .when(selected, |el| el.bg(theme::accent()).font_weight(FontWeight(550.)))
        .when(!selected, |el| el.hover(|el| el.bg(theme::muted_bg())))
}

/// The web's `.list-count`: a number at the end of a sidebar row.
pub fn list_count(count: impl Into<SharedString>) -> Div {
    div()
        .flex_none()
        .ml_auto()
        .text_size(px(12.))
        .text_color(theme::muted())
        .child(count.into())
}

/// A key or shortcut, as the web's `<kbd>` in menus and hints.
pub fn kbd(keys: impl Into<SharedString>) -> Div {
    div()
        .flex_none()
        .px(px(5.))
        .h(px(18.))
        .flex()
        .items_center()
        .rounded(px(4.))
        .bg(theme::muted_bg())
        .text_size(px(11.))
        .text_color(theme::muted())
        .child(keys.into())
}

/// The web's SettingsSection: a title, perhaps a description, then one card
/// of rows. `rows` are [`settings_row`]s; lines between them are drawn here.
pub fn settings_section(
    title: impl Into<SharedString>,
    description: Option<SharedString>,
    rows: Vec<AnyElement>,
) -> Div {
    settings_section_with(title, description, None, false, rows)
}

/// As [`settings_section`], with a control at the right of the heading (an
/// add button) and the danger look for what cannot be undone.
pub fn settings_section_with(
    title: impl Into<SharedString>,
    description: Option<SharedString>,
    action: Option<AnyElement>,
    destructive: bool,
    rows: Vec<AnyElement>,
) -> Div {
    let count = rows.len();
    div()
        .flex()
        .flex_col()
        .gap(px(12.))
        .child(
            div()
                .flex()
                .items_end()
                .justify_between()
                .gap(px(16.))
                .px(px(4.))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(4.))
                        .min_w_0()
                        .child(
                            div()
                                .text_size(px(16.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .when(destructive, |el| el.text_color(theme::danger()))
                                .child(title.into()),
                        )
                        .when_some(description, |el, description| {
                            el.child(div().text_size(px(14.)).text_color(theme::muted()).child(description))
                        }),
                )
                .when_some(action, |el, action| el.child(div().flex_none().child(action))),
        )
        .child(
            div()
                .flex()
                .flex_col()
                .rounded(theme::RADIUS)
                .bg(theme::card())
                .border_1()
                .border_color(theme::border())
                .overflow_hidden()
                .children(rows.into_iter().enumerate().map(move |(index, row)| {
                    div()
                        .when(index + 1 < count, |el| el.border_b_1().border_color(theme::border()))
                        .child(row)
                })),
        )
}

/// The web's SettingsRow: what the setting is on the left, its control on the right.
pub fn settings_row(
    title: impl Into<SharedString>,
    description: Option<SharedString>,
    control: impl IntoElement,
) -> Div {
    div()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(24.))
        .px(px(20.))
        .py(px(16.))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(4.))
                .min_w_0()
                .flex_1()
                .child(
                    div()
                        .text_size(px(14.))
                        .font_weight(FontWeight::MEDIUM)
                        .child(title.into()),
                )
                .when_some(description, |el, description| {
                    el.child(div().text_size(px(14.)).text_color(theme::muted()).child(description))
                }),
        )
        .child(div().flex().flex_none().items_center().gap(px(8.)).child(control))
}

/// A sign that turns while something loads (the web's spinning Loading03Icon).
pub fn spinner() -> impl IntoElement {
    theme::hi("loading-03").text_color(theme::muted()).with_animation(
        "spin",
        Animation::new(std::time::Duration::from_secs(1)).repeat(),
        |icon, delta| icon.with_transformation(Transformation::rotate(percentage(delta))),
    )
}

/// A toast at the bottom of the window: what happened, in a line (src/toast.rs).
pub fn toast(message: impl Into<SharedString>, _: &mut Window, cx: &mut App) {
    crate::toast::show(message.into(), false, None, cx);
}

/// A toast for what went wrong.
pub fn toast_error(message: impl Into<SharedString>, _: &mut Window, cx: &mut App) {
    crate::toast::show(message.into(), true, None, cx);
}

/// A toast with one thing to do about it at the right, as "Undo".
pub fn toast_with(
    message: impl Into<SharedString>,
    action: impl Into<SharedString>,
    run: impl Fn(&mut Window, &mut App) + 'static,
    cx: &mut App,
) {
    crate::toast::show(message.into(), false, Some((action.into(), std::rc::Rc::new(run))), cx);
}

/// One choice in a [`select`].
#[derive(Clone)]
pub struct SelectOption {
    label: SharedString,
    selected: bool,
}

impl SelectOption {
    pub fn new(label: impl Into<SharedString>) -> Self {
        Self {
            label: label.into(),
            selected: false,
        }
    }

    pub fn selected(mut self, selected: bool) -> Self {
        self.selected = selected;
        self
    }
}

/// The web's Select (never the system's dropdown): a button with the chosen
/// option that opens a menu of them. `on_pick` gets the option's index.
/// 160 wide, as the web's `w-40`; `.w(…)` on the result changes it.
pub fn select(
    id: impl Into<ElementId>,
    options: Vec<SelectOption>,
    on_pick: impl Fn(usize, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    use gpui_kit::component::button::Button;
    use gpui_kit::component::menu::{DropdownMenu as _, PopupMenuItem};

    let current = options
        .iter()
        .find(|option| option.selected)
        .map(|option| option.label.clone())
        .unwrap_or_default();
    let on_pick = std::rc::Rc::new(on_pick);
    Button::new(id)
        .outline()
        .label(current)
        .dropdown_caret(true)
        .w(px(160.))
        .justify_between()
        .dropdown_menu(move |mut menu, _, _| {
            menu = menu.min_w(px(160.));
            for (index, option) in options.iter().enumerate() {
                let on_pick = on_pick.clone();
                let item = PopupMenuItem::new(option.label.clone()).checked(option.selected);
                menu = menu.item(item.on_click(move |_, window, cx| on_pick(index, window, cx)));
            }
            menu
        })
}

/// The web's `.brand`: the sign, the name and the dot.
/// The app's mark in its tile, `size` points wide. A picture of
/// assets/brand/inloggen.svg, which has colours a one-colour sign can't carry:
///   rsvg-convert -w 192 -h 192 assets/brand/inloggen.svg -o assets/brand/inloggen.png
pub fn brand_mark(size: f32) -> Img {
    static MARK: std::sync::OnceLock<std::sync::Arc<RenderImage>> = std::sync::OnceLock::new();
    let mark = MARK.get_or_init(|| {
        let bytes = crate::assets::Assets
            .load("brand/inloggen.png")
            .ok()
            .flatten()
            .unwrap_or_default();
        let mut picture = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
            .map(|picture| picture.into_rgba8())
            .unwrap_or_else(|_| image::RgbaImage::new(1, 1));
        // GPUI draws blue first.
        for pixel in picture.pixels_mut() {
            pixel.0.swap(0, 2);
        }
        std::sync::Arc::new(RenderImage::new([image::Frame::new(picture)]))
    });
    img(mark.clone()).size(px(size)).flex_none()
}

pub fn brand(name: impl Into<SharedString>) -> Div {
    div()
        .flex()
        .items_center()
        .gap(px(10.))
        .text_size(px(17.))
        .font_weight(FontWeight(650.))
        .child(brand_mark(26.))
        .child(
            div()
                .flex()
                .child(name.into())
                .child(div().text_color(theme::primary_mark()).child(".")),
        )
}

/// The ring the web draws round popovers and dialogs (`ring-foreground/5`, 10 in the dark).
pub fn ring() -> Rgba {
    theme::mix(theme::foreground(), if theme::is_dark() { 10. } else { 5. })
}

// ─── Dialog (packages/ui dialog.tsx, alert-dialog.tsx) ──────────────────────

/// `DialogContent`: the raised box, 448 wide, 24 of room, 24 between its parts.
pub fn dialog_panel(id: impl Into<ElementId>, window: &Window) -> Stateful<Div> {
    let width = (window.viewport_size().width - px(32.)).min(px(448.));
    div()
        .id(id)
        .occlude()
        .relative()
        .flex()
        .flex_col()
        .gap(px(24.))
        .w(width)
        .p(px(24.))
        .rounded(theme::RADIUS_XL)
        .bg(theme::popover())
        .border_1()
        .border_color(ring())
        .shadow_xl()
        .font_family(theme::FONT)
        .text_size(px(14.))
        .text_color(theme::foreground())
}

/// `DialogHeader` with its title and the quieter line under it. `large`: an
/// alert dialog's 18-point title.
pub fn dialog_header(title: impl Into<SharedString>, description: Option<SharedString>, large: bool) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(
            div()
                .text_size(px(if large { 18. } else { 16. }))
                .font_weight(FontWeight::MEDIUM)
                .child(title.into()),
        )
        .when_some(description, |el, description| {
            el.child(div().text_size(px(14.)).text_color(theme::muted()).child(description))
        })
}

/// `DialogFooter`: the buttons, at the right.
pub fn dialog_footer() -> Div {
    div().flex().justify_end().gap(px(8.))
}

// ─── Input (input.tsx) ──────────────────────────────────────────────────────

/// A gpui-component field as the web's Input: 32 tall, the quiet fill, no
/// edge until it has the keyboard.
pub fn field(input: &Entity<InputState>, window: &Window, cx: &App) -> Div {
    field_with(input, false, window, cx)
}

/// As [`field`]; `readonly` for text to select and copy only.
pub fn field_with(input: &Entity<InputState>, readonly: bool, window: &Window, cx: &App) -> Div {
    let focused = input.read(cx).focus_handle(cx).is_focused(window);
    div()
        .flex()
        .items_center()
        .h(px(32.))
        .w_full()
        .min_w_0()
        .rounded(theme::RADIUS_MD)
        .border_1()
        .border_color(if focused {
            theme::ring()
        } else {
            theme::with_alpha(theme::ring(), 0.)
        })
        .bg(theme::mix(theme::input(), 50.))
        .text_size(px(14.))
        .child(Input::new(input).appearance(false).readonly(readonly))
}

// ─── Alert (alert.tsx) ──────────────────────────────────────────────────────

/// A bordered card with a title and what to do about it; all in the danger
/// colour for what went wrong.
pub fn alert(title: Option<SharedString>, body: impl IntoElement, destructive: bool) -> Div {
    div()
        .flex()
        .flex_col()
        .flex_none()
        .gap(px(2.))
        .w_full()
        .rounded(theme::RADIUS)
        .border_1()
        .border_color(theme::border())
        .bg(theme::card())
        .px(px(16.))
        .py(px(12.))
        .text_size(px(14.))
        .when(destructive, |el| el.text_color(theme::danger()))
        .when_some(title, |el, title| {
            el.child(div().font_weight(FontWeight::MEDIUM).child(title))
        })
        .child(
            div()
                .text_color(if destructive {
                    theme::with_alpha(theme::danger(), 0.9)
                } else {
                    theme::muted()
                })
                .child(body),
        )
}

// ─── What the vault adds (apps/vault-web/src/vault.css) ─────────────────────

/// A field for a secret: dots, with the eye that shows it. `mono` once it can be read.
pub fn secret_field(input: &Entity<InputState>, window: &Window, cx: &App) -> Div {
    let state = input.read(cx);
    let focused = state.focus_handle(cx).is_focused(window);
    let shown = !state.presentation().is_masked();
    field_shell(focused)
        .when(shown, |el| el.font_family(theme::MONO))
        .child(Input::new(input).appearance(false).mask_toggle())
}

pub fn field_shell(focused: bool) -> Div {
    div()
        .flex()
        .items_center()
        .h(px(32.))
        .w_full()
        .min_w_0()
        .rounded(theme::RADIUS_MD)
        .border_1()
        .border_color(if focused {
            theme::ring()
        } else {
            theme::with_alpha(theme::ring(), 0.)
        })
        .bg(theme::mix(theme::input(), 50.))
        .text_size(px(14.))
}

/// The web's Textarea: the quiet fill, as tall as its rows.
pub fn area(input: &Entity<TextareaState>, window: &Window, cx: &App) -> Div {
    let focused = input.read(cx).focus_handle(cx).is_focused(window);
    div()
        .w_full()
        .min_w_0()
        .rounded(theme::RADIUS_MD)
        .border_1()
        .border_color(if focused {
            theme::ring()
        } else {
            theme::with_alpha(theme::ring(), 0.)
        })
        .bg(theme::mix(theme::input(), 50.))
        .text_size(px(14.))
        .child(Textarea::new(input).appearance(false))
}

/// One line of a [`form_card`]: a small label above its control, as the lines an
/// item is shown in, with what can be done about it at the right.
pub struct FormRow {
    label: Option<AnyElement>,
    control: AnyElement,
    note: Option<AnyElement>,
    leading: Option<AnyElement>,
    actions: Vec<AnyElement>,
    focus: Option<FocusHandle>,
    focused: bool,
    bare: bool,
}

impl FormRow {
    pub fn new(label: impl Into<SharedString>, control: impl IntoElement) -> Self {
        let label: SharedString = label.into();
        Self {
            label: Some(label.into_any_element()),
            ..Self::bare(control)
        }
    }

    /// Only the control, with the card's own room around it: links.
    pub fn bare(control: impl IntoElement) -> Self {
        Self {
            label: None,
            control: control.into_any_element(),
            note: None,
            leading: None,
            actions: Vec::new(),
            focus: None,
            focused: false,
            bare: false,
        }
    }

    /// The control draws the whole line itself.
    pub fn filled(control: impl IntoElement) -> Self {
        Self {
            bare: true,
            ..Self::bare(control)
        }
    }

    /// A line to type in.
    pub fn text(label: impl Into<SharedString>, input: &Entity<InputState>, window: &Window, cx: &App) -> Self {
        Self::new(label, line_input(input)).typed(input, window, cx)
    }

    /// As [`FormRow::text`], in the letter-by-letter font.
    pub fn mono(label: impl Into<SharedString>, input: &Entity<InputState>, window: &Window, cx: &App) -> Self {
        Self::new(label, div().font_family(theme::MONO).child(line_input(input))).typed(input, window, cx)
    }

    /// A line for a secret: dots, with the eye that shows it.
    pub fn secret(label: impl Into<SharedString>, input: &Entity<InputState>, window: &Window, cx: &App) -> Self {
        let shown = !input.read(cx).presentation().is_masked();
        let line = div()
            .when(shown, |el| el.font_family(theme::MONO))
            .child(line_input(input));
        let (sign, word) = if shown {
            ("view-off", t("Hide", "Verbergen"))
        } else {
            ("view", t("Show", "Tonen"))
        };
        let secret = input.clone();
        let eye = icon_button(("eye", input.entity_id()), sign)
            .tooltip(tip(word))
            .on_click(move |_, window, cx| {
                secret.update(cx, |input, cx| input.set_masked(shown, window, cx));
            });
        Self::new(label, line).typed(input, window, cx).action(eye)
    }

    /// Pressed anywhere, the line gives `input` the keyboard.
    pub fn typed(mut self, input: &Entity<InputState>, window: &Window, cx: &App) -> Self {
        let handle = input.read(cx).focus_handle(cx);
        self.focused |= handle.is_focused(window);
        self.focus = Some(handle);
        self
    }

    /// The label is something to type in as well.
    pub fn typed_label(mut self, label: &Entity<InputState>, window: &Window, cx: &App) -> Self {
        self.focused |= label.read(cx).focus_handle(cx).is_focused(window);
        self.label = Some(
            line_input_of(label, 16.)
                .line_height(px(16.))
                .text_size(px(12.))
                .text_color(theme::muted())
                .into_any_element(),
        );
        self
    }

    pub fn focused(mut self, focused: bool) -> Self {
        self.focused |= focused;
        self
    }

    pub fn note(mut self, note: impl IntoElement) -> Self {
        self.note = Some(note.into_any_element());
        self
    }

    pub fn leading(mut self, sign: impl IntoElement) -> Self {
        self.leading = Some(sign.into_any_element());
        self
    }

    pub fn action(mut self, action: impl IntoElement) -> Self {
        self.actions.push(action.into_any_element());
        self
    }

    fn render(self, place: usize) -> Stateful<Div> {
        let row = div().id(("row", place)).w_full();
        if self.bare {
            return row.child(self.control);
        }
        row.flex()
            .items_center()
            .gap(px(12.))
            .min_h(px(if self.label.is_some() { 56. } else { 44. }))
            .px(px(16.))
            .py(px(if self.label.is_some() { 9. } else { 8. }))
            .when_some(self.focus, |el, focus| {
                el.cursor_text().on_click(move |_, window, cx| focus.focus(window, cx))
            })
            .children(self.leading)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(2.))
                    .children(self.label.map(|label| {
                        div()
                            .text_size(px(12.))
                            .line_height(px(16.))
                            .text_color(if self.focused {
                                theme::primary_mark()
                            } else {
                                theme::muted()
                            })
                            .child(label)
                    }))
                    .child(self.control)
                    .children(self.note.map(|note| div().pt(px(4.)).child(note))),
            )
            .when(!self.actions.is_empty(), |el| {
                el.child(
                    div()
                        .flex()
                        .flex_none()
                        .items_center()
                        .gap(px(2.))
                        .mr(px(-6.))
                        .children(self.actions),
                )
            })
    }
}

/// The lines of a form that belong together, in the card an item is shown in.
pub fn form_card(id: impl Into<ElementId>, rows: Vec<FormRow>) -> Stateful<Div> {
    let last = rows.len().saturating_sub(1);
    // Within the card's edge, so a filled line keeps to its corners.
    let round = theme::RADIUS - px(1.);
    div()
        .id(id)
        .flex()
        .flex_col()
        .rounded(theme::RADIUS)
        .border_1()
        .border_color(theme::border())
        .bg(theme::card())
        .children(rows.into_iter().enumerate().map(move |(place, row)| {
            let focused = row.focused;
            row.render(place)
                .when(place == 0, |el| el.rounded_t(round))
                .when(place == last, |el| el.rounded_b(round))
                .when(place < last, |el| el.border_b_1().border_color(theme::border()))
                .when(focused, |el| el.bg(theme::mix(theme::muted_bg(), 60.)))
        }))
}

/// A field with nothing around it: the line it is on is its edge.
pub fn line_input(input: &Entity<InputState>) -> Input {
    line_input_of(input, 22.).text_size(px(14.))
}

/// As [`line_input`], as tall as the text wants.
pub fn line_input_of(input: &Entity<InputState>, height: f32) -> Input {
    let input = Input::new(input).appearance(false).px(px(0.)).py(px(0.));
    // Not the input's own `h`: that one is for several lines.
    Styled::h(input, px(height)).line_height(px(height))
}

/// What is chosen on a line of a form, with the sign that says it opens
/// something: the trigger of a menu or a calendar.
#[derive(IntoElement)]
pub struct RowTrigger {
    base: Stateful<Div>,
    open: bool,
}

impl RowTrigger {
    /// `empty` stands there, quieter, while nothing is chosen.
    pub fn new(
        id: impl Into<ElementId>,
        value: impl Into<SharedString>,
        empty: impl Into<SharedString>,
        icon: &str,
    ) -> Self {
        let value: SharedString = value.into();
        let (text, color) = if value.is_empty() {
            (empty.into(), theme::muted())
        } else {
            (value, theme::foreground())
        };
        Self {
            base: div()
                .id(id)
                .flex()
                .items_center()
                .gap(px(8.))
                .w_full()
                .h(px(22.))
                .text_size(px(14.))
                .cursor_pointer()
                .focusable()
                .tab_stop(true)
                .child(div().flex_1().min_w_0().truncate().text_color(color).child(text))
                .child(theme::hi(icon).text_color(theme::muted())),
            open: false,
        }
    }

    /// Small and to itself, for beside other text: the vault an item is in.
    pub fn small(id: impl Into<ElementId>, value: impl Into<SharedString>) -> Self {
        Self {
            base: div()
                .id(id)
                .flex()
                .flex_none()
                .items_center()
                .gap(px(4.))
                .px(px(6.))
                .py(px(2.))
                .rounded(theme::RADIUS_SM)
                .text_size(px(13.5))
                .text_color(theme::muted())
                .cursor_pointer()
                .focusable()
                .tab_stop(true)
                .hover(|el| el.bg(theme::muted_bg()).text_color(theme::foreground()))
                .child(value.into())
                .child(theme::hi("arrow-down-01").size(px(14.)).text_color(theme::muted())),
            open: false,
        }
    }
}

impl Styled for RowTrigger {
    fn style(&mut self) -> &mut StyleRefinement {
        self.base.style()
    }
}

impl InteractiveElement for RowTrigger {
    fn interactivity(&mut self) -> &mut Interactivity {
        self.base.interactivity()
    }
}

impl gpui_kit::component::Selectable for RowTrigger {
    fn selected(mut self, selected: bool) -> Self {
        self.open = selected;
        self
    }

    fn is_selected(&self) -> bool {
        self.open
    }
}

impl gpui_kit::component::menu::DropdownMenu for RowTrigger {}

impl RenderOnce for RowTrigger {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        self.base.focus_visible(|el| el.text_color(theme::primary_mark()))
    }
}

/// A menu of choices behind a [`RowTrigger`]; the chosen one is ticked.
pub fn choices(
    trigger: RowTrigger,
    options: Vec<SelectOption>,
    on_pick: impl Fn(usize, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    use gpui_kit::component::menu::{DropdownMenu as _, PopupMenuItem};

    let on_pick = std::rc::Rc::new(on_pick);
    trigger.dropdown_menu(move |mut menu, _, _| {
        menu = menu.min_w(px(200.));
        for (index, option) in options.iter().enumerate() {
            let on_pick = on_pick.clone();
            let item = PopupMenuItem::new(option.label.clone()).checked(option.selected);
            menu = menu.item(item.on_click(move |_, window, cx| on_pick(index, window, cx)));
        }
        menu
    })
}

/// `.vault-field`: a small label above its control, a hint under it.
pub fn vault_field(label: impl Into<SharedString>, control: impl IntoElement) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(6.))
        .min_w_0()
        .child(
            div()
                .text_size(px(12.5))
                .font_weight(FontWeight::MEDIUM)
                .child(label.into()),
        )
        .child(control)
}

/// `.vault-hint`.
pub fn hint(text: impl Into<SharedString>) -> Div {
    div()
        .text_size(px(12.5))
        .line_height(px(18.))
        .text_color(theme::muted())
        .child(text.into())
}

/// `.vault-error`.
pub fn error(text: impl Into<SharedString>) -> Div {
    div()
        .text_size(px(12.5))
        .line_height(px(18.))
        .text_color(theme::danger())
        .child(text.into())
}

/// `.vault-link`: a quiet line of text that does something.
pub fn link(id: impl Into<ElementId>, icon: Option<&str>, label: impl Into<SharedString>) -> Stateful<Div> {
    div()
        .id(id)
        .flex()
        .flex_none()
        .items_center()
        .gap(px(6.))
        .px(px(6.))
        .py(px(4.))
        .rounded(theme::RADIUS_SM)
        .text_size(px(12.5))
        .text_color(theme::muted())
        .cursor_pointer()
        .hover(|el| el.text_color(theme::foreground()))
        .when_some(icon, |el, icon| {
            el.child(theme::hi(icon).size(px(14.)).text_color(theme::muted()))
        })
        .child(label.into())
}

/// As [`link`], but it opens a menu. `on_pick` gets the index of what was chosen.
pub fn menu_link(
    id: impl Into<ElementId>,
    icon: &str,
    label: impl Into<SharedString>,
    options: Vec<(&'static str, SharedString)>,
    on_pick: impl Fn(usize, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    use gpui_kit::component::button::{Button, ButtonVariants as _};
    use gpui_kit::component::menu::{DropdownMenu as _, PopupMenuItem};

    let on_pick = std::rc::Rc::new(on_pick);
    Button::new(id)
        .ghost()
        .h(px(26.))
        .px(px(6.))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(px(12.5))
                .text_color(theme::muted())
                .child(theme::hi(icon).size(px(14.)).text_color(theme::muted()))
                .child(label.into()),
        )
        .dropdown_menu(move |mut menu, _, _| {
            menu = menu.min_w(px(170.));
            for (index, (icon, label)) in options.iter().enumerate() {
                let on_pick = on_pick.clone();
                let (icon, label) = (*icon, label.clone());
                let item = PopupMenuItem::element(move |_, _| {
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(theme::hi(icon).size(px(15.)).text_color(theme::muted()))
                        .child(label.clone())
                });
                menu = menu.item(item.on_click(move |_, window, cx| on_pick(index, window, cx)));
            }
            menu
        })
}

/// `.vault-gate-mark`: the sign above a closed vault's screen.
pub fn gate_mark(icon: &str) -> Div {
    // The closed vault itself wears the app's mark; a step on the way (a key, a sheet) its own sign.
    if icon == "square-lock-02" {
        return div().flex().flex_none().mb(px(20.)).child(brand_mark(48.));
    }
    div()
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(px(40.))
        .mb(px(18.))
        .rounded(px(11.))
        .bg(theme::mix(theme::primary_mark(), 12.))
        .child(theme::hi(icon).size(px(21.)).text_color(theme::primary_mark()))
}

/// `.vault-strength`: four bars and a word for a master password's score (0 to 4).
pub fn strength(score: u8, label: impl Into<SharedString>) -> Div {
    let on = match score {
        1 => theme::danger(),
        2 => theme::starred(),
        _ => theme::success(),
    };
    div()
        .flex()
        .items_center()
        .gap(px(10.))
        .text_size(px(12.5))
        .text_color(theme::muted())
        .child(div().flex().gap(px(3.)).w(px(96.)).children((1..=4u8).map(|bar| {
            div().flex_1().h(px(4.)).rounded(px(2.)).bg(if bar <= score {
                on
            } else {
                theme::mix(theme::foreground(), 10.)
            })
        })))
        .child(label.into())
}

/// How long a dialog takes to come and to go.
pub const DIALOG_IN: std::time::Duration = std::time::Duration::from_millis(240);
pub const DIALOG_OUT: std::time::Duration = std::time::Duration::from_millis(160);

/// Nothing moves in a window that is only there to be looked at
/// (scripts/shot.sh): behind the others it draws no frames, so a picture
/// would catch a dialog halfway.
pub fn still() -> bool {
    cfg!(debug_assertions) && std::env::var_os("EVEN_BACKGROUND").is_some()
}

/// The web's dialog overlay with its panel in the middle. The dark behind it
/// fades in and the panel comes up a little as it does.
pub fn modal(id: impl Into<ElementId>, panel: impl IntoElement) -> Stateful<Div> {
    modal_moving(id, panel, false)
}

/// As [`modal`]; `going` draws it leaving instead: keep it on screen for
/// [`DIALOG_OUT`] after it is closed, then take it away.
pub fn modal_moving(id: impl Into<ElementId>, panel: impl IntoElement, going: bool) -> Stateful<Div> {
    let dark = div()
        .absolute()
        .inset_0()
        .bg(rgba(if theme::is_dark() { 0x00000080 } else { 0x0000001a }));
    let holder = div().relative().child(panel);
    let (dark, holder) = if still() {
        (dark.into_any_element(), holder.into_any_element())
    } else if going {
        (
            dark.with_animation("dark-out", Animation::new(DIALOG_OUT), |el, delta| {
                el.opacity(1. - delta)
            })
            .into_any_element(),
            holder
                .with_animation(
                    "panel-out",
                    Animation::new(DIALOG_OUT).with_easing(quadratic),
                    |el, delta| el.opacity(1. - delta).top(px(delta * 12.)),
                )
                .into_any_element(),
        )
    } else {
        (
            dark.with_animation("dark-in", Animation::new(DIALOG_IN), |el, delta| el.opacity(delta))
                .into_any_element(),
            holder
                .with_animation(
                    "panel-in",
                    Animation::new(DIALOG_IN).with_easing(ease_out_quint()),
                    |el, delta| el.opacity(delta.min(1.)).top(px((1. - delta) * 18.)),
                )
                .into_any_element(),
        )
    };
    div()
        .id(id)
        .occlude()
        .absolute()
        .inset_0()
        .flex()
        .items_center()
        .justify_center()
        .child(dark)
        .child(holder)
}
