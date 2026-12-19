//! The closed vault: signing a device in to it, the master password, the
//! recovery key for when that is forgotten, setting a vault up, and the
//! emergency sheet with the two keys to keep.
//!
//! The vault has its own lock: the e-mail address, the secret key and the
//! master password, without an Even session. Even is asked once at most, to
//! set a vault up or to bring an older one to that lock.
//!
//! What is typed here goes to the key derivation on this device and nowhere
//! else. The API gets a proof made from it, never the password or a key.

use std::io::Write as _;
use std::path::PathBuf;

use even_vault_core::bytes::js_length;
use even_vault_core::groups::typed_length;
use even_vault_core::passphrase::generate_passphrase;
use even_vault_core::recovery::parse_recovery_key;
use even_vault_core::secret::{format_secret_key, parse_secret_key, SecretKey};
use even_vault_core::strength::{password_score, MIN_MASTER_LENGTH};
use even_vault_core::wire::KdfParams;
use gpui_kit::component::checkbox::Checkbox;
use gpui_kit::component::input::{InputEvent, InputState, TextareaState};
use gpui_kit::prelude::*;
use gpui_kit::*;
use zeroize::Zeroizing;

use crate::api::{Client, User};
use crate::i18n::t;
use crate::link::{self, Link};
use crate::shell::Session;
use crate::ui::{self, Variant};
use crate::vault::{self, Opened, Vault};
use crate::{clipboard, theme};

/// The page a closed vault shows: one column in the middle.
pub fn page(
    id: &'static str,
    icon: &str,
    title: impl Into<SharedString>,
    body: impl Into<SharedString>,
    content: impl IntoElement,
) -> Stateful<Div> {
    div()
        .id(id)
        .size_full()
        .overflow_y_scroll()
        .bg(theme::background())
        .child(
            div()
                .min_h(relative(1.))
                .flex()
                .items_center()
                .justify_center()
                .px(px(24.))
                .pt(px(64.))
                .pb(px(48.))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .w(px(400.))
                        .child(ui::gate_mark(icon))
                        .child(
                            div()
                                .text_size(px(22.))
                                .line_height(px(28.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(title.into()),
                        )
                        .child(
                            div()
                                .mt(px(8.))
                                .mb(px(24.))
                                .text_size(px(14.))
                                .line_height(px(22.))
                                .text_color(theme::muted())
                                .child(body.into()),
                        )
                        .child(content),
                ),
        )
}

/// `.vault-form`: the fields of a page, 14 apart.
pub fn form() -> Div {
    div().flex().flex_col().gap(px(14.))
}

/// The button a form ends with: as wide as the form, busy while it works.
pub fn submit(id: &'static str, label: impl Into<SharedString>, busy: bool, enabled: bool) -> Stateful<Div> {
    let button = ui::button(id, label, Variant::Primary)
        .h(px(40.))
        .w_full()
        .text_size(px(14.));
    let button = if busy { button.child(ui::spinner()) } else { button };
    if enabled && !busy {
        button
    } else {
        ui::disabled(button)
    }
}

/// A checkbox with words that wrap beside it; the words tick it too.
pub fn check(
    id: &'static str,
    checked: bool,
    label: impl Into<SharedString>,
    on_toggle: impl Fn(&bool, &mut Window, &mut App) + 'static,
) -> Div {
    let on_toggle = std::rc::Rc::new(on_toggle);
    let by_box = on_toggle.clone();
    div()
        .flex()
        .items_start()
        .gap(px(10.))
        .child(
            div().flex_none().pt(px(2.)).child(
                Checkbox::new(id)
                    .checked(checked)
                    .on_click(move |next, window, cx| by_box(next, window, cx)),
            ),
        )
        .child(
            div()
                .id((id, 1usize))
                .flex_1()
                .min_w_0()
                .text_size(px(13.))
                .line_height(px(20.))
                .cursor_pointer()
                .child(label.into())
                .on_click(move |_, window, cx| on_toggle(&!checked, window, cx)),
        )
}

fn secret_input(window: &mut Window, cx: &mut App) -> Entity<InputState> {
    cx.new(|cx| InputState::new(window, cx).masked(true))
}

/// What is in a field right now, in memory that is wiped when it is let go.
pub fn secret_of(input: &Entity<InputState>, cx: &App) -> Zeroizing<String> {
    Zeroizing::new(input.read(cx).value().to_string())
}

// ─── A new master password ──────────────────────────────────────────────────

/// Two fields for a new master password: its strength, a passphrase on
/// request, and whether both were typed the same.
pub struct NewPassword {
    password: Entity<InputState>,
    repeat: Entity<InputState>,
    labels: (SharedString, SharedString),
    /// The passphrase that was made here, while it is still the one in the field.
    made: Option<Zeroizing<String>>,
    _subscriptions: Vec<Subscription>,
}

/// Enter in one of the two fields.
pub struct SubmitNewPassword;

impl EventEmitter<SubmitNewPassword> for NewPassword {}

impl NewPassword {
    pub fn new(
        password: impl Into<SharedString>,
        repeat: impl Into<SharedString>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let fields = (secret_input(window, cx), secret_input(window, cx));
        let on_event =
            |_: &mut Self, _: &Entity<InputState>, event: &InputEvent, _: &mut Window, cx: &mut Context<Self>| {
                match event {
                    InputEvent::Change => cx.notify(),
                    InputEvent::PressEnter { .. } => cx.emit(SubmitNewPassword),
                    _ => {}
                }
            };
        let subscriptions = vec![
            cx.subscribe_in(&fields.0, window, on_event),
            cx.subscribe_in(&fields.1, window, on_event),
        ];
        Self {
            password: fields.0,
            repeat: fields.1,
            labels: (password.into(), repeat.into()),
            made: None,
            _subscriptions: subscriptions,
        }
    }

    pub fn value(&self, cx: &App) -> Zeroizing<String> {
        secret_of(&self.password, cx)
    }

    /// Strong enough, and typed twice the same.
    pub fn ready(&self, cx: &App) -> bool {
        let password = self.value(cx);
        password_score(&password) >= 2 && *password == *secret_of(&self.repeat, cx)
    }

    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        self.password.update(cx, |input, cx| input.focus(window, cx));
    }

    pub fn clear(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.made = None;
        for field in [&self.password, &self.repeat] {
            field.update(cx, |input, cx| {
                input.set_value("", window, cx);
                input.set_masked(true, window, cx);
            });
        }
        cx.notify();
    }

    fn generate(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let phrase = generate_passphrase(5);
        self.password
            .update(cx, |input, cx| input.set_value(phrase.to_string(), window, cx));
        // Typed again below, never copied there: typing it is the first step to knowing it.
        self.repeat.update(cx, |input, cx| {
            input.set_value("", window, cx);
            input.focus(window, cx);
        });
        self.made = Some(phrase);
        cx.notify();
    }
}

