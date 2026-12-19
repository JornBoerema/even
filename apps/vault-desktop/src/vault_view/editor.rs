//! Making an item, or changing one: the port of ItemEditor and the password
//! generator in apps/vault-web/src/components/{items,generator}.tsx.
//!
//! The editor only builds the item. Sealing and sending it is the open
//! vault's work (super::VaultView), which hears [`EditorEvent::Save`].

use even_vault_core::generator::{generate_password, GeneratorOptions};
use even_vault_core::items::{
    Field, FieldKind, Kind, PastPassword, SignIn, VaultItem, ENGINES, MAX_FIELDS, MAX_SIGN_INS, PROVIDERS,
};
use even_vault_core::totp::{parse_totp, totp_about};
use gpui_kit::component::input::{InputEvent, InputState, Textarea, TextareaState};
use gpui_kit::component::slider::{Slider, SliderEvent, SliderState};
use gpui_kit::component::switch::Switch;
use gpui_kit::prelude::*;
use gpui_kit::*;
use zeroize::{Zeroize as _, Zeroizing};

use super::detail::{avatar_of, engine_name, field_kind_name, kind_name, passkey_name, provider_icon};
use crate::date_picker::{Changed, DatePicker, Pick};
use crate::i18n::t;
use crate::ui::{self, FormRow, RowTrigger, SelectOption, Variant};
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
    expiry: Entity<DatePicker>,
    code: Entity<InputState>,
    pin: Entity<InputState>,
    /// The website of a password, the address of an API, the server of a database.
    address: Entity<InputState>,
    expires: Entity<DatePicker>,
    /// What kind of database it is: one of [`ENGINES`], or what it was saved as.
    engine: String,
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
    value: FieldValue,
    /// How it is typed and shown.
    kind: FieldKind,
    /// The kind as it was read; it may be one this version doesn't know.
    stored_kind: String,
    _subscriptions: [Subscription; 2],
}

