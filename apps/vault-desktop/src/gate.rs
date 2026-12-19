//! The closed vault: setting it up, the master password, the recovery key
//! for when that is forgotten, and the sheet that shows a recovery key.
//! The port of apps/vault-web/src/components/gate.tsx, with its words.
//!
//! What is typed here goes to the key derivation on this device and nowhere
//! else. The API gets a proof made from it, never the password or the key.

use std::io::Write as _;
use std::path::PathBuf;

use even_vault_core::bytes::js_length;
use even_vault_core::passphrase::generate_passphrase;
use even_vault_core::strength::{password_score, MIN_MASTER_LENGTH};
use even_vault_core::wire::KdfParams;
use gpui_kit::component::checkbox::Checkbox;
use gpui_kit::component::input::{InputEvent, InputState, TextareaState};
use gpui_kit::prelude::*;
use gpui_kit::*;
use zeroize::Zeroizing;

use crate::i18n::t;
use crate::shell::Session;
use crate::ui::{self, Variant};
use crate::vault::{self, Vault};
use crate::{api, clipboard, theme};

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

// ─── The recovery key, shown ────────────────────────────────────────────────

/// Shows a recovery key: once after setting up or recovering, and again from the security page.
pub struct RecoverySheet {
    key: Zeroizing<String>,
    email: String,
    /// Asks to tick that it was kept, before going on.
    confirm: bool,
    kept: bool,
}

/// The sheet was read and can go.
pub struct SheetDone;

impl EventEmitter<SheetDone> for RecoverySheet {}

fn file_text(key: &str, email: &str) -> String {
    t(
        format!(
            "Even inloggen: recovery key for {email}\n\n{key}\n\nThis key opens your vault when you have forgotten your master password.\nKeep it somewhere safe. Whoever has this key and your Even account can open your vault.\n"
        ),
        format!(
            "Even inloggen: herstelsleutel voor {email}\n\n{key}\n\nMet deze sleutel open je je kluis als je je hoofdwachtwoord bent vergeten.\nBewaar hem op een veilige plek. Wie deze sleutel en je Even-account heeft, kan je kluis openen.\n"
        ),
    )
}