impl Render for NewPassword {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let password = self.value(cx);
        let repeat = secret_of(&self.repeat, cx);
        let mismatch = !repeat.is_empty() && *repeat != *password;
        let generated = self.made.as_ref().filter(|made| ***made == *password).cloned();
        let strength = if password.is_empty() {
            ui::hint(t(
                "At least 12 characters. Four or more random words work well and are easy to remember.",
                "Minstens 12 tekens. Vier of meer willekeurige woorden werken goed en zijn makkelijk te onthouden.",
            ))
        } else if js_length(&password) < MIN_MASTER_LENGTH {
            ui::strength(0, t("Use at least 12 characters.", "Gebruik minstens 12 tekens."))
        } else {
            let score = password_score(&password);
            ui::strength(
                score,
                match score {
                    0 => t("Too weak", "Te zwak"),
                    1 => t("Weak", "Zwak"),
                    2 => t("Fair", "Redelijk"),
                    3 => t("Strong", "Sterk"),
                    _ => t("Very strong", "Heel sterk"),
                },
            )
        };
        form()
            .child(ui::vault_field(self.labels.0.clone(), ui::secret_field(&self.password, window, cx)))
            .child(strength)
            .when_some(generated.clone(), |el, made| {
                // Shown whole and readable, whatever the field above does: it has to be read to be remembered.
                el.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap(px(6.))
                        .p(px(12.))
                        .rounded(theme::RADIUS)
                        .border_1()
                        .border_color(theme::border())
                        .bg(theme::card())
                        .font_family(theme::MONO)
                        .text_size(px(14.))
                        .children(made.split('-').map(|word| {
                            div().px(px(8.)).py(px(3.)).rounded(theme::RADIUS_SM).bg(theme::muted_bg()).child(word.to_string())
                        })),
                )
                .child(ui::hint(t(
                    "Five random words: strong, and easier to remember than loose characters. Learn it by heart or write it down somewhere safe, then type it again below.",
                    "Vijf willekeurige woorden: sterk, en makkelijker te onthouden dan losse tekens. Leer het uit je hoofd of schrijf het op een veilige plek op, en typ het hieronder nog een keer.",
                )))
            })
            .child(
                div().flex().child(
                    ui::link(
                        "generate",
                        Some("magic-wand-01"),
                        if generated.is_some() {
                            t("Another", "Andere")
                        } else {
                            t("Generate a strong one", "Genereer een sterk wachtwoord")
                        },
                    )
                    .ml(px(-6.))
                    .on_click(cx.listener(|this, _, window, cx| this.generate(window, cx))),
                ),
            )
            .child(ui::vault_field(self.labels.1.clone(), ui::secret_field(&self.repeat, window, cx)))
            .when(mismatch, |el| {
                el.child(ui::error(t("The two passwords are not the same.", "De twee wachtwoorden zijn niet gelijk.")))
            })
    }
}

// ─── The emergency sheet ────────────────────────────────────────────────────

/// Shows the two keys to keep: once after setting up, moving or recovering,
/// and again from the security page.
pub struct Sheet {
    email: String,
    /// For a new device, with the master password.
    secret_key: Option<Zeroizing<String>>,
    /// For when the master password is forgotten.
    recovery_key: Zeroizing<String>,
    /// Asks to tick that it was kept, before going on.
    confirm: bool,
    kept: bool,
}

/// The sheet was read and can go.
pub struct SheetDone;

impl EventEmitter<SheetDone> for Sheet {}

fn file_text(email: &str, secret_key: Option<&str>, recovery_key: &str) -> String {
    let secret_key = secret_key.unwrap_or("-");
    t(
        format!(
            "Even inloggen: emergency sheet\n\nE-mail address\n{email}\n\nSecret key\n{secret_key}\nFor signing in on a new device, together with your master password.\n\nRecovery key\n{recovery_key}\nOpens your vault when you have forgotten your master password.\n\nMaster password\nNot on this sheet. Write it here by hand if you want it kept with the keys.\n\nKeep this sheet somewhere safe, away from your devices: print it and delete the file.\nWhoever has it can get into your vault.\n"
        ),
        format!(
            "Even inloggen: noodblad\n\nE-mailadres\n{email}\n\nGeheime sleutel\n{secret_key}\nOm in te loggen op een nieuw apparaat, samen met je hoofdwachtwoord.\n\nHerstelsleutel\n{recovery_key}\nOpent je kluis als je je hoofdwachtwoord bent vergeten.\n\nHoofdwachtwoord\nStaat niet op dit blad. Schrijf het er met de hand bij als je het bij de sleutels wilt bewaren.\n\nBewaar dit blad op een veilige plek, niet bij je apparaten: print het en verwijder het bestand.\nWie het heeft, kan in je kluis komen.\n"
        ),
    )
}