/// What a field of the person's own holds: typed, or picked from a calendar.
enum FieldValue {
    Typed(Entity<InputState>),
    Date(Entity<DatePicker>),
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
        let address = input(address, false, cx);
        let [port, database, options] = match &start {
            VaultItem::Database(item) => [&item.port, &item.database, &item.options].map(String::as_str),
            _ => [""; 3],
        }
        .map(|value| input(value, false, cx));
        let engine = match &start {
            VaultItem::Database(item) => item.engine.clone(),
            _ => String::new(),
        };
        let (holder, number, code, pin) = match &start {
            VaultItem::Card(card) => (
                input(&card.holder, false, cx),
                input(&card.number, false, cx),
                input(&card.code, true, cx),
                input(&card.pin, true, cx),
            ),
            _ => (
                input("", false, cx),
                input("", false, cx),
                input("", false, cx),
                input("", false, cx),
            ),
        };
        let expiry = match &start {
            VaultItem::Card(card) => card.expiry.as_str(),
            _ => "",
        };
        let expiry = cx.new(|cx| DatePicker::new(Pick::Month, expiry, cx));
        let expires = cx.new(|cx| DatePicker::new(Pick::Day, expires, cx));
        for picker in [&expiry, &expires] {
            subscriptions.push(cx.subscribe(picker, |this, _, _: &Changed, cx| this.changed(cx)));
        }
        let notes = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(3, 14)
                .default_value(start.notes().to_string())
        });
        title.update(cx, |input, cx| {
            input.set_placeholder(t("Title", "Titel"), window, cx);
            input.focus(window, cx)
        });
        for (input, example) in [
            (&address, address_example(start.kind())),
            (&port, port_example(&engine)),
        ] {
            input.update(cx, |input, cx| input.set_placeholder(example, window, cx));
        }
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

    /// Something in the form is no longer what it was: what was wrong with it may be gone.
    fn changed(&mut self, cx: &mut Context<Self>) {
        self.error = None;
        cx.notify();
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
    fn render_totp(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let view = cx.entity().downgrade();
        let field = div()
            .font_family(theme::MONO)
            .child(ui::line_input(&self.totp).on_paste(move |item, window, cx| {
                view.update(cx, |this, cx| this.paste(item, window, cx))
                    .unwrap_or(false)
            }));
        let note = match &self.scanned {
            _ if self.totp_wrong(cx) => ui::error(t("This isn't a two-factor secret.", "Dit is geen tweestapsgeheim.")),
            Some(Err(why)) => ui::error(why.clone()),
            Some(Ok(whom)) if !text(&self.totp, cx).is_empty() => ui::hint(whom.clone()),
            _ if !text(&self.totp, cx).is_empty() => div(),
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
        let secret = FormRow::new(t("Two-factor secret", "Tweestapsgeheim"), field)
            .typed(&self.totp, window, cx)
            .note(note);
        ui::form_card("form-totp", vec![secret, FormRow::bare(ways)])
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
                card.expiry = self.expiry.read(cx).value().to_string();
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
                item.expires = self.expires.read(cx).value().to_string();
            }
            VaultItem::Database(item) => {
                item.title = title;
                item.notes = notes;
                item.engine = self.engine.clone();
                item.server = trimmed(&self.address, cx);
                item.port = trimmed(&self.port, cx);
                item.database = trimmed(&self.database, cx);
                item.username = trimmed(&self.username, cx);
                replace_password(&mut item.password, None, text(&self.password, cx));
                item.options = trimmed(&self.options, cx);
            }
        }
        item.set_fields(self.own_fields(cx));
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
        let input = cx.new(|cx| InputState::new(window, cx).placeholder("https://"));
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
    fn render_sign_ins(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let mut rows: Vec<FormRow> = Vec::new();
        for field in &self.sign_ins {
            let id = field.id;
            let mut sign_in = SignIn::default();
            sign_in.provider = field.provider.clone();
            rows.push(
                FormRow::text(
                    t(
                        format!("Sign in with {}", sign_in.name()),
                        format!("Inloggen met {}", sign_in.name()),
                    ),
                    &field.account,
                    window,
                    cx,
                )
                .leading(
                    theme::hi(provider_icon(&field.provider))
                        .size(px(20.))
                        .text_color(theme::muted()),
                )
                .action(
                    remove_button(("remove-sign-in", id))
                        .on_click(cx.listener(move |this, _, _, cx| this.remove_sign_in(id, cx))),
                ),
            );
        }
        if self.sign_ins.len() < MAX_SIGN_INS {
            let view = cx.entity().downgrade();
            let options = PROVIDERS
                .iter()
                .map(|(key, name)| (provider_icon(key), SharedString::from(*name)))
                .collect();
            rows.push(add_row(ui::menu_link(
                "add-sign-in",
                "add-01",
                t(
                    "Sign in with Google, Apple or another",
                    "Inloggen met Google, Apple of een ander",
                ),
                options,
                move |index, window, cx| {
                    let Some((provider, _)) = PROVIDERS.get(index) else {
                        return;
                    };
                    let _ = view.update(cx, |this, cx| this.add_sign_in(provider, window, cx));
                },
            )));
        }
        ui::form_card("form-sign-ins", rows)
    }

    /// Puts a field in the form. `masked`: a password starts as dots.
    fn push_field(&mut self, field: &Field, masked: bool, window: &mut Window, cx: &mut Context<Self>) {
        let kind = field.shown_as();
        let label = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder(field_kind_name(kind))
                .default_value(field.label.clone())
        });
        let hear = |input: &Entity<InputState>, cx: &mut Context<Self>| {
            cx.subscribe(input, |this, _, event: &InputEvent, cx| match event {
                InputEvent::Change => this.changed(cx),
                InputEvent::PressEnter { .. } => this.submit(cx),
                _ => {}
            })
        };
        let (value, heard) = if kind == FieldKind::Date {
            let picker = cx.new(|cx| DatePicker::new(Pick::Day, &field.value, cx));
            let heard = cx.subscribe(&picker, |this, _, _: &Changed, cx| this.changed(cx));
            (FieldValue::Date(picker), heard)
        } else {
            let input = cx.new(|cx| {
                InputState::new(window, cx)
                    .placeholder(match kind {
                        FieldKind::Url => "https://",
                        _ => t("Value", "Waarde"),
                    })
                    .default_value(field.value.clone())
                    .masked(masked && kind == FieldKind::Password)
            });
            let heard = hear(&input, cx);
            (FieldValue::Typed(input), heard)
        };
        let subscriptions = [hear(&label, cx), heard];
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
    fn own_fields(&self, cx: &App) -> Vec<Field> {
        let mut fields = Vec::new();
        for own in &self.fields {
            let label = text(&own.label, cx).trim().to_string();
            let mut value = match &own.value {
                FieldValue::Typed(input) => text(input, cx),
                FieldValue::Date(picker) => picker.read(cx).value().to_string(),
            };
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
            fields.push(Field {
                label,
                value,
                hidden: own.kind == FieldKind::Password,
                kind: own.stored_kind.clone(),
            });
        }
        fields
    }

    /// The person's own fields, name above value, and the menu that adds one.
    fn render_own_fields(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let mut rows: Vec<FormRow> = Vec::new();
        for field in &self.fields {
            let id = field.id;
            let row = match &field.value {
                FieldValue::Typed(input) if field.kind == FieldKind::Password => FormRow::secret("", input, window, cx),
                FieldValue::Typed(input) => FormRow::text("", input, window, cx),
                FieldValue::Date(picker) => {
                    let open = picker.read(cx).is_open();
                    FormRow::new("", picker.clone()).focused(open)
                }
            };
            rows.push(
                row.typed_label(&field.label, window, cx).action(
                    remove_button(("remove-field", id))
                        .on_click(cx.listener(move |this, _, _, cx| this.remove_field(id, cx))),
                ),
            );
        }
        if self.fields.len() < MAX_FIELDS {
            let view = cx.entity().downgrade();
            let options = FieldKind::ALL
                .into_iter()
                .map(|kind| (field_icon(kind), field_kind_name(kind).into()))
                .collect();
            rows.push(add_row(ui::menu_link(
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
            )));
        }
        ui::form_card("form-fields", rows)
    }

    /// Which vault it is in; nothing to choose while there are none.
    fn render_group(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.groups.is_empty() {
            return None;
        }
        let place = self.groups.iter().position(|(id, _)| id == self.start.group());
        let none = t("No vault", "Geen kluis");
        let current = place.map_or(none.into(), |place| self.groups[place].1.clone());
        let mut options = vec![SelectOption::new(none).selected(place.is_none())];
        options.extend(
            self.groups
                .iter()
                .enumerate()
                .map(|(index, (_, name))| SelectOption::new(name.clone()).selected(place == Some(index))),
        );
        let view = cx.entity().downgrade();
        let select = ui::choices(RowTrigger::small("group", current), options, move |index, _, cx| {
            let _ = view.update(cx, |this, cx| {
                let id = index.checked_sub(1).and_then(|index| this.groups.get(index));
                let id = id.map(|(id, _)| id.clone()).unwrap_or_default();
                this.start.set_group(&id);
                cx.notify();
            });
        });
        Some(select.into_any_element())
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
    fn render_passkeys(&self, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let VaultItem::Login(login) = &self.start else {
            return None;
        };
        if login.passkeys.is_empty() {
            return None;
        }
        let mut rows: Vec<FormRow> = Vec::new();
        for (index, passkey) in login.passkeys.iter().enumerate() {
            let name = div().truncate().child(passkey_name(passkey).to_string());
            rows.push(
                FormRow::new(format!("Passkey · {}", passkey.rp_id), name).action(
                    remove_button(("remove-passkey", index))
                        .on_click(cx.listener(move |this, _, _, cx| this.remove_passkey(index, cx))),
                ),
            );
        }
        rows.push(FormRow::bare(ui::hint(t(
            "Removing one here doesn't remove it at the site: do that there too.",
            "Haal je er hier een weg, dan kent de site hem nog: verwijder hem daar ook.",
        ))));
        Some(ui::form_card("form-passkeys", rows))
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
            .gap(px(14.))
            .p(px(16.))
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
    fn render_password(&self, window: &mut Window, cx: &mut Context<Self>) -> Vec<FormRow> {
        let field = FormRow::secret(t("Password", "Wachtwoord"), &self.password, window, cx).action(
            ui::icon_button("generate-password", "magic-wand-01")
                .tooltip(ui::tip(t("Generate password", "Wachtwoord genereren")))
                .when(self.generator.is_some(), |el| el.bg(theme::muted_bg()))
                .on_click(cx.listener(|this, _, _, cx| this.toggle_generator(cx))),
        );
        let mut rows = vec![field];
        if let Some(generator) = &self.generator {
            rows.push(FormRow::filled(self.render_generator(generator, cx)));
        }
        rows
    }

    /// The cards a login has beside its name and password.
    fn render_login(&self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let removable = self.urls.len() > 1;
        let mut websites: Vec<FormRow> = Vec::new();
        for (index, url) in self.urls.iter().enumerate() {
            let row = FormRow::text(t("Website", "Website"), url, window, cx);
            websites.push(if removable {
                row.action(
                    remove_button(("remove-url", index))
                        .on_click(cx.listener(move |this, _, _, cx| this.remove_url(index, cx))),
                )
            } else {
                row
            });
        }
        if self.urls.len() < MAX_URLS {
            websites.push(add_row(
                ui::link("add-url", Some("add-01"), t("Add website", "Website toevoegen"))
                    .on_click(cx.listener(|this, _, window, cx| this.add_url(window, cx))),
            ));
        }
        let mut cards = vec![
            ui::form_card("form-websites", websites).into_any_element(),
            self.render_sign_ins(window, cx).into_any_element(),
            self.render_totp(window, cx).into_any_element(),
        ];
        cards.extend(self.render_passkeys(cx).map(IntoElement::into_any_element));
        cards
    }

    /// Which kind of database: a list, with what it was saved as when that isn't on it.
    fn render_engine(&self, cx: &mut Context<Self>) -> FormRow {
        let mut names: Vec<String> = ENGINES.map(String::from).to_vec();
        if !self.engine.is_empty() && !names.contains(&self.engine) {
            names.insert(0, self.engine.clone());
        }
        let options = names
            .iter()
            .map(|name| SelectOption::new(engine_name(name).to_string()).selected(*name == self.engine))
            .collect();
        let trigger = RowTrigger::new(
            "engine",
            engine_name(&self.engine).to_string(),
            t("Choose a type", "Kies een soort"),
            "arrow-down-01",
        );
        let view = cx.entity().downgrade();
        let choice = ui::choices(trigger, options, move |index, window, cx| {
            let Some(name) = names.get(index).cloned() else { return };
            let _ = view.update(cx, |this, cx| {
                let example = port_example(&name);
                this.port
                    .update(cx, |input, cx| input.set_placeholder(example, window, cx));
                this.engine = name;
                this.changed(cx);
            });
        });
        FormRow::new(t("Type", "Soort"), choice)
    }

    /// The lines of the first card: what the item is about.
    fn render_main(&self, window: &mut Window, cx: &mut Context<Self>) -> Vec<FormRow> {
        match self.start.kind() {
            Kind::Note => Vec::new(),
            Kind::Login => {
                let username = t("Username", "Gebruikersnaam");
                let mut rows = vec![FormRow::text(username, &self.username, window, cx)];
                rows.extend(self.render_password(window, cx));
                rows
            }
            Kind::Password => {
                let mut rows = self.render_password(window, cx);
                rows.push(FormRow::text(t("Website", "Website"), &self.address, window, cx));
                rows
            }
            Kind::Card => {
                let open = self.expiry.read(cx).is_open();
                vec![
                    FormRow::text(t("Cardholder", "Kaarthouder"), &self.holder, window, cx),
                    FormRow::mono(t("Card number", "Kaartnummer"), &self.number, window, cx),
                    FormRow::new(t("Valid to", "Geldig tot"), self.expiry.clone()).focused(open),
                    FormRow::secret(t("Security code", "Beveiligingscode"), &self.code, window, cx),
                    FormRow::secret(t("PIN", "Pincode"), &self.pin, window, cx),
                ]
            }
            Kind::Api => {
                let open = self.expires.read(cx).is_open();
                let username = t("Username or ID", "Gebruikersnaam of ID");
                vec![
                    FormRow::text(username, &self.username, window, cx),
                    FormRow::secret(t("Key", "Sleutel"), &self.password, window, cx),
                    FormRow::text(t("Address", "Adres"), &self.address, window, cx),
                    FormRow::new(t("Expires", "Verloopt"), self.expires.clone()).focused(open),
                ]
            }
            Kind::Database => {
                let mut rows = vec![
                    self.render_engine(cx),
                    FormRow::text(t("Server", "Server"), &self.address, window, cx),
                    FormRow::text(t("Port", "Poort"), &self.port, window, cx),
                    FormRow::text(t("Database", "Database"), &self.database, window, cx),
                    FormRow::text(t("Username", "Gebruikersnaam"), &self.username, window, cx),
                ];
                rows.extend(self.render_password(window, cx));
                let options = t("Connection options", "Verbindingsopties");
                rows.push(FormRow::text(options, &self.options, window, cx));
                rows
            }
        }
    }

    /// The square the item will have, its title to type, and what and where it is.
    fn render_header(&self, cx: &mut Context<Self>) -> Div {
        // As it will look: the colour and letters of a login follow its title.
        let square = avatar_of(self.start.kind(), &text(&self.title, cx), 56.);
        let kind = match (self.entry.is_some(), self.start.kind()) {
            (true, kind) => kind_name(kind),
            (false, Kind::Login) => t("New login", "Nieuwe login"),
            (false, Kind::Note) => t("New secure note", "Nieuwe veilige notitie"),
            (false, Kind::Card) => t("New card", "Nieuwe kaart"),
            (false, Kind::Password) => t("New password", "Nieuw wachtwoord"),
            (false, Kind::Api) => t("New API credentials", "Nieuwe API-gegevens"),
            (false, Kind::Database) => t("New database", "Nieuwe database"),
        };
        div().flex().items_center().gap(px(16.)).child(square).child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .child(
                    ui::line_input_of(&self.title, 32.)
                        .text_size(px(24.))
                        .font_weight(FontWeight::BOLD),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(2.))
                        .text_size(px(13.5))
                        .text_color(theme::muted())
                        .child(kind)
                        .when_some(self.render_group(cx), |el, group| {
                            el.child(div().ml(px(6.)).child("·")).child(group)
                        }),
                ),
        )
    }

    /// Cancel and save, always in sight, with what stands in the way of saving beside them.
    fn render_bar(&self, cx: &mut Context<Self>) -> Div {
        let save = ui::button("save", t("Save", "Opslaan"), Variant::Primary);
        div().flex_none().border_t_1().border_color(theme::border()).child(
            div()
                .flex()
                .items_center()
                .gap(px(8.))
                .w_full()
                .max_w(px(FORM_WIDTH))
                .mx_auto()
                .px(px(32.))
                .py(px(12.))
                .child(div().flex_1().min_w_0().children(self.error.clone().map(ui::error)))
                .child(
                    ui::button("cancel", t("Cancel", "Annuleren"), Variant::Ghost)
                        .on_click(cx.listener(|_, _, _, cx| cx.emit(EditorEvent::Cancel))),
                )
                .child(if self.busy {
                    ui::disabled(save.child(ui::spinner()))
                } else {
                    save.on_click(cx.listener(|this, _, _, cx| this.submit(cx)))
                }),
        )
    }

    #[cfg(debug_assertions)]
    pub(super) fn demo_calendar(&mut self, cx: &mut Context<Self>) {
        let picker = match self.start.kind() {
            Kind::Card => &self.expiry,
            _ => &self.expires,
        };
        picker.update(cx, |picker, cx| picker.set_open(true, cx));
    }
}

