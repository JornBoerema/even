//! One item, opened: its lines with show, copy and open, the two-factor code
//! that runs, and what can be done with it. The port of ItemDetail in
//! apps/vault-web/src/components/items.tsx.

use std::time::{SystemTime, UNIX_EPOCH};

use chrono::Datelike as _;
use even_vault_core::items::{Field, FieldKind, Kind, Passkey, VaultItem};
use even_vault_core::totp::{parse_totp, totp_code};
use gpui_kit::prelude::*;
use gpui_kit::*;
use zeroize::Zeroizing;

use super::VaultView;
use crate::i18n::{self, t};
use crate::ui::{self, Variant};
use crate::vault::{self, Entry};
use crate::{clipboard, theme};

/// How a line shows what it holds.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Shape {
    Plain,
    /// Dots until asked, then letter by letter.
    Secret,
    /// Letter by letter: numbers to read off.
    Mono,
    /// A web address, with a button that opens it.
    Link,
    /// The address of an API: all of it counts, so all of it shows.
    Address,
    /// A day, kept as YYYY-MM-DD.
    Date,
    /// A two-factor secret: shows the code of this moment.
    Totp,
    /// Something to see, nothing to copy: whose passkey it is, or the service signed in with.
    Seen,
}

/// One line of an opened item. The key names it for the buttons, which look
/// the value up again when pressed: no secret waits in a handler.
struct Line {
    key: String,
    label: SharedString,
    value: Zeroizing<String>,
    shape: Shape,
    /// A sign before the value.
    icon: Option<&'static str>,
}

fn line(key: impl Into<String>, label: impl Into<SharedString>, value: &str, shape: Shape) -> Option<Line> {
    (!value.is_empty()).then(|| Line {
        key: key.into(),
        label: label.into(),
        value: Zeroizing::new(value.to_string()),
        shape,
        icon: None,
    })
}

/// Whose passkey it is, as the site called the account.
pub(super) fn passkey_name(passkey: &Passkey) -> &str {
    [&passkey.user_name, &passkey.user_display_name, &passkey.rp_id]
        .into_iter()
        .find(|name| !name.trim().is_empty())
        .map_or("", String::as_str)
}

/// "Sign in with Google".
fn sign_in_with(name: &str) -> String {
    t(format!("Sign in with {name}"), format!("Inloggen met {name}"))
}

/// The sign of a service a site lets a person sign in with.
pub(super) fn provider_icon(provider: &str) -> &'static str {
    match provider {
        "google" => "google",
        "apple" => "apple",
        "microsoft" => "microsoft",
        "github" => "github",
        "facebook" => "facebook-01",
        "linkedin" => "linkedin-01",
        "x" => "new-twitter",
        "gitlab" => "gitlab",
        "discord" => "discord",
        "slack" => "slack",
        "amazon" => "amazon",
        "paypal" => "paypal",
        _ => "user-circle",
    }
}

/// What a kind of field is called: in the menu, and as the name of one that got none.
pub(super) fn field_kind_name(kind: FieldKind) -> &'static str {
    match kind {
        FieldKind::Text => t("Text", "Tekst"),
        FieldKind::Password => t("Password", "Wachtwoord"),
        FieldKind::Url => t("Website", "Website"),
        FieldKind::Email => t("Email", "E-mail"),
        FieldKind::Phone => t("Phone", "Telefoon"),
        FieldKind::Date => t("Date", "Datum"),
    }
}

fn field_label(field: &Field) -> String {
    if field.label.trim().is_empty() {
        field_kind_name(field.shown_as()).to_string()
    } else {
        field.label.clone()
    }
}