/// Writes the sheet to a new file in Downloads, readable by this user only. Never over a file that is there.
fn save_in_downloads(text: &str) -> std::io::Result<PathBuf> {
    let dir = dirs::download_dir().ok_or_else(|| std::io::Error::other("no Downloads folder"))?;
    let name = t("even-emergency-sheet", "even-noodblad");
    for copy in 1..100 {
        let path = dir.join(if copy == 1 {
            format!("{name}.txt")
        } else {
            format!("{name} ({copy}).txt")
        });
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        match options.open(&path) {
            Ok(mut file) => {
                file.write_all(text.as_bytes())?;
                return Ok(path);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(std::io::Error::other("too many copies"))
}

/// Shows a saved file in its folder.
fn reveal(path: &std::path::Path) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg("-R").arg(path).spawn();
    #[cfg(not(target_os = "macos"))]
    if let Some(dir) = path.parent() {
        let _ = open::that(dir);
    }
}

impl Sheet {
    pub fn new(
        email: String,
        secret_key: Option<Zeroizing<String>>,
        recovery_key: Zeroizing<String>,
        confirm: bool,
    ) -> Self {
        Self {
            email,
            secret_key,
            recovery_key,
            confirm,
            kept: false,
        }
    }

    fn save(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = Zeroizing::new(file_text(
            &self.email,
            self.secret_key.as_ref().map(|key| key.as_str()),
            &self.recovery_key,
        ));
        match save_in_downloads(&text) {
            Ok(path) => {
                ui::toast(
                    t("Emergency sheet saved in Downloads", "Noodblad opgeslagen in Downloads"),
                    window,
                    cx,
                );
                reveal(&path);
            }
            Err(_) => ui::toast_error(
                t(
                    "Saving the emergency sheet didn't work.",
                    "Het noodblad opslaan is niet gelukt.",
                ),
                window,
                cx,
            ),
        }
    }

    /// One key: what it is for, its groups, and a button that copies it.
    fn key(
        &self,
        id: &'static str,
        name: &'static str,
        purpose: &'static str,
        key: &Zeroizing<String>,
        copied: &'static str,
        cx: &mut Context<Self>,
    ) -> Div {
        let value = key.clone();
        div()
            .flex()
            .flex_col()
            .gap(px(8.))
            .p(px(14.))
            .rounded(theme::RADIUS)
            .border_1()
            .border_color(theme::border())
            .bg(theme::card())
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(div().font_weight(FontWeight::MEDIUM).child(name))
                            .child(
                                div()
                                    .text_size(px(12.5))
                                    .line_height(px(18.))
                                    .text_color(theme::muted())
                                    .child(purpose),
                            ),
                    )
                    .child(
                        ui::icon_button(id, "copy-01")
                            .tooltip(ui::tip(t("Copy", "Kopiëren")))
                            .on_click(cx.listener(move |_, _, window, cx| {
                                clipboard::copy(&value, cx);
                                ui::toast(copied, window, cx);
                            })),
                    ),
            )
            .child(
                // The recovery key's ten groups do not fit on one line: two even rows read better
                // than nine groups and a stray one.
                div()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .font_family(theme::MONO)
                    .text_size(px(14.))
                    .children({
                        let groups: Vec<&str> = key.split('-').collect();
                        let row = if groups.len() > 8 {
                            groups.len().div_ceil(2)
                        } else {
                            groups.len().max(1)
                        };
                        groups
                            .chunks(row)
                            .map(|groups| {
                                div()
                                    .flex()
                                    .gap(px(8.))
                                    .children(groups.iter().map(|group| div().child(group.to_string())))
                            })
                            .collect::<Vec<_>>()
                    }),
            )
    }
}

impl Render for Sheet {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let can_go = !self.confirm || self.kept;
        let content = form()
            .children(self.secret_key.clone().map(|key| {
                self.key(
                    "copy-secret-key",
                    t("Secret key", "Geheime sleutel"),
                    t(
                        "For signing in on a new device, together with your master password.",
                        "Om in te loggen op een nieuw apparaat, samen met je hoofdwachtwoord.",
                    ),
                    &key,
                    t(
                        "Secret key copied. The clipboard clears in 30 seconds.",
                        "Geheime sleutel gekopieerd. Het klembord wordt na 30 seconden gewist.",
                    ),
                    cx,
                )
            }))
            .child(self.key(
                "copy-recovery-key",
                t("Recovery key", "Herstelsleutel"),
                t(
                    "Opens your vault when you have forgotten your master password.",
                    "Opent je kluis als je je hoofdwachtwoord bent vergeten.",
                ),
                &self.recovery_key.clone(),
                t(
                    "Recovery key copied. The clipboard clears in 30 seconds.",
                    "Herstelsleutel gekopieerd. Het klembord wordt na 30 seconden gewist.",
                ),
                cx,
            ))
            .child(
                div().flex().child(
                    ui::button_with_icon(
                        "save-sheet",
                        "download-04",
                        t("Save in Downloads", "Opslaan in Downloads"),
                        Variant::Outline,
                    )
                    .on_click(cx.listener(|this, _, window, cx| this.save(window, cx))),
                ),
            )
            .when(self.confirm, |el| {
                el.child(check(
                    "kept",
                    self.kept,
                    t(
                        "I have kept both keys somewhere safe.",
                        "Ik heb beide sleutels op een veilige plek bewaard.",
                    ),
                    cx.listener(|this, kept: &bool, _, cx| {
                        this.kept = *kept;
                        cx.notify();
                    }),
                ))
            })
            .child(
                submit(
                    "done",
                    if self.confirm {
                        t("Open my vault", "Mijn kluis openen")
                    } else {
                        t("Done", "Klaar")
                    },
                    false,
                    can_go,
                )
                .when(can_go, |el| el.on_click(cx.listener(|_, _, _, cx| cx.emit(SheetDone)))),
            );
        page(
            "emergency-sheet",
            "key-01",
            t("Keep your emergency sheet", "Bewaar je noodblad"),
            t(
                "These two keys are your way back in. Write them down or print the saved file, and keep them somewhere safe, away from this device. Without the recovery key and without your master password, your vault is gone for good.",
                "Deze twee sleutels zijn je weg terug naar binnen. Schrijf ze op of print het opgeslagen bestand, en bewaar ze op een veilige plek, niet op dit apparaat. Zonder de herstelsleutel en zonder je hoofdwachtwoord is je kluis voorgoed weg.",
            ),
            content,
        )
    }
}

