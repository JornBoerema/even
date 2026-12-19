//! Making an item, or changing one: the port of ItemEditor and the password
//! generator in apps/vault-web/src/components/{items,generator}.tsx.
//!
//! The editor only builds the item. Sealing and sending it is the open
//! vault's work (super::VaultView), which hears [`EditorEvent::Save`].

use even_vault_core::generator::{generate_password, GeneratorOptions};
use even_vault_core::items::{
    Field, FieldKind, Kind, PastPassword, SignIn, VaultItem, MAX_FIELDS, MAX_SIGN_INS, PROVIDERS,
};
use even_vault_core::totp::{parse_totp, totp_about};
use gpui_kit::component::input::{Input, InputEvent, InputState, TextareaState};
use gpui_kit::component::slider::{Slider, SliderEvent, SliderState};
use gpui_kit::component::switch::Switch;
use gpui_kit::prelude::*;
use gpui_kit::*;
use zeroize::{Zeroize as _, Zeroizing};

use super::detail::{field_kind_name, passkey_name, provider_icon};
use crate::i18n::t;
use crate::ui::{self, Variant};
use crate::vault::{self, Entry};
use crate::{prefs, qr, theme};

/// As many web addresses as a login holds.
const MAX_URLS: usize = 10;
/// As many replaced passwords as stay with a login.
const MAX_HISTORY: usize = 20;

pub enum EditorEvent {
    /// The item as it should be saved.
    Save(Box<VaultItem>),
    Cancel,
}

impl EventEmitter<EditorEvent> for ItemEditor {}

pub struct ItemEditor {
    /// The item being changed; `None` for a new one.
    pub entry: Option<Entry>,
    /// What it was, or the blank it started as: keeps what this form doesn't show.
    start: VaultItem,
    /// The vaults it can be in: id and name.
    groups: Vec<(String, SharedString)>,
    title: Entity<InputState>,
    username: Entity<InputState>,
    password: Entity<InputState>,
    urls: Vec<Entity<InputState>>,
    totp: Entity<InputState>,
    /// A QR code is being looked for.
    scanning: bool,
    /// What came of the last look: whom the code is for, or why there is none.
    scanned: Option<Result<SharedString, SharedString>>,
    holder: Entity<InputState>,
    number: Entity<InputState>,
    expiry: Entity<InputState>,
    code: Entity<InputState>,
    pin: Entity<InputState>,
    /// The website of a password, the address of an API, the server of a database.
    address: Entity<InputState>,
    expires: Entity<InputState>,
    engine: Entity<InputState>,
    port: Entity<InputState>,
    database: Entity<InputState>,
    options: Entity<InputState>,
    notes: Entity<TextareaState>,
    sign_ins: Vec<SignInField>,
    fields: Vec<OwnField>,
    /// The id the next field or sign-in gets.
    next_field: usize,
    generator: Option<Generator>,
    error: Option<SharedString>,
    busy: bool,
    _subscriptions: Vec<Subscription>,
}

/// A field of the person's own making: its name, and what it holds.
struct OwnField {
    /// Stays with it while others come and go.
    id: usize,
    label: Entity<InputState>,
    value: Entity<InputState>,
    /// How it is typed and shown.
    kind: FieldKind,
    /// The kind as it was read; it may be one this version doesn't know.
    stored_kind: String,
    _subscriptions: [Subscription; 2],
}

/// A service this login signs in with, and whose account there.
struct SignInField {
    /// Stays with it while others come and go.
    id: usize,
    /// As it was read; it may be one this version doesn't know.
    provider: String,
    account: Entity<InputState>,
    _subscription: Subscription,
}

fn field_icon(kind: FieldKind) -> &'static str {
    match kind {
        FieldKind::Text => "text",
        FieldKind::Password => "lock-password",
        FieldKind::Url => "link-04",
        FieldKind::Email => "mail-01",
        FieldKind::Phone => "call",
        FieldKind::Date => "calendar-03",
    }
}

/// The password generator, open under the password field.
struct Generator {
    options: GeneratorOptions,
    password: Zeroizing<String>,
    length: Entity<SliderState>,
    _length: Subscription,
}

const GENERATOR_PREF: &str = "generator";

/// The choices made last time; they say nothing about any password.
fn stored_options() -> GeneratorOptions {
    let defaults = GeneratorOptions::default();
    let Some(stored) = prefs::get(GENERATOR_PREF) else {
        return defaults;
    };
    let parts: Vec<usize> = stored.split(',').filter_map(|part| part.parse().ok()).collect();
    let [length, lower, upper, digits, symbols, no_lookalikes] = parts[..] else {
        return defaults;
    };
    let options = GeneratorOptions {
        length,
        lower: lower == 1,
        upper: upper == 1,
        digits: digits == 1,
        symbols: symbols == 1,
        no_lookalikes: no_lookalikes == 1,
    };
    let any = options.lower || options.upper || options.digits || options.symbols;
    if any && (8..=64).contains(&options.length) {
        options
    } else {
        defaults
    }
}

fn store_options(options: &GeneratorOptions) {
    let flags = [
        options.lower,
        options.upper,
        options.digits,
        options.symbols,
        options.no_lookalikes,
    ];
    let flags: Vec<&str> = flags.iter().map(|on| if *on { "1" } else { "0" }).collect();
    prefs::set(GENERATOR_PREF, &format!("{},{}", options.length, flags.join(",")));
}

fn not_a_picture() -> &'static str {
    t(
        "This isn't a picture Even can read.",
        "Dit is geen afbeelding die Even kan lezen.",
    )
}

fn text(input: &Entity<InputState>, cx: &App) -> String {
    input.read(cx).value().to_string()
}