fn lines(item: &VaultItem) -> Vec<Line> {
    let mut lines: Vec<Option<Line>> = Vec::new();
    match item {
        VaultItem::Login(login) => {
            lines.push(line(
                "username",
                t("Username", "Gebruikersnaam"),
                &login.username,
                Shape::Plain,
            ));
            lines.push(line(
                "password",
                t("Password", "Wachtwoord"),
                &login.password,
                Shape::Secret,
            ));
            lines.push(line(
                "totp",
                t("Two-factor code", "Tweestapscode"),
                &login.totp,
                Shape::Totp,
            ));
            for (index, passkey) in login.passkeys.iter().enumerate() {
                lines.push(line(
                    format!("passkey-{index}"),
                    t(
                        format!("Passkey for {}", passkey.rp_id),
                        format!("Passkey voor {}", passkey.rp_id),
                    ),
                    passkey_name(passkey),
                    Shape::Seen,
                ));
            }
            for (index, sign_in) in login.sign_ins.iter().enumerate() {
                let key = format!("sign-in-{index}");
                let name = sign_in.name();
                let mut line = if sign_in.account.is_empty() {
                    line(key, t("Sign in with", "Inloggen met"), name, Shape::Seen)
                } else {
                    line(key, sign_in_with(name), &sign_in.account, Shape::Plain)
                };
                if let Some(line) = &mut line {
                    line.icon = Some(provider_icon(&sign_in.provider));
                }
                lines.push(line);
            }
            for (index, url) in login.urls.iter().enumerate() {
                lines.push(line(format!("url-{index}"), t("Website", "Website"), url, Shape::Link));
            }
        }
        VaultItem::Card(card) => {
            lines.push(line(
                "holder",
                t("Cardholder", "Kaarthouder"),
                &card.holder,
                Shape::Plain,
            ));
            lines.push(line(
                "number",
                t("Card number", "Kaartnummer"),
                &card.number,
                Shape::Mono,
            ));
            lines.push(line("expiry", t("Expires", "Geldig tot"), &card.expiry, Shape::Mono));
            lines.push(line(
                "code",
                t("Security code", "Beveiligingscode"),
                &card.code,
                Shape::Secret,
            ));
            lines.push(line("pin", t("PIN", "Pincode"), &card.pin, Shape::Secret));
        }
        VaultItem::Password(item) => {
            lines.push(line(
                "password",
                t("Password", "Wachtwoord"),
                &item.password,
                Shape::Secret,
            ));
            lines.push(line("url", t("Website", "Website"), &item.url, Shape::Link));
        }
        VaultItem::Api(item) => {
            lines.push(line(
                "username",
                t("Username or ID", "Gebruikersnaam of ID"),
                &item.username,
                Shape::Plain,
            ));
            lines.push(line("key", t("Key", "Sleutel"), &item.key, Shape::Secret));
            lines.push(line("url", t("Address", "Adres"), &item.url, Shape::Address));
            lines.push(line("expires", t("Expires", "Verloopt"), &item.expires, Shape::Date));
        }
        VaultItem::Database(item) => {
            lines.push(line(
                "engine",
                t("Type", "Soort"),
                engine_name(&item.engine),
                Shape::Plain,
            ));
            lines.push(line("server", t("Server", "Server"), &item.server, Shape::Plain));
            lines.push(line("port", t("Port", "Poort"), &item.port, Shape::Plain));
            lines.push(line(
                "database",
                t("Database", "Database"),
                &item.database,
                Shape::Plain,
            ));
            lines.push(line(
                "username",
                t("Username", "Gebruikersnaam"),
                &item.username,
                Shape::Plain,
            ));
            lines.push(line(
                "password",
                t("Password", "Wachtwoord"),
                &item.password,
                Shape::Secret,
            ));
            lines.push(line(
                "options",
                t("Connection options", "Verbindingsopties"),
                &item.options,
                Shape::Plain,
            ));
        }
        VaultItem::Note(_) => {}
    }
    // The person's own fields.
    for (index, field) in item.fields().iter().enumerate() {
        let shape = match field.shown_as() {
            FieldKind::Password => Shape::Secret,
            FieldKind::Url => Shape::Link,
            FieldKind::Date => Shape::Date,
            FieldKind::Text | FieldKind::Email | FieldKind::Phone => Shape::Plain,
        };
        lines.push(line(format!("field-{index}"), field_label(field), &field.value, shape));
    }
    lines.into_iter().flatten().collect()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_millis() as u64)
        .unwrap_or_default()
}