// ─── The gate ───────────────────────────────────────────────────────────────

/// Where a closed vault starts from.
pub enum Start {
    /// This device is not one of a vault's own: the e-mail address, the secret key and the master password.
    SignIn {
        email: String,
        secret_key: Option<Zeroizing<String>>,
        notice: Option<SharedString>,
    },
    /// This device is one of the vault's own: the master password.
    Linked(Link),
    /// Signed in to Even, and there is no vault yet.
    Setup(Session),
    /// Signed in to Even, with a vault from before the lock of its own.
    Move(Session, KdfParams),
}

pub enum GateEvent {
    /// The vault is open: take it with [`Gate::take_opened`].
    Opened,
    /// Go on with the Even account: a new vault, or one from before the lock of its own.
    UseEven,
    /// Back from the Even account to signing in.
    LeaveEven,
    /// The person asked to sign out on this device.
    Forget,
    /// The older vault was deleted: a new one is set up next, for who is signed in to Even.
    StartedOver(Session),
}

impl EventEmitter<GateEvent> for Gate {}

enum Mode {
    SignIn,
    Unlock,
    Setup,
    Move,
    Recover,
    /// The vault is open already; the emergency sheet shows first.
    Sheet(Entity<Sheet>),
}

pub struct Gate {
    start: Start,
    /// The API as nobody yet: where the vault's own lock is proven.
    door: Client,
    mode: Mode,
    email: Entity<InputState>,
    secret_key: Entity<InputState>,
    password: Entity<InputState>,
    new_password: Entity<NewPassword>,
    recovery_key: Entity<TextareaState>,
    understood: bool,
    /// The question before an older vault is deleted to start over.
    starting_over: bool,
    busy: bool,
    error: Option<SharedString>,
    opened: Option<(Session, Vault)>,
    _subscriptions: Vec<Subscription>,
}

/// Keeps a secret key that was just made, before the API hears of its lock (src/link.rs).
fn keeper(user: &User) -> impl Fn(&SecretKey) {
    let (email, id) = (user.email.clone(), user.id.clone());
    move |secret_key| link::keep_pending(&email, &id, &format_secret_key(secret_key))
}