/// As wide as an item is shown, so nothing jumps between looking and changing.
const FORM_WIDTH: f32 = 600.;

fn remove_button(id: impl Into<ElementId>) -> Stateful<Div> {
    ui::icon_button(id, "cancel-01").tooltip(ui::tip(t("Remove", "Weghalen")))
}

/// The last line of a card that can have more lines. The link brings 6 points of room of its own.
fn add_row(link: impl IntoElement) -> FormRow {
    FormRow::bare(div().flex().ml(px(-6.)).child(link))
}

fn address_example(kind: Kind) -> &'static str {
    match kind {
        Kind::Database => "db.example.com",
        _ => "https://",
    }
}

/// The port a database listens on unless told otherwise.
fn port_example(engine: &str) -> &'static str {
    match engine {
        "PostgreSQL" => "5432",
        "MySQL" | "MariaDB" => "3306",
        "Microsoft SQL Server" => "1433",
        "MongoDB" => "27017",
        "Redis" => "6379",
        "Oracle" => "1521",
        _ => "",
    }
}

impl Render for ItemEditor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let main = self.render_main(window, cx);
        let more = match self.start.kind() {
            Kind::Login => self.render_login(window, cx),
            _ => Vec::new(),
        };
        let notes = FormRow::new(
            t("Notes", "Notities"),
            Textarea::new(&self.notes)
                .appearance(false)
                .px(px(0.))
                .py(px(0.))
                .text_size(px(14.)),
        )
        .focused(self.notes.read(cx).focus_handle(cx).is_focused(window));
        let form = div()
            .flex()
            .flex_col()
            .gap(px(16.))
            .w_full()
            .max_w(px(FORM_WIDTH))
            .mx_auto()
            .px(px(32.))
            .pt(px(32.))
            .pb(px(32.))
            .child(self.render_header(cx).mb(px(8.)))
            .when(!main.is_empty(), |el| el.child(ui::form_card("form-main", main)))
            .children(more)
            .child(self.render_own_fields(window, cx))
            .child(ui::form_card("form-notes", vec![notes]));
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(div().id("editor").flex_1().min_h_0().overflow_y_scroll().child(form))
            .child(self.render_bar(cx))
    }
}