/// The code of this moment and the seconds it has left.
fn code_now(secret: &str) -> Option<(String, u64)> {
    let code = totp_code(&parse_totp(secret)?, now_ms());
    Some((code.code, code.seconds_left))
}

pub fn kind_icon(kind: Kind) -> &'static str {
    match kind {
        Kind::Login => "login-03",
        Kind::Note => "note-01",
        Kind::Card => "credit-card",
        Kind::Password => "lock-password",
        Kind::Api => "api",
        Kind::Database => "database-01",
    }
}

/// What a kind of database is called: its own name, and only "other" in the person's language.
pub fn engine_name(engine: &str) -> &str {
    match engine {
        "Other" => t("Other", "Anders"),
        name => name,
    }
}

pub fn kind_name(kind: Kind) -> &'static str {
    match kind {
        Kind::Login => t("Login", "Login"),
        Kind::Note => t("Secure note", "Veilige notitie"),
        Kind::Card => t("Card", "Kaart"),
        Kind::Password => t("Password", "Wachtwoord"),
        Kind::Api => t("API credentials", "API-gegevens"),
        Kind::Database => t("Database", "Database"),
    }
}

/// All items of a kind together: in the sidebar, above the list.
pub fn kind_names(kind: Kind) -> &'static str {
    match kind {
        Kind::Login => t("Logins", "Logins"),
        Kind::Note => t("Secure notes", "Veilige notities"),
        Kind::Card => t("Cards", "Kaarten"),
        Kind::Password => t("Passwords", "Wachtwoorden"),
        Kind::Api => t("API credentials", "API-gegevens"),
        Kind::Database => t("Databases", "Databases"),
    }
}

/// The colour of a kind: the place of its tile, and its sign in the sidebar.
pub fn kind_color(kind: Kind) -> (usize, Rgba) {
    match kind {
        Kind::Login => (theme::TILE_BLUE, theme::blue()),
        Kind::Note => (theme::TILE_VIOLET, theme::violet()),
        Kind::Card => (theme::TILE_GREEN, theme::success()),
        Kind::Password => (theme::TILE_PINK, theme::pink()),
        Kind::Api => (theme::TILE_TEAL, theme::teal()),
        Kind::Database => (theme::TILE_GREY, theme::slate()),
    }
}

/// The two letters that stand for a title: "GitHub" is "Gi", "1Password" is "1p".
fn initials(title: &str) -> Option<String> {
    let mut letters = title.trim().chars().filter(|letter| letter.is_alphanumeric());
    let first = letters.next()?;
    let second = letters.next().map(|letter| letter.to_lowercase().to_string());
    Some(format!("{}{}", first.to_uppercase(), second.unwrap_or_default()))
}

/// The square before an item, in a colour of its own: a login's two letters
/// in the colour its title gives it, a sign in the colour of its kind for the rest.
pub fn avatar(item: Option<&VaultItem>, size: f32) -> Div {
    match item {
        Some(item) => avatar_of(item.kind(), item.title(), size),
        None => square(size).bg(theme::muted_bg()).child(
            theme::hi("square-lock-02")
                .size(px(size * 0.5))
                .text_color(theme::muted()),
        ),
    }
}