impl Gate {
    pub fn new(start: Start, door: Client, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let email = cx.new(|cx| InputState::new(window, cx).placeholder(t("you@example.com", "jij@voorbeeld.nl")));
        let secret_key = cx.new(|cx| {
            InputState::new(window, cx)
                .masked(true)
                .placeholder("XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX")
        });
        let password = secret_input(window, cx);
        let (first, second) = if matches!(start, Start::Setup(_)) {
            (
                t("Master password", "Hoofdwachtwoord"),
                t("Repeat master password", "Herhaal hoofdwachtwoord"),
            )
        } else {
            (
                t("New master password", "Nieuw hoofdwachtwoord"),
                t("Repeat new master password", "Herhaal nieuw hoofdwachtwoord"),
            )
        };
        let new_password = cx.new(|cx| NewPassword::new(first, second, window, cx));
        let recovery_key = cx.new(|cx| {
            TextareaState::new(window, cx)
                .rows(2)
                .placeholder("XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX")
        });
        let typed = |this: &mut Self,
                     _: &Entity<InputState>,
                     event: &InputEvent,
                     window: &mut Window,
                     cx: &mut Context<Self>| {
            match event {
                InputEvent::Change => cx.notify(),
                InputEvent::PressEnter { .. } => this.submit(window, cx),
                _ => {}
            }
        };
        let subscriptions = vec![
            cx.subscribe_in(&email, window, typed),
            cx.subscribe_in(&secret_key, window, typed),
            cx.subscribe_in(&password, window, typed),
            cx.subscribe_in(&recovery_key, window, |_, _, event: &InputEvent, _, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify()
                }
            }),
            cx.observe(&new_password, |_, _, cx| cx.notify()),
            cx.subscribe_in(&new_password, window, |this, _, _: &SubmitNewPassword, window, cx| {
                this.submit(window, cx)
            }),
        ];
        let mode = match &start {
            Start::SignIn {
                email: known,
                secret_key: kept,
                ..
            } => {
                email.update(cx, |input, cx| input.set_value(known.clone(), window, cx));
                if let Some(kept) = kept {
                    secret_key.update(cx, |input, cx| input.set_value(kept.to_string(), window, cx));
                }
                let first = if known.is_empty() {
                    &email
                } else if kept.is_none() {
                    &secret_key
                } else {
                    &password
                };
                first.update(cx, |input, cx| input.focus(window, cx));
                Mode::SignIn
            }
            Start::Linked(_) => {
                password.update(cx, |input, cx| input.focus(window, cx));
                Mode::Unlock
            }
            Start::Setup(_) => {
                new_password.update(cx, |fields, cx| fields.focus(window, cx));
                Mode::Setup
            }
            Start::Move(..) => {
                password.update(cx, |input, cx| input.focus(window, cx));
                Mode::Move
            }
        };
        let mut gate = Self {
            start,
            door,
            mode,
            email,
            secret_key,
            password,
            new_password,
            recovery_key,
            understood: false,
            starting_over: false,
            busy: false,
            error: None,
            opened: None,
            _subscriptions: subscriptions,
        };
        #[cfg(debug_assertions)]
        match std::env::var("EVEN_DEMO").as_deref() {
            Ok("recover") => gate.mode = Mode::Recover,
            Ok("startover") => gate.starting_over = true,
            Ok("sheet") => {
                let vault = Vault::demo();
                let sheet = cx.new(|_| {
                    Sheet::new(
                        "demo@example.com".into(),
                        vault.secret_key(),
                        Zeroizing::new("ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789-ABCD-EFGH".into()),
                        true,
                    )
                });
                gate.mode = Mode::Sheet(sheet);
            }
            _ => {}
        }
        #[cfg(not(debug_assertions))]
        let _ = &mut gate;
        gate
    }

    /// The vault this gate opened and whose it is, once.
    pub fn take_opened(&mut self) -> Option<(Session, Vault)> {
        self.opened.take()
    }

    /// The Even session this gate works with, while a vault is set up or moved.
    fn even(&self) -> Option<&Session> {
        match &self.start {
            Start::Setup(session) | Start::Move(session, _) => Some(session),
            _ => None,
        }
    }

    /// Whose vault, when that is known without asking.
    fn known_email(&self) -> Option<String> {
        match &self.start {
            Start::Linked(link) => Some(link.email.clone()),
            Start::Setup(session) | Start::Move(session, _) => Some(session.user.email.clone()),
            Start::SignIn { .. } => None,
        }
    }

    fn email_typed(&self, cx: &App) -> String {
        self.email.read(cx).value().trim().to_string()
    }

    fn failed(&mut self, error: vault::Error, wrong: &'static str, cx: &mut Context<Self>) {
        self.busy = false;
        self.error = Some(match error {
            vault::Error::WrongKey => wrong.into(),
            other => other.to_string().into(),
        });
        cx.notify();
    }

    /// The vault is open through its own lock: this device keeps its link, and
    /// the emergency sheet shows first when there are keys the person has not kept yet.
    fn entered(
        &mut self,
        opened: Opened,
        new_recovery_key: Option<Zeroizing<String>>,
        sheet: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.busy = false;
        self.error = None;
        link::store(&opened.link());
        let Opened {
            remote, owner, vault, ..
        } = opened;
        let secret_key = vault.secret_key();
        let recovery_key = new_recovery_key.or_else(|| vault.recovery_key().ok());
        let email = owner.email.clone();
        self.opened = Some((
            Session {
                remote,
                user: User {
                    id: owner.id,
                    email: owner.email,
                },
            },
            vault,
        ));
        // Right or wrong, the fields forget what was typed.
        self.new_password.update(cx, |fields, cx| fields.clear(window, cx));
        for input in [&self.password, &self.secret_key] {
            input.update(cx, |input, cx| {
                input.set_value("", window, cx);
                input.set_masked(true, window, cx);
            });
        }
        self.recovery_key
            .update(cx, |input, cx| input.set_value("", window, cx));
        match recovery_key.filter(|_| sheet) {
            Some(recovery_key) => {
                let sheet = cx.new(|_| Sheet::new(email, secret_key, recovery_key, true));
                self._subscriptions
                    .push(cx.subscribe(&sheet, |_, _, _: &SheetDone, cx| cx.emit(GateEvent::Opened)));
                self.mode = Mode::Sheet(sheet);
                cx.notify();
            }
            None => cx.emit(GateEvent::Opened),
        }
    }

    /// Enter in a field: what the page's button does.
    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.mode {
            Mode::SignIn => self.sign_in(window, cx),
            Mode::Unlock => self.unlock(window, cx),
            Mode::Setup => self.set_up(window, cx),
            Mode::Move => self.move_in(window, cx),
            Mode::Recover => self.recover(window, cx),
            Mode::Sheet(_) => {}
        }
    }

    fn begin(&mut self, cx: &mut Context<Self>) {
        self.busy = true;
        self.error = None;
        cx.notify();
    }

    fn can_sign_in(&self, cx: &App) -> bool {
        self.email_typed(cx).contains('@')
            && typed_length(&self.secret_key.read(cx).value()) > 0
            && !self.password.read(cx).value().is_empty()
    }

    fn sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy || !self.can_sign_in(cx) {
            return;
        }
        let typed = secret_of(&self.secret_key, cx);
        let Some(secret_key) = parse_secret_key(&typed) else {
            // Said here, before anything is asked of the API: a typing mistake is not a try.
            self.error = Some(
                if parse_recovery_key(&typed).is_some() {
                    t(
                        "That is your recovery key. The secret key is the shorter one of the two: 8 groups of 4 characters.",
                        "Dat is je herstelsleutel. De geheime sleutel is de kortste van de twee: 8 groepjes van 4 tekens.",
                    )
                } else {
                    t(
                        "That can't be a secret key: it has 8 groups of 4 characters. Check it for a typing mistake.",
                        "Dat kan geen geheime sleutel zijn: die heeft 8 groepjes van 4 tekens. Controleer hem op een typefout.",
                    )
                }
                .into(),
            );
            cx.notify();
            return;
        };
        self.begin(cx);
        let email = self.email_typed(cx);
        let password = secret_of(&self.password, cx);
        let door = self.door.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::sign_in(&door, &email, &secret_key, &password, vault::keeps_proof()) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok(opened) => this.entered(opened, None, false, window, cx),
                Err(error) => {
                    this.forget_password(window, cx);
                    this.failed(
                        error,
                        t(
                            "That e-mail address, secret key or master password isn't right.",
                            "Dat e-mailadres, die geheime sleutel of dat hoofdwachtwoord klopt niet.",
                        ),
                        cx,
                    )
                }
            });
        })
        .detach();
    }

    fn forget_password(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.password.update(cx, |input, cx| {
            input.set_value("", window, cx);
            input.set_masked(true, window, cx);
            input.focus(window, cx);
        });
    }

    fn unlock(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Start::Linked(link) = &self.start else { return };
        let password = secret_of(&self.password, cx);
        if self.busy || password.is_empty() {
            return;
        }
        let link = link.clone();
        self.begin(cx);
        let door = self.door.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::unlock(&door, &link, &password, vault::keeps_proof()) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok(opened) => this.entered(opened, None, false, window, cx),
                Err(error) => {
                    this.forget_password(window, cx);
                    this.failed(
                        error,
                        t("That master password isn't right.", "Dat hoofdwachtwoord klopt niet."),
                        cx,
                    )
                }
            });
        })
        .detach();
    }

    fn set_up(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(session) = self.even().cloned() else { return };
        if self.busy || !self.understood || !self.new_password.read(cx).ready(cx) {
            return;
        }
        self.begin(cx);
        let password = self.new_password.read(cx).value(cx);
        let door = self.door.clone();
        let task = cx.background_executor().spawn(async move {
            vault::setup(
                &session.remote,
                &door,
                &session.user,
                &password,
                vault::keeps_proof(),
                keeper(&session.user),
            )
        });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok((opened, recovery_key)) => this.entered(opened, Some(recovery_key), true, window, cx),
                Err(error) => this.failed(error, "", cx),
            });
        })
        .detach();
    }

    fn move_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Start::Move(session, kdf) = &self.start else { return };
        let password = secret_of(&self.password, cx);
        if self.busy || password.is_empty() {
            return;
        }
        let (session, kdf) = (session.clone(), kdf.clone());
        self.begin(cx);
        let door = self.door.clone();
        let task = cx.background_executor().spawn(async move {
            vault::move_in(
                &session.remote,
                &door,
                &session.user,
                &kdf,
                &password,
                vault::keeps_proof(),
                keeper(&session.user),
            )
        });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                // The recovery key stays the one that was kept; the sheet shows it beside the new secret key.
                Ok(opened) => this.entered(opened, None, true, window, cx),
                Err(error) => {
                    this.forget_password(window, cx);
                    this.failed(
                        error,
                        t("That master password isn't right.", "Dat hoofdwachtwoord klopt niet."),
                        cx,
                    )
                }
            });
        })
        .detach();
    }

    /// Deletes the older vault instead of moving it, after the question in
    /// [`Self::render_start_over`]; setting a new one up comes next.
    fn start_over(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Start::Move(session, _) = &self.start else { return };
        if self.busy {
            return;
        }
        let session = session.clone();
        self.begin(cx);
        let door = self.door.clone();
        let task = {
            let session = session.clone();
            cx.background_executor()
                .spawn(async move { vault::start_over(&session.remote, &door, &session.user) })
        };
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.starting_over = false;
                match result {
                    Ok(()) => {
                        this.busy = false;
                        this.forget_password(window, cx);
                        cx.emit(GateEvent::StartedOver(session));
                    }
                    Err(error) => this.failed(error, "", cx),
                }
            });
        })
        .detach();
    }

    fn recovery_key_typed(&self, cx: &App) -> Zeroizing<String> {
        Zeroizing::new(self.recovery_key.read(cx).value().to_string())
    }

    fn can_recover(&self, cx: &App) -> bool {
        (self.known_email().is_some() || self.email_typed(cx).contains('@'))
            && typed_length(&self.recovery_key_typed(cx)) == 40
            && self.new_password.read(cx).ready(cx)
    }

    fn recover(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy || !self.can_recover(cx) {
            return;
        }
        self.begin(cx);
        let key = self.recovery_key_typed(cx);
        let password = self.new_password.read(cx).value(cx);
        let door = self.door.clone();
        let email = self.known_email().unwrap_or_else(|| self.email_typed(cx));
        let even = self.even().cloned();
        let task = cx.background_executor().spawn(async move {
            match even {
                // A vault from before the lock of its own: recovered through Even, straight into that lock.
                Some(session) => vault::recover_in(
                    &session.remote,
                    &door,
                    &session.user,
                    &key,
                    &password,
                    vault::keeps_proof(),
                    keeper(&session.user),
                ),
                None => vault::recover(&door, &email, &key, &password, vault::keeps_proof()),
            }
        });
        let typed_email = self.known_email().is_none();
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok((opened, recovery_key)) => this.entered(opened, Some(recovery_key), true, window, cx),
                Err(error) => this.failed(
                    error,
                    if typed_email {
                        t(
                            "That e-mail address or recovery key isn't right.",
                            "Dat e-mailadres of die herstelsleutel klopt niet.",
                        )
                    } else {
                        t("That recovery key isn't right.", "Die herstelsleutel klopt niet.")
                    },
                    cx,
                ),
            });
        })
        .detach();
    }

    /// The page this gate starts from, to come back to.
    fn home(&self) -> Mode {
        match self.start {
            Start::SignIn { .. } => Mode::SignIn,
            Start::Linked(_) => Mode::Unlock,
            Start::Setup(_) => Mode::Setup,
            Start::Move(..) => Mode::Move,
        }
    }

    fn show(&mut self, mode: Mode, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.error = None;
        match mode {
            Mode::Recover if self.known_email().is_none() && self.email_typed(cx).is_empty() => {
                self.email.update(cx, |input, cx| input.focus(window, cx))
            }
            Mode::Recover => self.recovery_key.update(cx, |input, cx| input.focus(window, cx)),
            _ => self.password.update(cx, |input, cx| input.focus(window, cx)),
        }
        self.mode = mode;
        cx.notify();
    }

    /// Whose vault, and the way out: under the forms that know.
    fn account(&self, cx: &mut Context<Self>) -> Option<Div> {
        let (way_out, event): (_, fn() -> GateEvent) = match self.start {
            Start::Linked(_) => (t("Sign out on this device", "Uitloggen op dit apparaat"), || {
                GateEvent::Forget
            }),
            Start::Setup(_) | Start::Move(..) => (t("Cancel", "Annuleren"), || GateEvent::LeaveEven),
            Start::SignIn { .. } => return None,
        };
        Some(
            div()
                .mt(px(10.))
                .flex()
                .flex_wrap()
                .items_center()
                .justify_center()
                .gap(px(2.))
                .text_size(px(12.5))
                .text_color(theme::faint())
                .children(self.known_email())
                .child(
                    ui::link("gate-way-out", None, way_out).on_click(cx.listener(move |this, _, _, cx| {
                        if !this.busy {
                            cx.emit(event())
                        }
                    })),
                ),
        )
    }

    fn render_sign_in(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let ready = self.can_sign_in(cx);
        let notice = match &self.start {
            Start::SignIn { notice, .. } => notice.clone(),
            _ => None,
        };
        let content = form()
            .children(notice.map(|notice| ui::alert(None, div().line_height(px(20.)).child(notice), false)))
            .child(ui::vault_field(
                t("E-mail address", "E-mailadres"),
                ui::field(&self.email, window, cx).h(px(36.)),
            ))
            .child(ui::vault_field(
                t("Secret key", "Geheime sleutel"),
                ui::secret_field(&self.secret_key, window, cx),
            ))
            .child(ui::hint(t(
                "On your emergency sheet, and under Settings in Even inloggen on a device that is signed in.",
                "Op je noodblad, en bij Instellingen in Even inloggen op een apparaat dat al is ingelogd.",
            )))
            .child(ui::vault_field(
                t("Master password", "Hoofdwachtwoord"),
                ui::secret_field(&self.password, window, cx),
            ))
            .children(self.error.clone().map(ui::error))
            .child(
                submit(
                    "sign-in",
                    if self.busy {
                        t("Signing in…", "Inloggen…")
                    } else {
                        t("Sign in", "Inloggen")
                    },
                    self.busy,
                    ready,
                )
                .when(ready && !self.busy, |el| {
                    el.on_click(cx.listener(|this, _, window, cx| this.sign_in(window, cx)))
                }),
            )
            .child(
                div().flex().justify_center().child(
                    ui::link(
                        "forgot",
                        None,
                        t(
                            "Forgot your master password or lost your secret key?",
                            "Hoofdwachtwoord vergeten of geheime sleutel kwijt?",
                        ),
                    )
                    .on_click(cx.listener(|this, _, window, cx| this.show(Mode::Recover, window, cx))),
                ),
            )
            .child(
                div()
                    .mt(px(6.))
                    .pt(px(16.))
                    .border_t_1()
                    .border_color(theme::border())
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(2.))
                    .text_size(px(13.))
                    .line_height(px(20.))
                    .text_color(theme::muted())
                    .child(t(
                        "No vault yet, or one from the Even app without a secret key?",
                        "Nog geen kluis, of een uit de Even-app zonder geheime sleutel?",
                    ))
                    .child(
                        ui::link(
                            "use-even",
                            Some("arrow-up-right-01"),
                            t("Go on with your Even account", "Ga verder met je Even-account"),
                        )
                        .on_click(cx.listener(|this, _, _, cx| {
                            if !this.busy {
                                cx.emit(GateEvent::UseEven)
                            }
                        })),
                    ),
            );
        page(
            "sign-in",
            "square-lock-02",
            t("Sign in to your vault", "Log in bij je kluis"),
            t(
                "A new device needs three things: your e-mail address, your secret key and your master password. After that this device only asks for your master password.",
                "Een nieuw apparaat heeft drie dingen nodig: je e-mailadres, je geheime sleutel en je hoofdwachtwoord. Daarna vraagt dit apparaat alleen nog om je hoofdwachtwoord.",
            ),
            content,
        )
    }

    fn render_setup(&self, cx: &mut Context<Self>) -> Stateful<Div> {
        let ready = self.understood && self.new_password.read(cx).ready(cx);
        let content = form()
            .child(self.new_password.clone())
            .child(check(
                "understood",
                self.understood,
                t(
                    "I understand that Even can't reset this password for me.",
                    "Ik begrijp dat Even dit wachtwoord niet voor mij kan herstellen.",
                ),
                cx.listener(|this, understood: &bool, _, cx| {
                    this.understood = *understood;
                    cx.notify();
                }),
            ))
            .children(self.error.clone().map(ui::error))
            .child(
                submit(
                    "create",
                    if self.busy {
                        t("Creating your keys…", "Je sleutels worden gemaakt…")
                    } else {
                        t("Create vault", "Kluis aanmaken")
                    },
                    self.busy,
                    ready,
                )
                .when(ready && !self.busy, |el| {
                    el.on_click(cx.listener(|this, _, window, cx| this.set_up(window, cx)))
                }),
            )
            .children(self.account(cx));
        page(
            "setup",
            "square-lock-02",
            t("Set up your vault", "Stel je kluis in"),
            t(
                "Your vault is locked with a master password that only you know, and a secret key that this app makes and keeps on your devices. Everything in it is encrypted on this device before it is stored, so nobody else can read it. Not even us.",
                "Je kluis gaat op slot met een hoofdwachtwoord dat alleen jij kent, en een geheime sleutel die deze app maakt en op je apparaten bewaart. Alles erin wordt op dit apparaat versleuteld voordat het wordt opgeslagen, dus niemand anders kan het lezen. Wij ook niet.",
            ),
            content,
        )
    }

    /// The master password alone: on a device of the vault's own, or to move an older vault.
    fn render_password(&self, moving: bool, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let ready = !self.password.read(cx).value().is_empty();
        let label = match (moving, self.busy) {
            (false, false) => t("Unlock", "Ontgrendelen"),
            (false, true) => t("Unlocking…", "Ontgrendelen…"),
            (true, false) => t("Give it its own lock", "Geef hem een eigen slot"),
            (true, true) => t("Making your secret key…", "Je geheime sleutel wordt gemaakt…"),
        };
        let content = form()
            .child(ui::vault_field(
                t("Master password", "Hoofdwachtwoord"),
                ui::secret_field(&self.password, window, cx),
            ))
            .children(self.error.clone().map(ui::error))
            .child(
                submit("unlock", label, self.busy, ready).when(ready && !self.busy, |el| {
                    el.on_click(cx.listener(|this, _, window, cx| this.submit(window, cx)))
                }),
            )
            .child(
                div().flex().justify_center().child(
                    ui::link(
                        "forgot",
                        None,
                        t("Forgot your master password?", "Hoofdwachtwoord vergeten?"),
                    )
                    .on_click(cx.listener(|this, _, window, cx| this.show(Mode::Recover, window, cx))),
                ),
            )
            .when(moving, |el| {
                el.child(
                    div().flex().justify_center().child(
                        ui::link(
                            "start-over",
                            None,
                            t("Start over with an empty vault", "Opnieuw beginnen met een lege kluis"),
                        )
                        .on_click(cx.listener(|this, _, _, cx| {
                            if !this.busy {
                                this.starting_over = true;
                                cx.notify();
                            }
                        })),
                    ),
                )
            })
            .children(self.account(cx));
        if moving {
            page(
                "move",
                "key-01",
                t("Give your vault its own lock", "Geef je kluis een eigen slot"),
                t(
                    "Until now this vault opened after signing in to Even. From here on it opens with your e-mail address, your master password and a secret key that this app makes now, without your Even account. The Even app and the browser extension can't open it after this. Enter your master password to go on; it stays the same.",
                    "Tot nu toe ging deze kluis open na inloggen bij Even. Vanaf nu gaat hij open met je e-mailadres, je hoofdwachtwoord en een geheime sleutel die deze app nu maakt, zonder je Even-account. De Even-app en de browserextensie kunnen hem hierna niet meer openen. Vul je hoofdwachtwoord in om door te gaan; dat blijft hetzelfde.",
                ),
                content,
            )
        } else {
            page(
                "unlock",
                "square-lock-02",
                t("Your vault is locked", "Je kluis is op slot"),
                t(
                    "Enter your master password to open it.",
                    "Vul je hoofdwachtwoord in om hem te openen.",
                ),
                content,
            )
        }
    }

    fn render_recover(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let ready = self.can_recover(cx);
        let back = match self.start {
            Start::SignIn { .. } => t("Back to signing in", "Terug naar inloggen"),
            _ => t("Back to master password", "Terug naar hoofdwachtwoord"),
        };
        let content = form()
            .when(self.known_email().is_none(), |el| {
                el.child(ui::vault_field(
                    t("E-mail address", "E-mailadres"),
                    ui::field(&self.email, window, cx).h(px(36.)),
                ))
            })
            .child(ui::vault_field(
                t("Recovery key", "Herstelsleutel"),
                ui::area(&self.recovery_key, window, cx)
                    .font_family(theme::MONO)
                    .text_size(px(13.)),
            ))
            .child(self.new_password.clone())
            .children(self.error.clone().map(ui::error))
            .child(
                submit(
                    "recover",
                    if self.busy {
                        t("Recovering…", "Herstellen…")
                    } else {
                        t("Recover vault", "Kluis herstellen")
                    },
                    self.busy,
                    ready,
                )
                .when(ready && !self.busy, |el| {
                    el.on_click(cx.listener(|this, _, window, cx| this.recover(window, cx)))
                }),
            )
            .child(
                div()
                    .flex()
                    .justify_center()
                    .child(
                        ui::link("back", None, back).on_click(cx.listener(|this, _, window, cx| {
                            let home = this.home();
                            this.show(home, window, cx)
                        })),
                    ),
            );
        page(
            "recover",
            "key-01",
            t("Open with your recovery key", "Openen met je herstelsleutel"),
            t(
                "Enter the recovery key from your emergency sheet, and choose a new master password. You get a new recovery key afterwards; the old one stops working. Your secret key stays the same and comes back with your vault.",
                "Vul de herstelsleutel van je noodblad in, en kies een nieuw hoofdwachtwoord. Daarna krijg je een nieuwe herstelsleutel; de oude werkt dan niet meer. Je geheime sleutel blijft dezelfde en komt met je kluis terug.",
            ),
            content,
        )
    }
}