fn trimmed(input: &Entity<InputState>, cx: &App) -> String {
    text(input, cx).trim().to_string()
}

/// A day as it was typed, as it is kept: YYYY-MM-DD. Nothing stays nothing.
fn day(label: &str, typed: &str) -> Result<String, SharedString> {
    if typed.is_empty() {
        return Ok(String::new());
    }
    match vault::typed_date(typed) {
        Some(date) => Ok(date.format("%Y-%m-%d").to_string()),
        None => Err(t(
            format!("“{label}” isn't a date. Type it as 31-12-2026."),
            format!("“{label}” is geen datum. Typ hem als 31-12-2026."),
        )
        .into()),
    }
}

/// Puts a secret in the place of another. With a `history`, the one that was
/// replaced stays with the item, so a mistaken change can be undone.
fn replace_password(kept: &mut String, history: Option<&mut Vec<PastPassword>>, new: String) {
    if let Some(history) = history.filter(|_| !kept.is_empty() && *kept != new) {
        history.insert(
            0,
            PastPassword {
                password: std::mem::take(kept),
                until: vault::now_iso(),
            },
        );
        history.truncate(MAX_HISTORY);
    }
    kept.zeroize();
    *kept = new;
}

impl ItemEditor {
    pub fn new(
        entry: Option<Entry>,
        start: VaultItem,
        groups: Vec<(String, SharedString)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut subscriptions = Vec::new();
        let mut input = |value: &str, masked: bool, cx: &mut Context<Self>| {
            let input = cx.new(|cx| {
                InputState::new(window, cx)
                    .default_value(value.to_string())
                    .masked(masked)
            });
            subscriptions.push(cx.subscribe(&input, |this, _, event: &InputEvent, cx| match event {
                InputEvent::Change => {
                    this.error = None;
                    cx.notify();
                }
                InputEvent::PressEnter { .. } => this.submit(cx),
                _ => {}
            }));
            input
        };
        let title = input(start.title(), false, cx);
        let (username, password, urls, totp) = match &start {
            VaultItem::Login(login) => {
                // A new login shows its password while it is typed; a kept one stays dots until asked.
                let password = input(&login.password, entry.is_some(), cx);
                let mut urls: Vec<_> = login.urls.iter().map(|url| input(url, false, cx)).collect();
                if urls.is_empty() {
                    urls.push(input("", false, cx));
                }
                (
                    input(&login.username, false, cx),
                    password,
                    urls,
                    input(&login.totp, false, cx),
                )
            }
            VaultItem::Password(item) => (
                input("", false, cx),
                input(&item.password, entry.is_some(), cx),
                Vec::new(),
                input("", false, cx),
            ),
            VaultItem::Api(item) => (
                input(&item.username, false, cx),
                input(&item.key, entry.is_some(), cx),
                Vec::new(),
                input("", false, cx),
            ),
            VaultItem::Database(item) => (
                input(&item.username, false, cx),
                input(&item.password, entry.is_some(), cx),
                Vec::new(),
                input("", false, cx),
            ),
            VaultItem::Note(_) | VaultItem::Card(_) => (
                input("", false, cx),
                input("", false, cx),
                Vec::new(),
                input("", false, cx),
            ),
        };
        let (address, expires) = match &start {
            VaultItem::Password(item) => (item.url.as_str(), ""),
            VaultItem::Api(item) => (item.url.as_str(), item.expires.as_str()),
            VaultItem::Database(item) => (item.server.as_str(), ""),
            _ => ("", ""),
        };
        let (address, expires) = (input(address, false, cx), input(&vault::short_date(expires), false, cx));
        let [engine, port, database, options] = match &start {
            VaultItem::Database(item) => [&item.engine, &item.port, &item.database, &item.options].map(String::as_str),
            _ => [""; 4],
        }
        .map(|value| input(value, false, cx));
        let (holder, number, expiry, code, pin) = match &start {
            VaultItem::Card(card) => (
                input(&card.holder, false, cx),
                input(&card.number, false, cx),
                input(&card.expiry, false, cx),
                input(&card.code, true, cx),
                input(&card.pin, true, cx),
            ),
            _ => (
                input("", false, cx),
                input("", false, cx),
                input("", false, cx),
                input("", false, cx),
                input("", false, cx),
            ),
        };
        let notes = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(4, 14)
                .default_value(start.notes().to_string())
        });
        title.update(cx, |input, cx| input.focus(window, cx));
        let kept = start.fields().to_vec();
        let sign_ins = match &start {
            VaultItem::Login(login) => login.sign_ins.clone(),
            _ => Vec::new(),
        };
        let mut editor = Self {
            entry,
            start,
            groups,
            title,
            username,
            password,
            urls,
            totp,
            scanning: false,
            scanned: None,
            holder,
            number,
            expiry,
            code,
            pin,
            address,
            expires,
            engine,
            port,
            database,
            options,
            notes,
            sign_ins: Vec::new(),
            fields: Vec::new(),
            next_field: 0,
            generator: None,
            error: None,
            busy: false,
            _subscriptions: subscriptions,
        };
        for field in &kept {
            editor.push_field(field, true, window, cx);
        }
        for sign_in in &sign_ins {
            editor.push_sign_in(sign_in, window, cx);
        }
        editor
    }

    /// The save didn't go through: say why, and let it be tried again.
    pub fn fail(&mut self, message: impl Into<SharedString>, cx: &mut Context<Self>) {
        self.busy = false;
        self.error = Some(message.into());
        cx.notify();
    }

    /// Looks for a QR code in the background, and puts what it holds in the form.
    /// `None` from `look`: there was nothing to look at, and `unseen` says so.
    fn scan(
        &mut self,
        look: impl FnOnce() -> Option<qr::Found> + Send + 'static,
        unseen: &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.scanning {
            return;
        }
        self.scanning = true;
        self.scanned = None;
        cx.notify();
        let task = cx.background_executor().spawn(async move { look() });
        cx.spawn_in(window, async move |this, cx| {
            let found = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.scanning = false;
                this.scanned = Some(match found {
                    Some(qr::Found::Code(code)) => this.take_code(&code, window, cx),
                    Some(qr::Found::Export) => Err(t(
                        "This is an export from Google Authenticator. Scan the QR code the site itself shows.",
                        "Dit is een export uit Google Authenticator. Scan de QR-code die de site zelf toont.",
                    )
                    .into()),
                    Some(qr::Found::Other) => Err(t(
                        "This QR code isn't for two-factor. Have the site show the one for an authenticator app.",
                        "Deze QR-code is niet voor tweestapsverificatie. Laat de site die voor een authenticator-app tonen.",
                    )
                    .into()),
                    Some(qr::Found::Nothing) => Err(t(
                        "No QR code found. Make sure all of it is in view, and try again.",
                        "Geen QR-code gevonden. Zorg dat hij helemaal in beeld staat en probeer het opnieuw.",
                    )
                    .into()),
                    None => Err(unseen.into()),
                });
                cx.notify();
            });
        })
        .detach();
    }

    /// The code that was read, into the form; nothing is saved yet. A new login
    /// also gets the names that came with it, where the person left them empty.
    fn take_code(
        &mut self,
        code: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<SharedString, SharedString> {
        if parse_totp(code).is_none() {
            return Err(t(
                "This kind of two-factor code isn't supported.",
                "Dit soort tweestapscode wordt niet ondersteund.",
            )
            .into());
        }
        self.totp
            .update(cx, |input, cx| input.set_value(code.to_string(), window, cx));
        let (issuer, account) = totp_about(code);
        if self.entry.is_none() {
            for (input, value) in [(&self.title, &issuer), (&self.username, &account)] {
                if !value.is_empty() && text(input, cx).trim().is_empty() {
                    input.update(cx, |input, cx| input.set_value(value.clone(), window, cx));
                }
            }
        }
        let whom: Vec<String> = [issuer, account].into_iter().filter(|name| !name.is_empty()).collect();
        Ok(if whom.is_empty() {
            t("QR code read.", "QR-code gelezen.").into()
        } else {
            t(
                format!("QR code read: {}.", whom.join(" · ")),
                format!("QR-code gelezen: {}.", whom.join(" · ")),
            )
            .into()
        })
    }

    #[cfg(target_os = "macos")]
    fn scan_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !qr::screen::allowed() {
            self.scanned = Some(Err(t(
                "macOS doesn't let Even inloggen see the screen yet. Switch it on in System Settings, under Privacy & Security, Screen Recording, and start the app again. Or press ⌃⇧⌘4, select the QR code and paste it here.",
                "macOS laat Even inloggen het scherm nog niet zien. Zet dat aan in Systeeminstellingen, onder Privacy en beveiliging, Schermopname, en start de app opnieuw. Of druk op ⌃⇧⌘4, selecteer de QR-code en plak hem hier.",
            )
            .into()));
            return cx.notify();
        }
        let own = qr::screen::own_window();
        let unseen = t(
            "The screen couldn't be read. Press ⌃⇧⌘4, select the QR code and paste it here.",
            "Het scherm kon niet worden gelezen. Druk op ⌃⇧⌘4, selecteer de QR-code en plak hem hier.",
        );
        self.scan(move || qr::screen::find(own), unseen, window, cx);
    }

    fn scan_file(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let chosen = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: None,
        });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = chosen.await else { return };
            let Some(path) = paths.into_iter().next() else { return };
            let _ = this.update_in(cx, |this, window, cx| {
                this.scan(move || qr::read_file(&path), not_a_picture(), window, cx)
            });
        })
        .detach();
    }

    /// A picture pasted in the field for the secret is read; text goes in as ever.
    fn paste(&mut self, item: &ClipboardItem, window: &mut Window, cx: &mut Context<Self>) -> bool {
        for entry in item.entries() {
            match entry {
                ClipboardEntry::Image(picture) => {
                    let bytes = Zeroizing::new(picture.bytes.clone());
                    self.scan(move || qr::read_bytes(&bytes), not_a_picture(), window, cx);
                    return true;
                }
                ClipboardEntry::ExternalPaths(paths) => {
                    let Some(path) = paths.0.first().cloned() else { continue };
                    self.scan(move || qr::read_file(&path), not_a_picture(), window, cx);
                    return true;
                }
                ClipboardEntry::String(_) => return false,
            }
        }
        false
    }

    /// The field for the two-factor secret, and the ways to fill it from a QR code.
    fn render_totp(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let focused = self.totp.read(cx).focus_handle(cx).is_focused(window);
        let view = cx.entity().downgrade();
        let field =
            ui::field_shell(focused)
                .font_family(theme::MONO)
                .child(
                    Input::new(&self.totp)
                        .appearance(false)
                        .on_paste(move |item, window, cx| {
                            view.update(cx, |this, cx| this.paste(item, window, cx))
                                .unwrap_or(false)
                        }),
                );
        let note = match &self.scanned {
            _ if self.totp_wrong(cx) => ui::error(t("This isn't a two-factor secret.", "Dit is geen tweestapsgeheim.")),
            Some(Err(why)) => ui::error(why.clone()),
            Some(Ok(whom)) if !text(&self.totp, cx).is_empty() => ui::hint(whom.clone()),
            _ => ui::hint(t(
                "Scan the QR code the site shows when you turn on two-factor, or paste a picture of it or its secret key here.",
                "Scan de QR-code die de site toont als je tweestapsverificatie aanzet, of plak hier een afbeelding ervan of de geheime sleutel.",
            )),
        };
        let mut ways = div().flex().items_center().gap(px(6.)).ml(px(-6.));
        #[cfg(target_os = "macos")]
        {
            ways = ways.child(
                ui::link(
                    "scan-screen",
                    Some("qr-code"),
                    t("Scan QR code on screen", "QR-code op scherm scannen"),
                )
                .on_click(cx.listener(|this, _, window, cx| this.scan_screen(window, cx))),
            );
        }
        ways = ways.child(
            ui::link("scan-file", Some("image-01"), t("Choose picture", "Afbeelding kiezen"))
                .on_click(cx.listener(|this, _, window, cx| this.scan_file(window, cx))),
        );
        if self.scanning {
            ways = ways.child(ui::spinner());
        }
        ui::vault_field(t("Two-factor secret", "Tweestapsgeheim"), field)
            .child(note)
            .child(ways)
    }

    fn totp_wrong(&self, cx: &App) -> bool {
        let totp = text(&self.totp, cx);
        self.start.kind() == Kind::Login && !totp.trim().is_empty() && parse_totp(&totp).is_none()
    }

    /// The item as the form has it now.
    fn item(&self, cx: &App) -> Result<VaultItem, SharedString> {
        let title = text(&self.title, cx).trim().to_string();
        if title.is_empty() {
            return Err(t("Give it a title.", "Geef het een titel.").into());
        }
        if self.totp_wrong(cx) {
            return Err(t("This isn't a two-factor secret.", "Dit is geen tweestapsgeheim.").into());
        }
        let notes = self.notes.read(cx).value().to_string();
        let mut item = self.start.clone();
        match &mut item {
            VaultItem::Login(login) => {
                let history = self.entry.is_some().then_some(&mut login.history);
                replace_password(&mut login.password, history, text(&self.password, cx));
                login.title = title;
                login.notes = notes;
                login.username = text(&self.username, cx);
                login.urls = self
                    .urls
                    .iter()
                    .map(|url| text(url, cx).trim().to_string())
                    .filter(|url| !url.is_empty())
                    .collect();
                login.totp = text(&self.totp, cx).trim().to_string();
                login.sign_ins = self
                    .sign_ins
                    .iter()
                    .map(|sign_in| SignIn {
                        provider: sign_in.provider.clone(),
                        account: text(&sign_in.account, cx).trim().to_string(),
                    })
                    .collect();
            }
            VaultItem::Note(note) => {
                note.title = title;
                note.notes = notes;
            }
            VaultItem::Card(card) => {
                card.title = title;
                card.notes = notes;
                card.holder = text(&self.holder, cx);
                card.number = text(&self.number, cx);
                card.expiry = text(&self.expiry, cx);
                card.code = text(&self.code, cx);
                card.pin = text(&self.pin, cx);
            }
            VaultItem::Password(item) => {
                let history = self.entry.is_some().then_some(&mut item.history);
                replace_password(&mut item.password, history, text(&self.password, cx));
                item.title = title;
                item.notes = notes;
                item.url = trimmed(&self.address, cx);
            }
            VaultItem::Api(item) => {
                item.title = title;
                item.notes = notes;
                item.username = trimmed(&self.username, cx);
                // Copied from a page, with the line end and all: a key never has those.
                replace_password(&mut item.key, None, trimmed(&self.password, cx));
                item.url = trimmed(&self.address, cx);
                item.expires = day(t("Expires", "Verloopt"), &trimmed(&self.expires, cx))?;
            }
            VaultItem::Database(item) => {
                item.title = title;
                item.notes = notes;
                item.engine = trimmed(&self.engine, cx);
                item.server = trimmed(&self.address, cx);
                item.port = trimmed(&self.port, cx);
                item.database = trimmed(&self.database, cx);
                item.username = trimmed(&self.username, cx);
                replace_password(&mut item.password, None, text(&self.password, cx));
                item.options = trimmed(&self.options, cx);
            }
        }
        item.set_fields(self.own_fields(cx)?);
        if !item.within_limits() {
            return Err(vault::Error::TooLong.to_string().into());
        }
        Ok(item)
    }

    fn submit(&mut self, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        match self.item(cx) {
            Ok(item) => {
                self.busy = true;
                self.error = None;
                cx.emit(EditorEvent::Save(Box::new(item)));
            }
            Err(message) => self.error = Some(message),
        }
        cx.notify();
    }

    fn add_url(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.urls.len() >= MAX_URLS {
            return;
        }
        let input = cx.new(|cx| InputState::new(window, cx));
        self._subscriptions
            .push(cx.subscribe(&input, |this, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::PressEnter { .. }) {
                    this.submit(cx)
                }
            }));
        input.update(cx, |input, cx| input.focus(window, cx));
        self.urls.push(input);
        cx.notify();
    }

    fn remove_url(&mut self, index: usize, cx: &mut Context<Self>) {
        if index < self.urls.len() && self.urls.len() > 1 {
            self.urls.remove(index);
            cx.notify();
        }
    }

    fn push_sign_in(&mut self, sign_in: &SignIn, window: &mut Window, cx: &mut Context<Self>) {
        let account = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder(t("Which account (optional)", "Welk account (optioneel)"))
                .default_value(sign_in.account.clone())
        });
        let subscription = cx.subscribe(&account, |this, _, event: &InputEvent, cx| match event {
            InputEvent::Change => {
                this.error = None;
                cx.notify();
            }
            InputEvent::PressEnter { .. } => this.submit(cx),
            _ => {}
        });
        self.sign_ins.push(SignInField {
            id: self.next_field,
            provider: sign_in.provider.clone(),
            account,
            _subscription: subscription,
        });
        self.next_field += 1;
    }

    fn add_sign_in(&mut self, provider: &str, window: &mut Window, cx: &mut Context<Self>) {
        if self.sign_ins.len() >= MAX_SIGN_INS {
            return;
        }
        let mut sign_in = SignIn::default();
        sign_in.provider = provider.into();
        self.push_sign_in(&sign_in, window, cx);
        if let Some(added) = self.sign_ins.last() {
            added.account.update(cx, |input, cx| input.focus(window, cx));
        }
        cx.notify();
    }

    fn remove_sign_in(&mut self, id: usize, cx: &mut Context<Self>) {
        self.sign_ins.retain(|sign_in| sign_in.id != id);
        cx.notify();
    }

    /// The services this login signs in with, and the menu that adds one.
    fn render_sign_ins(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let rows: Vec<Div> = self
            .sign_ins
            .iter()
            .map(|field| {
                let id = field.id;
                let mut sign_in = SignIn::default();
                sign_in.provider = field.provider.clone();
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .flex_none()
                            .items_center()
                            .gap(px(8.))
                            .w(px(160.))
                            .px(px(4.))
                            .text_size(px(14.))
                            .child(
                                theme::hi(provider_icon(&field.provider))
                                    .size(px(16.))
                                    .text_color(theme::muted()),
                            )
                            .child(div().min_w_0().truncate().child(sign_in.name().to_string())),
                    )
                    .child(div().flex_1().min_w_0().child(ui::field(&field.account, window, cx)))
                    .child(
                        ui::icon_button(("remove-sign-in", id), "cancel-01")
                            .tooltip(ui::tip(t("Remove", "Weghalen")))
                            .on_click(cx.listener(move |this, _, _, cx| this.remove_sign_in(id, cx))),
                    )
            })
            .collect();
        let view = cx.entity().downgrade();
        let options = PROVIDERS
            .iter()
            .map(|(key, name)| (provider_icon(key), SharedString::from(*name)))
            .collect();
        let add = ui::menu_link(
            "add-sign-in",
            "add-01",
            t("Add Google, Apple or another", "Google, Apple of een ander toevoegen"),
            options,
            move |index, window, cx| {
                let Some((provider, _)) = PROVIDERS.get(index) else {
                    return;
                };
                let _ = view.update(cx, |this, cx| this.add_sign_in(provider, window, cx));
            },
        );
        ui::vault_field(
            t("Sign in with", "Inloggen met"),
            div()
                .flex()
                .flex_col()
                .gap(px(6.))
                .children(rows)
                .when(self.sign_ins.len() < MAX_SIGN_INS, |el| {
                    el.child(div().flex().ml(px(-6.)).child(add))
                }),
        )
    }

    /// Puts a field in the form. `masked`: a password starts as dots.
    fn push_field(&mut self, field: &Field, masked: bool, window: &mut Window, cx: &mut Context<Self>) {
        let kind = field.shown_as();
        let value = match kind {
            FieldKind::Date => vault::short_date(&field.value),
            _ => field.value.clone(),
        };
        let example = match kind {
            FieldKind::Url => "https://",
            FieldKind::Date => t("dd-mm-yyyy", "dd-mm-jjjj"),
            _ => "",
        };
        let label = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder(field_kind_name(kind))
                .default_value(field.label.clone())
        });
        let value = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder(example)
                .default_value(value)
                .masked(masked && kind == FieldKind::Password)
        });
        let hear = |input: &Entity<InputState>, cx: &mut Context<Self>| {
            cx.subscribe(input, |this, _, event: &InputEvent, cx| match event {
                InputEvent::Change => {
                    this.error = None;
                    cx.notify();
                }
                InputEvent::PressEnter { .. } => this.submit(cx),
                _ => {}
            })
        };
        let subscriptions = [hear(&label, cx), hear(&value, cx)];
        self.fields.push(OwnField {
            id: self.next_field,
            label,
            value,
            kind,
            stored_kind: field.kind.clone(),
            _subscriptions: subscriptions,
        });
        self.next_field += 1;
    }

    pub(super) fn add_field(&mut self, kind: FieldKind, window: &mut Window, cx: &mut Context<Self>) {
        if self.fields.len() >= MAX_FIELDS {
            return;
        }
        let field = Field {
            label: String::new(),
            value: String::new(),
            hidden: kind == FieldKind::Password,
            kind: kind.key().into(),
        };
        // Shown while it is typed, as the password of a new login is.
        self.push_field(&field, false, window, cx);
        if let Some(field) = self.fields.last() {
            field.label.update(cx, |input, cx| input.focus(window, cx));
        }
        cx.notify();
    }

    fn remove_field(&mut self, id: usize, cx: &mut Context<Self>) {
        self.fields.retain(|field| field.id != id);
        self.error = None;
        cx.notify();
    }

    /// The person's own fields as the form has them; one without a name and a value is left out.
    fn own_fields(&self, cx: &App) -> Result<Vec<Field>, SharedString> {
        let mut fields = Vec::new();
        for own in &self.fields {
            let label = text(&own.label, cx).trim().to_string();
            let mut value = text(&own.value, cx);
            if own.kind != FieldKind::Password {
                value = value.trim().to_string();
            }
            if label.is_empty() && value.is_empty() {
                continue;
            }
            let label = if label.is_empty() {
                field_kind_name(own.kind).to_string()
            } else {
                label
            };
            if own.kind == FieldKind::Date {
                value = day(&label, &value)?;
            }
            fields.push(Field {
                label,
                value,
                hidden: own.kind == FieldKind::Password,
                kind: own.stored_kind.clone(),
            });
        }
        Ok(fields)
    }

    /// The person's own fields, name before value, and the menu that adds one.
    fn render_own_fields(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let rows: Vec<Div> = self
            .fields
            .iter()
            .map(|field| {
                let id = field.id;
                let value = match field.kind {
                    FieldKind::Password => ui::secret_field(&field.value, window, cx),
                    _ => ui::field(&field.value, window, cx),
                };
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(div().flex_none().w(px(160.)).child(ui::field(&field.label, window, cx)))
                    .child(div().flex_1().min_w_0().child(value))
                    .child(
                        ui::icon_button(("remove-field", id), "cancel-01")
                            .tooltip(ui::tip(t("Remove", "Weghalen")))
                            .on_click(cx.listener(move |this, _, _, cx| this.remove_field(id, cx))),
                    )
            })
            .collect();
        let view = cx.entity().downgrade();
        let options = FieldKind::ALL
            .into_iter()
            .map(|kind| (field_icon(kind), field_kind_name(kind).into()))
            .collect();
        let add = ui::menu_link(
            "add-field",
            "add-01",
            t("Add field", "Veld toevoegen"),
            options,
            move |index, window, cx| {
                let Some(kind) = FieldKind::ALL.get(index).copied() else {
                    return;
                };
                let _ = view.update(cx, |this, cx| this.add_field(kind, window, cx));
            },
        );
        ui::vault_field(
            t("Own fields", "Eigen velden"),
            div()
                .flex()
                .flex_col()
                .gap(px(6.))
                .children(rows)
                .when(self.fields.len() < MAX_FIELDS, |el| {
                    el.child(div().flex().ml(px(-6.)).child(add))
                }),
        )
    }

    /// Which vault it is in; nothing to choose while there are none.
    fn render_group(&self, cx: &mut Context<Self>) -> Option<Div> {
        if self.groups.is_empty() {
            return None;
        }
        let place = self.groups.iter().position(|(id, _)| id == self.start.group());
        let mut options = vec![ui::SelectOption::new(t("No vault", "Geen kluis")).selected(place.is_none())];
        options.extend(
            self.groups
                .iter()
                .enumerate()
                .map(|(index, (_, name))| ui::SelectOption::new(name.clone()).selected(place == Some(index))),
        );
        let view = cx.entity().downgrade();
        let select = ui::select("group", options, move |index, _, cx| {
            let _ = view.update(cx, |this, cx| {
                let id = index.checked_sub(1).and_then(|index| this.groups.get(index));
                let id = id.map(|(id, _)| id.clone()).unwrap_or_default();
                this.start.set_group(&id);
                cx.notify();
            });
        });
        Some(ui::vault_field(t("Vault", "Kluis"), div().flex().child(select)))
    }

    /// Takes a passkey out of the form; it is gone once the form is saved.
    fn remove_passkey(&mut self, index: usize, cx: &mut Context<Self>) {
        if let VaultItem::Login(login) = &mut self.start {
            if index < login.passkeys.len() {
                login.passkeys.remove(index);
                cx.notify();
            }
        }
    }

    /// The passkeys of this login: made and used through the browser, so all there is to do is take one out.
    fn render_passkeys(&self, cx: &mut Context<Self>) -> Option<Div> {
        let VaultItem::Login(login) = &self.start else {
            return None;
        };
        if login.passkeys.is_empty() {
            return None;
        }
        let rows = login.passkeys.iter().enumerate().map(|(index, passkey)| {
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    ui::field_shell(false)
                        .px(px(12.))
                        .text_size(px(14.))
                        .child(div().truncate().child(passkey_name(passkey).to_string()))
                        .child(
                            div()
                                .flex_none()
                                .ml(px(8.))
                                .text_color(theme::muted())
                                .child(passkey.rp_id.clone()),
                        ),
                )
                .child(
                    ui::icon_button(("remove-passkey", index), "cancel-01")
                        .tooltip(ui::tip(t("Remove", "Weghalen")))
                        .on_click(cx.listener(move |this, _, _, cx| this.remove_passkey(index, cx))),
                )
        });
        Some(
            ui::vault_field(
                t("Passkeys", "Passkeys"),
                div().flex().flex_col().gap(px(6.)).children(rows),
            )
            .child(ui::hint(t(
                "Removing one here doesn't remove it at the site: do that there too.",
                "Haal je er hier een weg, dan kent de site hem nog: verwijder hem daar ook.",
            ))),
        )
    }

    // The generator.

    pub(super) fn toggle_generator(&mut self, cx: &mut Context<Self>) {
        if self.generator.take().is_none() {
            let options = stored_options();
            let length = cx.new(|_| {
                SliderState::new()
                    .min(8.)
                    .max(64.)
                    .step(1.)
                    .default_value(options.length as f32)
            });
            let subscription = cx.subscribe(&length, |this, _, event: &SliderEvent, cx| {
                if let SliderEvent::Change(value) = event {
                    let length = value.start().round() as usize;
                    this.generate(|options| options.length = length.clamp(8, 64), cx);
                }
            });
            self.generator = Some(Generator {
                options,
                password: generate_password(&options).unwrap_or_default(),
                length,
                _length: subscription,
            });
        }
        cx.notify();
    }

    /// Changes the choices and makes a password with them. One kind of character always stays on.
    fn generate(&mut self, change: impl FnOnce(&mut GeneratorOptions), cx: &mut Context<Self>) {
        let Some(generator) = &mut self.generator else { return };
        let mut next = generator.options;
        change(&mut next);
        if let Some(password) = generate_password(&next) {
            generator.options = next;
            generator.password = password;
            store_options(&next);
        }
        cx.notify();
    }

    fn use_generated(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(generator) = self.generator.take() else { return };
        self.password.update(cx, |input, cx| {
            input.set_value(generator.password.to_string(), window, cx);
            // Shown, so what will be saved can be seen.
            input.set_masked(false, window, cx);
        });
        self.error = None;
        cx.notify();
    }

    fn render_generator(&self, generator: &Generator, cx: &mut Context<Self>) -> Div {
        let options = generator.options;
        let kind = |id: &'static str, label: &'static str, on: bool, flip: fn(&mut GeneratorOptions)| {
            div()
                .id(id)
                .flex()
                .flex_1()
                .items_center()
                .justify_center()
                .h(px(28.))
                .rounded(theme::RADIUS_SM)
                .border_1()
                .text_size(px(12.5))
                .cursor_pointer()
                .map(|el| {
                    if on {
                        el.border_color(theme::mix(theme::primary_mark(), 40.))
                            .bg(theme::mix(theme::primary_mark(), 10.))
                            .text_color(theme::foreground())
                    } else {
                        el.border_color(theme::border())
                            .text_color(theme::muted())
                            .hover(|el| el.bg(theme::muted_bg()))
                    }
                })
                .child(label)
                .on_click(cx.listener(move |this, _, _, cx| this.generate(flip, cx)))
        };
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .p(px(12.))
            .rounded(theme::RADIUS)
            .border_1()
            .border_color(theme::border())
            .bg(theme::card())
            .child(
                div()
                    .flex()
                    .items_start()
                    .gap(px(8.))
                    .child(
                        // Letter by letter, so a long one wraps and digits and signs stand out.
                        div()
                            .flex()
                            .flex_wrap()
                            .flex_1()
                            .min_w_0()
                            .min_h(px(28.))
                            .items_center()
                            .font_family(theme::MONO)
                            .text_size(px(14.))
                            .children(generator.password.chars().map(|c| {
                                div()
                                    .text_color(if c.is_ascii_digit() {
                                        theme::primary_mark()
                                    } else if !c.is_ascii_alphanumeric() {
                                        theme::danger()
                                    } else {
                                        theme::foreground()
                                    })
                                    .child(c.to_string())
                            })),
                    )
                    .child(
                        ui::icon_button("generate-again", "refresh")
                            .tooltip(ui::tip(t("Another", "Andere")))
                            .on_click(cx.listener(|this, _, _, cx| this.generate(|_| {}, cx))),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .text_size(px(12.5))
                    .child(
                        div()
                            .flex_none()
                            .text_color(theme::muted())
                            .child(t("Length", "Lengte")),
                    )
                    .child(div().flex_1().child(Slider::new(&generator.length)))
                    .child(
                        div()
                            .flex_none()
                            .w(px(20.))
                            .text_right()
                            .child(options.length.to_string()),
                    ),
            )
            .child(
                div()
                    .flex()
                    .gap(px(6.))
                    .child(kind("kind-lower", "a–z", options.lower, |options| {
                        options.lower = !options.lower
                    }))
                    .child(kind("kind-upper", "A–Z", options.upper, |options| {
                        options.upper = !options.upper
                    }))
                    .child(kind("kind-digits", "0–9", options.digits, |options| {
                        options.digits = !options.digits
                    }))
                    .child(kind("kind-symbols", "!@#", options.symbols, |options| {
                        options.symbols = !options.symbols
                    })),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(12.))
                    .text_size(px(12.5))
                    .child(t("No look-alikes (0 O 1 l)", "Geen lijkende tekens (0 O 1 l)"))
                    .child(
                        Switch::new("no-lookalikes")
                            .checked(options.no_lookalikes)
                            .on_click(cx.listener(|this, on: &bool, _, cx| {
                                let on = *on;
                                this.generate(move |options| options.no_lookalikes = on, cx)
                            })),
                    ),
            )
            .child(
                ui::button(
                    "use-generated",
                    t("Use this password", "Dit wachtwoord gebruiken"),
                    Variant::Primary,
                )
                .w_full()
                .on_click(cx.listener(|this, _, window, cx| this.use_generated(window, cx))),
            )
    }

    /// The password, with the generator under it when that is open.
    fn render_password(&self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let field = ui::vault_field(
            t("Password", "Wachtwoord"),
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(ui::secret_field(&self.password, window, cx))
                .child(
                    ui::icon_button("generate-password", "magic-wand-01")
                        .tooltip(ui::tip(t("Generate password", "Wachtwoord genereren")))
                        .when(self.generator.is_some(), |el| el.bg(theme::muted_bg()))
                        .on_click(cx.listener(|this, _, _, cx| this.toggle_generator(cx))),
                ),
        );
        let mut fields = vec![field.into_any_element()];
        if let Some(generator) = &self.generator {
            fields.push(self.render_generator(generator, cx).into_any_element());
        }
        fields
    }

    fn render_api(&self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        vec![
            ui::vault_field(
                t("Username or ID", "Gebruikersnaam of ID"),
                ui::field(&self.username, window, cx),
            )
            .into_any_element(),
            ui::vault_field(t("Key", "Sleutel"), ui::secret_field(&self.password, window, cx)).into_any_element(),
            ui::vault_field(t("Address", "Adres"), ui::field(&self.address, window, cx)).into_any_element(),
            ui::vault_field(
                t("Expires (dd-mm-yyyy)", "Verloopt (dd-mm-jjjj)"),
                ui::field(&self.expires, window, cx),
            )
            .into_any_element(),
        ]
    }

    fn render_database(&self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut fields = vec![
            ui::vault_field(
                t("Type, such as PostgreSQL", "Soort, zoals PostgreSQL"),
                ui::field(&self.engine, window, cx),
            )
            .into_any_element(),
            div()
                .flex()
                .gap(px(12.))
                .child(
                    ui::vault_field(t("Server", "Server"), ui::field(&self.address, window, cx))
                        .flex_1()
                        .min_w_0(),
                )
                .child(
                    ui::vault_field(t("Port", "Poort"), ui::field(&self.port, window, cx))
                        .flex_none()
                        .w(px(110.)),
                )
                .into_any_element(),
            ui::vault_field(t("Database", "Database"), ui::field(&self.database, window, cx)).into_any_element(),
            ui::vault_field(t("Username", "Gebruikersnaam"), ui::field(&self.username, window, cx)).into_any_element(),
        ];
        fields.extend(self.render_password(window, cx));
        fields.push(
            ui::vault_field(
                t("Connection options", "Verbindingsopties"),
                ui::field(&self.options, window, cx),
            )
            .into_any_element(),
        );
        fields
    }

    fn render_login(&self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut fields = vec![
            ui::vault_field(t("Username", "Gebruikersnaam"), ui::field(&self.username, window, cx)).into_any_element(),
        ];
        fields.extend(self.render_password(window, cx));
        fields.push(self.render_sign_ins(window, cx).into_any_element());
        let removable = self.urls.len() > 1;
        fields.push(
            ui::vault_field(
                t("Website", "Website"),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .children(self.urls.iter().enumerate().map(|(index, url)| {
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .child(ui::field(url, window, cx))
                            .when(removable, |el| {
                                el.child(
                                    ui::icon_button(("remove-url", index), "cancel-01")
                                        .tooltip(ui::tip(t("Remove", "Weghalen")))
                                        .on_click(cx.listener(move |this, _, _, cx| this.remove_url(index, cx))),
                                )
                            })
                    }))
                    .when(self.urls.len() < MAX_URLS, |el| {
                        el.child(
                            div().flex().child(
                                ui::link("add-url", Some("add-01"), t("Add website", "Website toevoegen"))
                                    .ml(px(-6.))
                                    .on_click(cx.listener(|this, _, window, cx| this.add_url(window, cx))),
                            ),
                        )
                    }),
            )
            .into_any_element(),
        );
        fields.push(self.render_totp(window, cx).into_any_element());
        fields.extend(self.render_passkeys(cx).map(IntoElement::into_any_element));
        fields
    }

    fn render_card(&self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        vec![
            ui::vault_field(t("Cardholder", "Kaarthouder"), ui::field(&self.holder, window, cx)).into_any_element(),
            ui::vault_field(
                t("Card number", "Kaartnummer"),
                ui::mono_field(&self.number, window, cx),
            )
            .into_any_element(),
            div()
                .flex()
                .gap(px(12.))
                .child(ui::vault_field(t("Expires", "Geldig tot"), ui::mono_field(&self.expiry, window, cx)).flex_1())
                .child(
                    ui::vault_field(
                        t("Security code", "Beveiligingscode"),
                        ui::secret_field(&self.code, window, cx),
                    )
                    .flex_1(),
                )
                .into_any_element(),
            ui::vault_field(t("PIN", "Pincode"), ui::secret_field(&self.pin, window, cx)).into_any_element(),
        ]
    }
}