/// As [`avatar`], for an item that is still being made.
pub fn avatar_of(kind: Kind, title: &str, size: f32) -> Div {
    let sign = |(fill, letter): (Rgba, Rgba)| {
        square(size)
            .bg(fill)
            .child(theme::hi(kind_icon(kind)).size(px(size * 0.5)).text_color(letter))
    };
    match (kind, initials(title)) {
        (Kind::Login, Some(letters)) => {
            let (fill, letter) = theme::tile_for(title);
            square(size).bg(fill).text_color(letter).child(letters)
        }
        (Kind::Login, None) => sign(theme::tile_for(title)),
        (kind, _) => sign(theme::tile(kind_color(kind).0)),
    }
}

fn square(size: f32) -> Div {
    div()
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(px(size))
        .rounded(px(size * 0.26))
        .text_size(px(size * 0.4))
        .font_weight(FontWeight::SEMIBOLD)
}

pub fn title_of(item: Option<&VaultItem>) -> SharedString {
    match item {
        Some(item) if !item.title().trim().is_empty() => item.title().to_string().into(),
        Some(_) => t("Untitled", "Naamloos").into(),
        None => t("Can't be opened", "Kan niet worden geopend").into(),
    }
}

impl VaultView {
    /// Whether the shown item has a code that runs: the clock then redraws every second.
    pub(super) fn shows_code(&self) -> bool {
        self.editor.is_none()
            && self
                .shown()
                .is_some_and(|entry| matches!(&entry.item, Some(VaultItem::Login(login)) if !login.totp.is_empty()))
    }

    /// Copies what a line holds; a two-factor line gives its code of this moment.
    fn copy_line(&mut self, key: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(item) = self.shown().and_then(|entry| entry.item.as_ref()) else {
            return;
        };
        let Some(line) = lines(item).into_iter().find(|line| line.key == key) else {
            return;
        };
        let value = match line.shape {
            Shape::Totp => match code_now(&line.value) {
                Some((code, _)) => Zeroizing::new(code),
                None => return,
            },
            Shape::Date => Zeroizing::new(vault::short_date(&line.value)),
            _ => line.value,
        };
        clipboard::copy(&value, cx);
        ui::toast(
            t(
                format!("{} copied. The clipboard clears in 30 seconds.", line.label),
                format!("{} gekopieerd. Het klembord wordt na 30 seconden gewist.", line.label),
            ),
            window,
            cx,
        );
    }

    fn copy_notes(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(item) = self.shown().and_then(|entry| entry.item.as_ref()) else {
            return;
        };
        let notes = Zeroizing::new(item.notes().to_string());
        clipboard::copy(&notes, cx);
        ui::toast(
            t(
                "Notes copied. The clipboard clears in 30 seconds.",
                "Notities gekopieerd. Het klembord wordt na 30 seconden gewist.",
            ),
            window,
            cx,
        );
    }

    fn open_line(&mut self, key: &str, cx: &mut Context<Self>) {
        let Some(item) = self.shown().and_then(|entry| entry.item.as_ref()) else {
            return;
        };
        let Some(line) = lines(item).into_iter().find(|line| line.key == key) else {
            return;
        };
        // Only http(s): a stored "javascript:" or file address opens nothing.
        if let Some(url) = vault::link_of(&line.value) {
            cx.open_url(url.as_str());
        }
    }

    fn toggle_revealed(&mut self, key: &str, cx: &mut Context<Self>) {
        if !self.revealed.remove(key) {
            self.revealed.insert(key.to_string());
        }
        cx.notify();
    }