impl Gate {
    /// The question before the older vault is deleted: nothing brings it back.
    fn render_start_over(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        ui::modal(
            "start-over-question",
            ui::dialog_panel("start-over-panel", window)
                .child(ui::dialog_header(
                    t("Delete this vault and start over?", "Deze kluis verwijderen en opnieuw beginnen?"),
                    Some(
                        t(
                            "Everything in this vault is deleted for good, on every device and in the Even app and the browser extension. Nobody can bring it back, not even us. After that you set up a new, empty vault.",
                            "Alles in deze kluis wordt voorgoed verwijderd, op elk apparaat en in de Even-app en de browserextensie. Niemand kan het terughalen, wij ook niet. Daarna stel je een nieuwe, lege kluis in.",
                        )
                        .into(),
                    ),
                    true,
                ))
                .child(
                    ui::dialog_footer()
                        .child(
                            ui::button("start-over-cancel", t("Cancel", "Annuleren"), Variant::Outline).on_click(
                                cx.listener(|this, _, _, cx| {
                                    if !this.busy {
                                        this.starting_over = false;
                                        cx.notify();
                                    }
                                }),
                            ),
                        )
                        .child(
                            ui::button(
                                "start-over-confirm",
                                if self.busy {
                                    t("Deleting…", "Verwijderen…")
                                } else {
                                    t("Delete vault", "Kluis verwijderen")
                                },
                                Variant::Destructive,
                            )
                            .on_click(cx.listener(|this, _, window, cx| this.start_over(window, cx))),
                        ),
                ),
        )
    }
}