/// Writes the key to a new file in Downloads, readable by this user only. Never over a file that is there.
fn save_in_downloads(text: &str) -> std::io::Result<PathBuf> {
    let dir = dirs::download_dir().ok_or_else(|| std::io::Error::other("no Downloads folder"))?;
    let name = t("even-recovery-key", "even-herstelsleutel");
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

impl RecoverySheet {
    pub fn new(key: Zeroizing<String>, email: String, confirm: bool) -> Self {
        Self {
            key,
            email,
            confirm,
            kept: false,
        }
    }

    fn save(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = Zeroizing::new(file_text(&self.key, &self.email));
        match save_in_downloads(&text) {
            Ok(path) => {
                ui::toast(
                    t(
                        "Recovery key saved in Downloads",
                        "Herstelsleutel opgeslagen in Downloads",
                    ),
                    window,
                    cx,
                );
                reveal(&path);
            }
            Err(_) => ui::toast_error(
                t(
                    "Saving the recovery key didn't work.",
                    "De herstelsleutel opslaan is niet gelukt.",
                ),
                window,
                cx,
            ),
        }
    }
}

impl Render for RecoverySheet {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let can_go = !self.confirm || self.kept;
        let content = form()
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .justify_center()
                    .gap_x(px(8.))
                    .gap_y(px(10.))
                    .px(px(12.))
                    .py(px(16.))
                    .rounded(theme::RADIUS)
                    .border_1()
                    .border_color(theme::border())
                    .bg(theme::card())
                    .font_family(theme::MONO)
                    .text_size(px(15.))
                    .children(
                        self.key
                            .split('-')
                            .map(|group| div().w(px(66.)).text_center().child(group.to_string())),
                    ),
            )
            .child(
                div()
                    .flex()
                    .gap(px(8.))
                    .child(
                        ui::button_with_icon("copy-key", "copy-01", t("Copy", "Kopiëren"), Variant::Outline).on_click(
                            cx.listener(|this, _, window, cx| {
                                clipboard::copy(&this.key, cx);
                                ui::toast(
                                    t(
                                        "Recovery key copied. The clipboard clears in 30 seconds.",
                                        "Herstelsleutel gekopieerd. Het klembord wordt na 30 seconden gewist.",
                                    ),
                                    window,
                                    cx,
                                );
                            }),
                        ),
                    )
                    .child(
                        ui::button_with_icon(
                            "save-key",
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
                        "I have kept my recovery key somewhere safe.",
                        "Ik heb mijn herstelsleutel op een veilige plek bewaard.",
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
            "recovery-key",
            "key-01",
            t("Keep your recovery key", "Bewaar je herstelsleutel"),
            t(
                "This key opens your vault if you ever forget your master password. Write it down or print the saved file, and keep it somewhere safe, away from this device. Without it and without your master password, your vault is gone for good.",
                "Met deze sleutel open je je kluis als je je hoofdwachtwoord ooit vergeet. Schrijf hem op of print het opgeslagen bestand, en bewaar hem op een veilige plek, niet op dit apparaat. Zonder deze sleutel en zonder je hoofdwachtwoord is je kluis voorgoed weg.",
            ),
            content,
        )
    }
}

// ─── The gate ───────────────────────────────────────────────────────────────

pub enum GateEvent {
    /// The vault is open: take it with [`Gate::take_vault`].
    Opened,
    /// The API said the session is gone.
    SignedOut,
    /// The person asked to sign out.
    SignOut,
}

impl EventEmitter<GateEvent> for Gate {}

enum Mode {
    Setup,
    Unlock,
    Recover,
    /// The vault is open already; the fresh recovery key shows first.
    Key(Entity<RecoverySheet>),
}

pub struct Gate {
    session: Session,
    kdf: Option<KdfParams>,
    mode: Mode,
    password: Entity<InputState>,
    new_password: Entity<NewPassword>,
    recovery_key: Entity<TextareaState>,
    understood: bool,
    busy: bool,
    error: Option<SharedString>,
    opened: Option<Vault>,
    _subscriptions: Vec<Subscription>,
}

impl Gate {
    /// With `kdf`: the vault exists and asks for its master password. Without: there is none yet.
    pub fn new(session: Session, kdf: Option<KdfParams>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let password = secret_input(window, cx);
        let (first, second) = if kdf.is_some() {
            (
                t("New master password", "Nieuw hoofdwachtwoord"),
                t("Repeat new master password", "Herhaal nieuw hoofdwachtwoord"),
            )
        } else {
            (
                t("Master password", "Hoofdwachtwoord"),
                t("Repeat master password", "Herhaal hoofdwachtwoord"),
            )
        };
        let new_password = cx.new(|cx| NewPassword::new(first, second, window, cx));
        let recovery_key = cx.new(|cx| {
            TextareaState::new(window, cx)
                .rows(2)
                .placeholder("XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX")
        });
        let subscriptions = vec![
            cx.subscribe_in(
                &password,
                window,
                |this, _, event: &InputEvent, window, cx| match event {
                    InputEvent::Change => cx.notify(),
                    InputEvent::PressEnter { .. } => this.unlock(window, cx),
                    _ => {}
                },
            ),
            cx.subscribe_in(&recovery_key, window, |_, _, event: &InputEvent, _, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify()
                }
            }),
            cx.observe(&new_password, |_, _, cx| cx.notify()),
            cx.subscribe_in(
                &new_password,
                window,
                |this, _, _: &SubmitNewPassword, window, cx| match this.mode {
                    Mode::Setup => this.set_up(window, cx),
                    Mode::Recover => this.recover(window, cx),
                    _ => {}
                },
            ),
        ];
        let mode = if kdf.is_some() { Mode::Unlock } else { Mode::Setup };
        match mode {
            Mode::Unlock => password.update(cx, |input, cx| input.focus(window, cx)),
            _ => new_password.update(cx, |fields, cx| fields.focus(window, cx)),
        }
        let mut gate = Self {
            session,
            kdf,
            mode,
            password,
            new_password,
            recovery_key,
            understood: false,
            busy: false,
            error: None,
            opened: None,
            _subscriptions: subscriptions,
        };
        #[cfg(debug_assertions)]
        if std::env::var("EVEN_DEMO").as_deref() == Ok("recover") {
            gate.mode = Mode::Recover;
        }
        #[cfg(not(debug_assertions))]
        let _ = &mut gate;
        gate
    }

    /// The vault this gate opened, once.
    pub fn take_vault(&mut self) -> Option<Vault> {
        self.opened.take()
    }

    fn failed(&mut self, error: vault::Error, wrong: &'static str, cx: &mut Context<Self>) {
        self.busy = false;
        match error {
            vault::Error::Api(api::Error::SignedOut) => cx.emit(GateEvent::SignedOut),
            vault::Error::WrongKey => self.error = Some(wrong.into()),
            other => self.error = Some(other.to_string().into()),
        }
        cx.notify();
    }

    /// The vault is open; its fresh recovery key shows before anything else.
    fn opened_with_key(&mut self, vault: Vault, key: Zeroizing<String>, window: &mut Window, cx: &mut Context<Self>) {
        self.busy = false;
        self.opened = Some(vault);
        self.new_password.update(cx, |fields, cx| fields.clear(window, cx));
        let sheet = cx.new(|_| RecoverySheet::new(key, self.session.user.email.clone(), true));
        self._subscriptions
            .push(cx.subscribe(&sheet, |_, _, _: &SheetDone, cx| cx.emit(GateEvent::Opened)));
        self.mode = Mode::Key(sheet);
        cx.notify();
    }

    fn set_up(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy || !self.understood || !self.new_password.read(cx).ready(cx) {
            return;
        }
        self.busy = true;
        self.error = None;
        cx.notify();
        let password = self.new_password.read(cx).value(cx);
        let remote = self.session.remote.clone();
        let user_id = self.session.user.id.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::setup(&remote, &user_id, &password, vault::keeps_proof()) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok((vault, key)) => this.opened_with_key(vault, key, window, cx),
                Err(error) => this.failed(error, "", cx),
            });
        })
        .detach();
    }

    fn unlock(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let password = secret_of(&self.password, cx);
        let Some(kdf) = self.kdf.clone() else { return };
        if self.busy || password.is_empty() {
            return;
        }
        self.busy = true;
        self.error = None;
        cx.notify();
        let remote = self.session.remote.clone();
        let user_id = self.session.user.id.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::unlock(&remote, &user_id, &kdf, &password, vault::keeps_proof()) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                // Right or wrong, the field forgets what was typed.
                this.password.update(cx, |input, cx| {
                    input.set_value("", window, cx);
                    input.set_masked(true, window, cx);
                    input.focus(window, cx);
                });
                match result {
                    Ok(vault) => {
                        this.busy = false;
                        this.opened = Some(vault);
                        cx.emit(GateEvent::Opened);
                    }
                    Err(error) => this.failed(
                        error,
                        t("That master password isn't right.", "Dat hoofdwachtwoord klopt niet."),
                        cx,
                    ),
                }
            });
        })
        .detach();
    }

    fn recovery_key_typed(&self, cx: &App) -> Zeroizing<String> {
        Zeroizing::new(self.recovery_key.read(cx).value().to_string())
    }

    fn can_recover(&self, cx: &App) -> bool {
        let key = self.recovery_key_typed(cx);
        key.chars().filter(|c| !c.is_whitespace() && *c != '-').count() == 40 && self.new_password.read(cx).ready(cx)
    }

    fn recover(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy || !self.can_recover(cx) {
            return;
        }
        self.busy = true;
        self.error = None;
        cx.notify();
        let key = self.recovery_key_typed(cx);
        let password = self.new_password.read(cx).value(cx);
        let remote = self.session.remote.clone();
        let user_id = self.session.user.id.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::recover(&remote, &user_id, &key, &password, vault::keeps_proof()) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok((vault, key)) => {
                    this.recovery_key
                        .update(cx, |input, cx| input.set_value("", window, cx));
                    this.opened_with_key(vault, key, window, cx)
                }
                Err(error) => this.failed(
                    error,
                    t("That recovery key isn't right.", "Die herstelsleutel klopt niet."),
                    cx,
                ),
            });
        })
        .detach();
    }

    fn show(&mut self, mode: Mode, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.error = None;
        match mode {
            Mode::Recover => self.recovery_key.update(cx, |input, cx| input.focus(window, cx)),
            _ => self.password.update(cx, |input, cx| input.focus(window, cx)),
        }
        self.mode = mode;
        cx.notify();
    }

    /// Who is signed in, and the way out: under every form.
    fn account(&self, cx: &mut Context<Self>) -> Div {
        div()
            .mt(px(10.))
            .flex()
            .flex_wrap()
            .items_center()
            .justify_center()
            .gap(px(2.))
            .text_size(px(12.5))
            .text_color(theme::faint())
            .child(self.session.user.email.clone())
            .child(
                ui::link("gate-sign-out", None, t("Sign out", "Uitloggen"))
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(GateEvent::SignOut))),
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
            .child(self.account(cx));
        page(
            "setup",
            "square-lock-02",
            t("Set up your vault", "Stel je kluis in"),
            t(
                "Your vault is locked with a master password that only you know. Everything in it is encrypted on this device before it is stored, so nobody else can read it. Not even us.",
                "Je kluis gaat op slot met een hoofdwachtwoord dat alleen jij kent. Alles erin wordt op dit apparaat versleuteld voordat het wordt opgeslagen, dus niemand anders kan het lezen. Wij ook niet.",
            ),
            content,
        )
    }

    fn render_unlock(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let ready = !self.password.read(cx).value().is_empty();
        let content = form()
            .child(ui::vault_field(
                t("Master password", "Hoofdwachtwoord"),
                ui::secret_field(&self.password, window, cx),
            ))
            .children(self.error.clone().map(ui::error))
            .child(
                submit(
                    "unlock",
                    if self.busy {
                        t("Unlocking…", "Ontgrendelen…")
                    } else {
                        t("Unlock", "Ontgrendelen")
                    },
                    self.busy,
                    ready,
                )
                .when(ready && !self.busy, |el| {
                    el.on_click(cx.listener(|this, _, window, cx| this.unlock(window, cx)))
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
            .child(self.account(cx));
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

    fn render_recover(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let ready = self.can_recover(cx);
        let content = form()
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
                div().flex().justify_center().child(
                    ui::link("back", None, t("Back to master password", "Terug naar hoofdwachtwoord"))
                        .on_click(cx.listener(|this, _, window, cx| this.show(Mode::Unlock, window, cx))),
                ),
            );
        page(
            "recover",
            "key-01",
            t("Open with your recovery key", "Openen met je herstelsleutel"),
            t(
                "Enter the recovery key you kept when you set your vault up, and choose a new master password. You get a new recovery key afterwards; the old one stops working.",
                "Vul de herstelsleutel in die je bewaarde toen je je kluis instelde, en kies een nieuw hoofdwachtwoord. Daarna krijg je een nieuwe herstelsleutel; de oude werkt dan niet meer.",
            ),
            content,
        )
    }
}

impl Render for Gate {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div().size_full().relative().child(match &self.mode {
            Mode::Setup => self.render_setup(cx).into_any_element(),
            Mode::Unlock => self.render_unlock(window, cx).into_any_element(),
            Mode::Recover => self.render_recover(window, cx).into_any_element(),
            Mode::Key(sheet) => sheet.clone().into_any_element(),
        })
    }
}

#[cfg(test)]
mod tests {
    // Named one by one: `use super::*` would bring in GPUI's own `test` macro over Rust's.
    use super::file_text;

    #[test]
    fn writes_the_key_and_whose_it_is() {
        let text = file_text("AAAA-BBBB", "someone@example.com");
        assert!(text.contains("AAAA-BBBB"));
        assert!(text.contains("someone@example.com"));
    }
}