    fn render_line(&self, line: &Line, cx: &mut Context<Self>) -> Div {
        let key = line.key.clone();
        let shown = self.revealed.contains(&key);
        let mut actions: Vec<AnyElement> = Vec::new();
        let value: AnyElement = match line.shape {
            Shape::Plain | Shape::Seen => div()
                .flex()
                .items_center()
                .gap(px(7.))
                .children(
                    line.icon
                        .map(|icon| theme::hi(icon).size(px(15.)).text_color(theme::muted())),
                )
                .child(div().min_w_0().child(line.value.to_string()))
                .into_any_element(),
            Shape::Mono => div()
                .font_family(theme::MONO)
                .child(line.value.to_string())
                .into_any_element(),
            Shape::Date => div()
                .child(match vault::typed_date(&line.value) {
                    Some(date) => i18n::long_date(date.day(), date.month(), date.year()),
                    None => line.value.to_string(),
                })
                .into_any_element(),
            Shape::Address => div().child(line.value.to_string()).into_any_element(),
            Shape::Link => div().truncate().child(vault::host_of(&line.value)).into_any_element(),
            Shape::Secret if shown => div()
                .font_family(theme::MONO)
                .child(line.value.to_string())
                .into_any_element(),
            Shape::Secret => div().text_color(theme::muted()).child("••••••••••").into_any_element(),
            Shape::Totp => match code_now(&line.value) {
                Some((code, seconds_left)) => {
                    let half = code.len() / 2;
                    actions.push(
                        div()
                            .flex_none()
                            .w(px(30.))
                            .text_right()
                            .text_size(px(12.))
                            .text_color(if seconds_left <= 5 {
                                theme::danger()
                            } else {
                                theme::muted()
                            })
                            .child(format!("{seconds_left} s"))
                            .into_any_element(),
                    );
                    div()
                        .font_family(theme::MONO)
                        .text_size(px(18.))
                        .child(format!("{} {}", &code[..half], &code[half..]))
                        .into_any_element()
                }
                None => div()
                    .text_color(theme::danger())
                    .child(t("This isn't a two-factor secret.", "Dit is geen tweestapsgeheim."))
                    .into_any_element(),
            },
        };
        if line.shape == Shape::Secret {
            let key = key.clone();
            actions.push(
                ui::icon_button(
                    SharedString::from(format!("show-{key}")),
                    if shown { "view-off" } else { "view" },
                )
                .tooltip(ui::tip(if shown {
                    t("Hide", "Verbergen")
                } else {
                    t("Show", "Tonen")
                }))
                .on_click(cx.listener(move |this, _, _, cx| this.toggle_revealed(&key, cx)))
                .into_any_element(),
            );
        }
        if matches!(line.shape, Shape::Link | Shape::Address) && vault::link_of(&line.value).is_some() {
            let key = key.clone();
            actions.push(
                ui::icon_button(SharedString::from(format!("open-{key}")), "link-square-02")
                    .tooltip(ui::tip(t("Open website", "Website openen")))
                    .on_click(cx.listener(move |this, _, _, cx| this.open_line(&key, cx)))
                    .into_any_element(),
            );
        }
        let copies = match line.shape {
            Shape::Seen => false,
            Shape::Totp => code_now(&line.value).is_some(),
            _ => true,
        };
        if copies {
            let key = key.clone();
            actions.push(
                ui::icon_button(SharedString::from(format!("copy-{key}")), "copy-01")
                    .tooltip(ui::tip(t("Copy", "Kopiëren")))
                    .on_click(cx.listener(move |this, _, window, cx| this.copy_line(&key, window, cx)))
                    .into_any_element(),
            );
        }
        div()
            .flex()
            .items_center()
            .gap(px(12.))
            .min_h(px(56.))
            .px(px(16.))
            .py(px(10.))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .flex_1()
                    .min_w_0()
                    .child(
                        div()
                            .text_size(px(12.))
                            .text_color(theme::muted())
                            .child(line.label.clone()),
                    )
                    .child(div().text_size(px(14.)).line_height(px(20.)).child(value)),
            )
            .child(div().flex().flex_none().items_center().gap(px(2.)).children(actions))
    }

    /// What can be done with the shown item: in the vault, or in the bin.
    fn render_actions(&self, entry: &Entry, cx: &mut Context<Self>) -> Div {
        let id = entry.id.clone();
        let row = div().flex().flex_none().items_center().gap(px(8.));
        if entry.deleted_at.is_some() {
            let restore = id.clone();
            return row
                .child(
                    ui::button_with_icon(
                        "restore",
                        "arrow-turn-backward",
                        t("Restore", "Terugzetten"),
                        Variant::Outline,
                    )
                    .on_click(cx.listener(move |this, _, window, cx| this.restore(&restore, window, cx))),
                )
                .child(
                    ui::button_with_icon(
                        "delete",
                        "delete-02",
                        t("Delete for good", "Definitief verwijderen"),
                        Variant::Destructive,
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.deleting = Some(id.clone());
                        cx.notify();
                    })),
                );
        }
        let favorite = entry.item.as_ref().is_some_and(VaultItem::favorite);
        let readable = entry.item.is_some();
        let (star, share, edit, trash) = (id.clone(), id.clone(), id.clone(), id);
        // The same quiet signs as on the lines of the card below, in the same columns:
        // in by the card's edge and padding.
        row.gap(px(2.))
            .mr(px(17.))
            .when(readable, |el| {
                el.child(
                    ui::icon_button_in(
                        "favorite",
                        "star",
                        if favorite { theme::starred() } else { theme::muted() },
                    )
                    .tooltip(ui::tip(if favorite {
                        t("Remove from favorites", "Uit favorieten halen")
                    } else {
                        t("Add to favorites", "Aan favorieten toevoegen")
                    }))
                    .on_click(cx.listener(move |this, _, window, cx| this.toggle_favorite(&star, window, cx))),
                )
                .child(
                    ui::icon_button("share", "share-08")
                        .tooltip(ui::tip(t("Share by link", "Delen met een link")))
                        .on_click(cx.listener(move |this, _, window, cx| this.open_share(&share, window, cx))),
                )
                .child(
                    ui::icon_button("edit", "pencil-edit-02")
                        .tooltip(ui::tip(t("Edit", "Bewerken")))
                        .on_click(cx.listener(move |this, _, window, cx| this.edit(&edit, window, cx))),
                )
            })
            .child(
                ui::icon_button("trash", "delete-02")
                    .tooltip(ui::tip(t("Move to bin", "Naar prullenbak")))
                    .on_click(cx.listener(move |this, _, window, cx| this.trash(&trash, window, cx))),
            )
    }

    fn render_entry(&self, entry: &Entry, cx: &mut Context<Self>) -> Stateful<Div> {
        let item = entry.item.as_ref();
        let card = || {
            div()
                .flex()
                .flex_col()
                .rounded(theme::RADIUS)
                .border_1()
                .border_color(theme::border())
                .bg(theme::card())
        };
        let header =
            div()
                .flex()
                .items_center()
                .gap(px(16.))
                .child(avatar(item, 56.))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .flex_1()
                        .min_w_0()
                        .child(
                            div()
                                .text_size(px(24.))
                                .line_height(px(30.))
                                .font_weight(FontWeight::BOLD)
                                .truncate()
                                .child(title_of(item)),
                        )
                        .when_some(item, |el, item| {
                            let group = self.vault.group(item.group());
                            el.child(div().truncate().text_size(px(13.5)).text_color(theme::muted()).child(
                                match group {
                                    Some(group) => format!("{} · {}", kind_name(item.kind()), group.title),
                                    None => kind_name(item.kind()).to_string(),
                                },
                            ))
                        }),
                )
                .child(self.render_actions(entry, cx));
        let mut body = div()
            .flex()
            .flex_col()
            .gap(px(24.))
            .w_full()
            .max_w(px(600.))
            .mx_auto()
            .px(px(32.))
            .pt(px(32.))
            .pb(px(40.))
            .child(header);
        match item {
            None => {
                body = body.child(ui::alert(
                    None,
                    t(
                        "This item can't be opened on this device. It is still stored, sealed.",
                        "Dit item kan op dit apparaat niet worden geopend. Het staat nog wel versleuteld opgeslagen.",
                    ),
                    false,
                ));
            }
            Some(item) => {
                let lines = lines(item);
                let count = lines.len();
                if count > 0 {
                    body = body.child(card().children(lines.iter().enumerate().map(|(index, line)| {
                        self.render_line(line, cx)
                            .when(index + 1 < count, |el| el.border_b_1().border_color(theme::border()))
                    })));
                }
                if !item.notes().is_empty() {
                    body = body.child(
                        card()
                            .gap(px(6.))
                            .px(px(16.))
                            .py(px(12.))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .child(
                                        div()
                                            .text_size(px(12.))
                                            .text_color(theme::muted())
                                            .child(t("Notes", "Notities")),
                                    )
                                    .child(
                                        ui::icon_button("copy-notes", "copy-01")
                                            .tooltip(ui::tip(t("Copy", "Kopiëren")))
                                            .on_click(cx.listener(|this, _, window, cx| this.copy_notes(window, cx))),
                                    ),
                            )
                            // Line by line, so the empty ones keep their height.
                            .children(
                                item.notes()
                                    .lines()
                                    .map(|text| div().min_h(px(20.)).line_height(px(20.)).child(text.to_string())),
                            ),
                    );
                }
            }
        }
        if let Some(day) = vault::day_of(&entry.updated_at) {
            body = body.child(
                div()
                    .text_size(px(12.5))
                    .text_color(theme::faint())
                    .child(t(format!("Last changed {day}"), format!("Laatst gewijzigd {day}"))),
            );
        }
        div().id("detail").size_full().overflow_y_scroll().child(body)
    }

    /// The pane beside the list: the form, the shown item, or a word to choose one.
    pub(super) fn render_detail(&self, cx: &mut Context<Self>) -> AnyElement {
        if let Some(editor) = &self.editor {
            return editor.clone().into_any_element();
        }
        match self.shown() {
            Some(entry) => self.render_entry(entry, cx).into_any_element(),
            None => self.render_nothing_shown().into_any_element(),
        }
    }

    /// Nothing chosen: the app's mark, faint, and what to do next.
    fn render_nothing_shown(&self) -> Div {
        let empty = self.vault.entries.iter().all(|entry| entry.deleted_at.is_some());
        let (title, body) = if empty {
            (
                t("Your vault is empty", "Je kluis is nog leeg"),
                t("Add your first item with", "Voeg je eerste item toe met"),
            )
        } else {
            (
                t("Choose an item", "Kies een item"),
                t("Or make a new one with", "Of maak een nieuwe met"),
            )
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(6.))
            .pb(px(40.))
            .child(
                svg()
                    .path("brand/mark.svg")
                    .size(px(136.))
                    .mb(px(18.))
                    .text_color(theme::mix(theme::foreground(), if theme::is_dark() { 9. } else { 7. })),
            )
            .child(div().text_size(px(17.)).font_weight(FontWeight::SEMIBOLD).child(title))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(13.5))
                    .text_color(theme::muted())
                    .child(body)
                    .child(ui::kbd("⌘N")),
            )
    }
}

#[cfg(test)]
mod tests {
    // Named one by one: `use super::*` would bring in GPUI's own `test` macro over Rust's.
    use super::{code_now, lines};
    use even_vault_core::items::{Login, VaultItem};

    #[test]
    fn leaves_empty_lines_out() {
        let mut login = Login::default();
        login.username = "sam".into();
        login.urls = vec!["example.com".into(), String::new()];
        let keys: Vec<String> = lines(&VaultItem::Login(login))
            .into_iter()
            .map(|line| line.key)
            .collect();
        assert_eq!(keys, ["username", "url-0"]);
    }

    #[test]
    fn gives_a_code_only_for_a_real_secret() {
        let (code, seconds_left) = code_now("JBSWY3DPEHPK3PXP").unwrap();
        assert_eq!(code.len(), 6);
        assert!((1..=30).contains(&seconds_left));
        assert!(code_now("not a secret!").is_none());
    }
}