impl Render for Gate {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .size_full()
            .relative()
            .child(match &self.mode {
                Mode::SignIn => self.render_sign_in(window, cx).into_any_element(),
                Mode::Setup => self.render_setup(cx).into_any_element(),
                Mode::Unlock => self.render_password(false, window, cx).into_any_element(),
                Mode::Move => self.render_password(true, window, cx).into_any_element(),
                Mode::Recover => self.render_recover(window, cx).into_any_element(),
                Mode::Sheet(sheet) => sheet.clone().into_any_element(),
            })
            .when(self.starting_over, |el| el.child(self.render_start_over(window, cx)))
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, _, cx| {
                if this.starting_over && !this.busy && event.keystroke.key == "escape" {
                    this.starting_over = false;
                    cx.notify();
                }
            }))
    }
}

#[cfg(test)]
mod tests {
    // Named one by one: `use super::*` would bring in GPUI's own `test` macro over Rust's.
    use super::file_text;

    #[test]
    fn writes_both_keys_and_whose_they_are() {
        let text = file_text("someone@example.com", Some("AAAA-BBBB"), "CCCC-DDDD");
        assert!(text.contains("AAAA-BBBB"));
        assert!(text.contains("CCCC-DDDD"));
        assert!(text.contains("someone@example.com"));
    }
}