impl Render for ItemEditor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let heading = match (self.entry.is_some(), self.start.kind()) {
            (true, _) => t("Edit", "Bewerken"),
            (false, Kind::Login) => t("New login", "Nieuwe login"),
            (false, Kind::Note) => t("New secure note", "Nieuwe veilige notitie"),
            (false, Kind::Card) => t("New card", "Nieuwe kaart"),
            (false, Kind::Password) => t("New password", "Nieuw wachtwoord"),
            (false, Kind::Api) => t("New API credentials", "Nieuwe API-gegevens"),
            (false, Kind::Database) => t("New database", "Nieuwe database"),
        };
        let fields = match self.start.kind() {
            Kind::Login => self.render_login(window, cx),
            Kind::Card => self.render_card(window, cx),
            Kind::Note => Vec::new(),
            Kind::Password => {
                let mut fields = self.render_password(window, cx);
                let website = ui::vault_field(t("Website", "Website"), ui::field(&self.address, window, cx));
                fields.push(website.into_any_element());
                fields
            }
            Kind::Api => self.render_api(window, cx),
            Kind::Database => self.render_database(window, cx),
        };
        let save = ui::button("save", t("Save", "Opslaan"), Variant::Primary);
        div().id("editor").size_full().overflow_y_scroll().child(
            div()
                .flex()
                .flex_col()
                .gap(px(16.))
                .w_full()
                .max_w(px(560.))
                .mx_auto()
                .px(px(32.))
                .pt(px(28.))
                .pb(px(40.))
                .child(
                    div()
                        .text_size(px(20.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(heading),
                )
                .child(ui::vault_field(t("Title", "Titel"), ui::field(&self.title, window, cx)))
                .children(self.render_group(cx))
                .children(fields)
                .child(self.render_own_fields(window, cx))
                .child(ui::vault_field(
                    t("Notes", "Notities"),
                    ui::area(&self.notes, window, cx),
                ))
                .children(self.error.clone().map(ui::error))
                .child(
                    div()
                        .flex()
                        .justify_end()
                        .gap(px(8.))
                        .pt(px(4.))
                        .child(
                            ui::button("cancel", t("Cancel", "Annuleren"), Variant::Ghost)
                                .on_click(cx.listener(|_, _, _, cx| cx.emit(EditorEvent::Cancel))),
                        )
                        .child(if self.busy {
                            ui::disabled(save.child(ui::spinner()))
                        } else {
                            save.on_click(cx.listener(|this, _, _, cx| this.submit(cx)))
                        }),
                ),
        )
    }
}
