//! The window: the closed vault (src/gate.rs) until the master password opens
//! it, then the vault (src/vault_view).
//!
//! The vault has its own lock, so this app holds no Even session. Signing in
//! to Even in the browser is asked once at most: to set a vault up, or to
//! bring a vault from before that lock to it. That session lives here in
//! memory until the vault has its lock, and is ended then.
//!
//! The keys that open the vault are made from the master password and the
//! secret key and live in the open vault alone: this file never sees them.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use even_vault_core::browser::{answer_exchange, open_ask, Ask, VERSION};
use even_vault_core::bytes::Key;
use futures::StreamExt as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Value};

use crate::api::{self, Client, User};
use crate::gate::{Gate, GateEvent, Start};
use crate::i18n::t;
use crate::ui::{self, Variant};
use crate::vault::{self, Remote, Vault};
use crate::vault_view::{VaultEvent, VaultView};
use crate::{auth, browser, clipboard, link, login_item, menu_bar, theme, toast, updates, window as app_window};

actions!(inloggen, [OpenSettings, LockVault, NewItem, SignOut]);

pub fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("cmd-,", OpenSettings, None),
        KeyBinding::new("cmd-l", LockVault, None),
        KeyBinding::new("cmd-n", NewItem, None),
    ]);
    // Heard by the app, not by the window's root: there an action only
    // arrives while something inside the window holds the keys, and with an
    // empty vault or after a dialog nothing does.
    cx.on_action(|_: &SignOut, cx| in_shell(cx, |shell, _, cx| shell.ask_forget(cx)));
    cx.on_action(|_: &LockVault, cx| in_shell(cx, |shell, _, cx| shell.with_vault(cx, |view, cx| view.lock(cx))));
    cx.on_action(|_: &OpenSettings, cx| {
        in_shell(cx, |shell, window, cx| {
            if let Screen::Open(view) = &shell.screen {
                view.update(cx, |view, cx| view.open_settings(window, cx));
            }
        })
    });
    cx.on_action(|_: &NewItem, cx| {
        in_shell(cx, |shell, window, cx| {
            if let Screen::Open(view) = &shell.screen {
                view.update(cx, |view, cx| view.choose_new(window, cx));
            }
        })
    });
}

/// The shell and its window, for the shortcuts.
struct Here {
    shell: WeakEntity<Shell>,
    window: AnyWindowHandle,
}

impl Global for Here {}

/// Does something in the shell, a moment later: an action arrives while its
/// window is being worked on, and a window is not worked on twice at once.
fn in_shell(cx: &mut App, f: impl FnOnce(&mut Shell, &mut Window, &mut Context<Shell>) + 'static) {
    cx.defer(move |cx| {
        let Some(here) = cx.try_global::<Here>() else { return };
        let (shell, window) = (here.shell.clone(), here.window);
        let _ = window.update(cx, |_, window, cx| {
            let _ = shell.update(cx, |shell, cx| f(shell, window, cx));
        });
    });
}

/// Whether the vault is open now, for the menu bar.
pub fn vault_is_open(cx: &App) -> bool {
    cx.try_global::<Here>()
        .and_then(|here| here.shell.upgrade())
        .is_some_and(|shell| matches!(shell.read(cx).screen, Screen::Open(_)))
}

/// Says why an update didn't go in.
pub fn update_failed(message: String, cx: &mut App) {
    in_shell(cx, move |_, window, cx| ui::toast_error(message, window, cx));
}

/// As many browser extensions as are heard at once: one per browser, and then some.
const MOST_TALKS: usize = 8;

/// Whose vault, and the way to it at the API.
#[derive(Clone)]
pub struct Session {
    pub remote: Remote,
    pub user: User,
}

enum Screen {
    /// Signing in to Even in the browser: `waiting` with the address while it is open there.
    Browser {
        waiting: Option<String>,
        error: bool,
    },
    Loading,
    Failed {
        message: SharedString,
        retry: bool,
    },
    Gate(Entity<Gate>),
    Open(Entity<VaultView>),
}

pub struct Shell {
    screen: Screen,
    /// The API as nobody yet: where the vault's own lock is proven.
    door: Client,
    /// Stops a sign-in that waits for the browser.
    cancel: Arc<AtomicBool>,
    /// The Even session's token while a vault is set up or moved. In memory only.
    even: Option<String>,
    /// The open vault's session through its own lock.
    session: Option<Session>,
    /// Asks before this device forgets its secret key.
    forgetting: bool,
    /// The conversations with browser extensions: the app's public key of each, and the key it led to.
    talks: Vec<(String, Key)>,
    /// Counts loads, so the answer for an earlier session is dropped.
    turn: u64,
    _subscriptions: Vec<Subscription>,
    _screen: Vec<Subscription>,
}

impl Shell {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        // "System" follows the computer when it turns light or dark.
        let appearance = cx.observe_window_appearance(window, |_, _, cx| theme::apply(cx));
        // Where the window is and how big, for the next launch.
        app_window::remember(window, cx);
        let bounds = cx.observe_window_bounds(window, |_, window, cx| app_window::remember(window, cx));
        // However the window came back: with it in front, the app belongs in the Dock.
        let shown = cx.observe_window_activation(window, |_, window, cx| {
            if window.is_window_active() {
                menu_bar::in_dock(cx);
            }
        });
        // The menu bar's menu follows the vault as it opens and locks.
        let changed = cx.observe_self(|_, cx| menu_bar::refresh(cx));
        cx.set_global(Here {
            shell: cx.weak_entity(),
            window: window.window_handle(),
        });
        let mut shell = Self {
            screen: Screen::Loading,
            door: Client::anonymous(),
            cancel: Arc::new(AtomicBool::new(false)),
            even: None,
            session: None,
            forgetting: false,
            talks: Vec::new(),
            turn: 0,
            _subscriptions: vec![appearance, bounds, shown, changed],
            _screen: Vec::new(),
        };
        // `EVEN_DEMO=…` shows a screen with made-up content and no API, to look at (scripts/shot.sh).
        #[cfg(debug_assertions)]
        if let Ok(demo) = std::env::var("EVEN_DEMO") {
            shell.demo(&demo, window, cx);
            // `EVEN_DEMO_KEY=new|settings|lock|close` does what that shortcut does, as the key would.
            // Once the window is drawn: before that nothing listens yet.
            if let Ok(key) = std::env::var("EVEN_DEMO_KEY") {
                cx.spawn_in(window, async move |_, cx| {
                    cx.background_executor()
                        .timer(std::time::Duration::from_millis(800))
                        .await;
                    let _ = cx.update(|window, cx| match key.as_str() {
                        "new" => window.dispatch_action(Box::new(NewItem), cx),
                        "settings" => window.dispatch_action(Box::new(OpenSettings), cx),
                        "close" => window.dispatch_action(Box::new(app_window::CloseWindow), cx),
                        "lock" => window.dispatch_action(Box::new(LockVault), cx),
                        _ => {}
                    });
                })
                .detach();
            }
            // `EVEN_DEMO_UPDATE=0.2.0|checking|current|failed` shows that version waiting, or that state.
            if let Ok(what) = std::env::var("EVEN_DEMO_UPDATE") {
                cx.defer(move |cx| updates::demo(&what, cx));
            }
            // `EVEN_DEMO_TOAST=done|undo|error|long` shows a toast that stays.
            match std::env::var("EVEN_DEMO_TOAST").as_deref() {
                Ok("undo") => ui::toast_with(
                    t("Moved to the bin", "Naar de prullenbak verplaatst"),
                    t("Undo", "Ongedaan maken"),
                    |_, _| {},
                    cx,
                ),
                Ok("error") => ui::toast_error(t("That didn't work.", "Dat is niet gelukt."), window, cx),
                Ok("long") => ui::toast_error(vault::Error::NotReady.to_string(), window, cx),
                Ok(_) => ui::toast(
                    t(
                        "Password copied. The clipboard clears in 30 seconds.",
                        "Wachtwoord gekopieerd. Het klembord wordt na 30 seconden gewist.",
                    ),
                    window,
                    cx,
                ),
                Err(_) => {}
            }
            // `EVEN_BROWSER_SOCKET=…` has the demo vault answer what an extension would ask, on that socket.
            if std::env::var_os("EVEN_BROWSER_SOCKET").is_some() {
                shell.hear_browsers(window, cx);
            }
            return shell;
        }
        shell.hear_browsers(window, cx);
        match (link::stored(), link::take_legacy_token()) {
            (Some(link), _) => shell.show_gate(Start::Linked(link), window, cx),
            // An earlier version kept an Even session: it goes on from there, once.
            (None, Some(token)) => shell.load(token, window, cx),
            (None, None) => shell.show_sign_in(String::new(), None, window, cx),
        }
        shell
    }

    #[cfg(debug_assertions)]
    fn demo(&mut self, demo: &str, window: &mut Window, cx: &mut Context<Self>) {
        use even_vault_core::secret::{format_secret_key, new_secret_key};
        self.door = Client::offline();
        let session = Session {
            remote: Remote::new(Client::offline()),
            user: User {
                id: "demo".into(),
                email: "demo@example.com".into(),
            },
        };
        let link = || link::Link {
            email: "demo@example.com".into(),
            user_id: "demo".into(),
            secret_key: format_secret_key(&new_secret_key()).to_string(),
            token: "demo".into(),
        };
        match demo {
            "signin" => self.gate(
                Start::SignIn {
                    email: String::new(),
                    secret_key: None,
                    notice: None,
                },
                window,
                cx,
            ),
            "browser" => {
                self.screen = Screen::Browser {
                    waiting: None,
                    error: false,
                }
            }
            "waiting" => {
                self.screen = Screen::Browser {
                    waiting: Some(api::auth_url()),
                    error: false,
                }
            }
            "loading" => self.screen = Screen::Loading,
            "failed" => {
                self.screen = Screen::Failed {
                    message: api::Error::Unreachable.to_string().into(),
                    retry: true,
                }
            }
            "setup" => self.gate(Start::Setup(session), window, cx),
            "move" | "startover" => {
                let mut kdf = Vault::demo().kdf().clone();
                kdf.v = None;
                self.gate(Start::Move(session, kdf), window, cx)
            }
            "unlock" | "recover" | "sheet" => self.gate(Start::Linked(link()), window, cx),
            "forget" => {
                self.gate(Start::Linked(link()), window, cx);
                self.forgetting = true;
            }
            _ => {
                self.session = Some(session.clone());
                self.show_vault(session, Vault::demo(), window, cx)
            }
        }
    }

    // The closed vault.

    fn gate(&mut self, start: Start, window: &mut Window, cx: &mut Context<Self>) {
        let door = self.door.clone();
        let gate = cx.new(|cx| Gate::new(start, door, window, cx));
        self._screen = vec![
            cx.subscribe_in(&gate, window, |this, gate, event: &GateEvent, window, cx| match event {
                GateEvent::Opened => {
                    if let Some((session, vault)) = gate.update(cx, |gate, _| gate.take_opened()) {
                        // The vault has its own lock now: whatever Even session led here is done.
                        this.even = None;
                        this.session = Some(session.clone());
                        // With a vault here, the extension and the menu bar are there from the start of the day.
                        login_item::add_once();
                        this.show_vault(session, vault, window, cx);
                    }
                }
                GateEvent::UseEven => this.start_sign_in(window, cx),
                GateEvent::LeaveEven => this.leave_even(window, cx),
                GateEvent::Forget => {
                    this.forgetting = true;
                    cx.notify();
                }
                // The older vault is gone: the same Even session sets the new one up.
                GateEvent::StartedOver(session) => this.show_gate(Start::Setup(session.clone()), window, cx),
            }),
        ];
        self.screen = Screen::Gate(gate);
        cx.notify();
    }

    fn show_gate(&mut self, start: Start, window: &mut Window, cx: &mut Context<Self>) {
        self.turn += 1;
        self.session = None;
        self.gate(start, window, cx);
    }

    /// A device that is not one of a vault's own: the e-mail address, the secret key and the master password.
    fn show_sign_in(
        &mut self,
        email: String,
        notice: Option<SharedString>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // A secret key this device made and the app never got to link: offered again, never lost.
        let pending = link::pending().filter(|pending| email.is_empty() || pending.email.eq_ignore_ascii_case(&email));
        let start = Start::SignIn {
            email: pending.as_ref().map(|pending| pending.email.clone()).unwrap_or(email),
            secret_key: pending.map(|pending| zeroize::Zeroizing::new(pending.secret_key.clone())),
            notice,
        };
        self.show_gate(start, window, cx);
    }

    /// The vault closed: back to the master password, or to signing in when this device has no link.
    fn closed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        toast::clear(cx);
        match link::stored() {
            Some(link) => self.show_gate(Start::Linked(link), window, cx),
            None => self.show_sign_in(String::new(), None, window, cx),
        }
    }

    fn show_vault(&mut self, session: Session, vault: Vault, window: &mut Window, cx: &mut Context<Self>) {
        let view = cx.new(|cx| VaultView::new(session, vault, window, cx));
        self._screen = vec![
            cx.subscribe_in(&view, window, |this, _, event: &VaultEvent, window, cx| match event {
                // Dropping the view drops the vault, and wipes its keys and items. A device the
                // API forgot signs in again with the master password, like any lock.
                VaultEvent::Locked | VaultEvent::SignedOut => this.closed(window, cx),
                VaultEvent::SignOut => {
                    this.forgetting = true;
                    cx.notify();
                }
            }),
        ];
        self.screen = Screen::Open(view);
        cx.notify();
    }

    /// Signs out on this device: the API forgets its vault session, and this
    /// computer forgets whose vault it was and the secret key. The vault locks with it.
    fn forget_device(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.forgetting = false;
        let remote = self
            .session
            .take()
            .map(|session| session.remote)
            .or_else(|| link::stored().map(|link| Remote::new(self.door.with_token(&link.token))));
        // This computer forgets at once, offline or not.
        link::forget();
        clipboard::clear(cx);
        toast::clear(cx);
        if let Some(remote) = remote {
            cx.background_executor()
                .spawn(async move { vault::sign_out(&remote) })
                .detach();
        }
        self.show_sign_in(String::new(), None, window, cx);
    }

    /// Asks first: signing out takes the secret key off this device.
    fn ask_forget(&mut self, cx: &mut Context<Self>) {
        if self.session.is_some() || link::stored().is_some() {
            self.forgetting = true;
            cx.notify();
        }
    }

    // With the Even account: a new vault, or one from before the lock of its own.

    /// With an Even session: who is this, and do they have a vault yet?
    fn load(&mut self, token: String, window: &mut Window, cx: &mut Context<Self>) {
        let client = self.door.with_token(&token);
        let remote = Remote::new(client.clone());
        self.even = Some(token);
        self.session = None;
        self._screen.clear();
        self.screen = Screen::Loading;
        self.turn += 1;
        let turn = self.turn;
        cx.notify();
        let asked = remote.clone();
        let task = cx.background_executor().spawn(async move {
            let user = client.session()?;
            let account = vault::account(&asked)?;
            Ok::<_, vault::Error>((user, account))
        });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                if this.turn != turn {
                    return;
                }
                match result {
                    Ok((user, account)) => {
                        let session = Session { remote, user };
                        match (account.exists, account.kdf) {
                            (false, _) => this.show_gate(Start::Setup(session), window, cx),
                            // It has its own lock already: Even has nothing to add.
                            (true, Some(kdf)) if kdf.own_lock() => {
                                let email = session.user.email.clone();
                                this.end_even(cx);
                                this.show_sign_in(email, Some(vault::Error::Moved.to_string().into()), window, cx);
                            }
                            (true, Some(kdf)) => this.show_gate(Start::Move(session, kdf), window, cx),
                            (true, None) => this.fail(api::Error::Unexpected.to_string(), true, cx),
                        }
                    }
                    Err(vault::Error::Api(api::Error::SignedOut)) => {
                        this.even = None;
                        this.screen = Screen::Browser {
                            waiting: None,
                            error: true,
                        };
                        cx.notify();
                    }
                    Err(vault::Error::Api(api::Error::UpdateRequired)) => {
                        this.fail(api::Error::UpdateRequired.to_string(), false, cx)
                    }
                    Err(error) => this.fail(error.to_string(), true, cx),
                }
            });
        })
        .detach();
    }

    fn fail(&mut self, message: String, retry: bool, cx: &mut Context<Self>) {
        self.screen = Screen::Failed {
            message: message.into(),
            retry,
        };
        cx.notify();
    }

    /// Ends the Even session at the API; this app forgets its token either way.
    fn end_even(&mut self, cx: &mut Context<Self>) {
        if let Some(token) = self.even.take() {
            let client = self.door.with_token(&token);
            cx.background_executor()
                .spawn(async move { drop(client.sign_out()) })
                .detach();
        }
    }

    /// Back from the Even account to signing in.
    fn leave_even(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.cancel.store(true, Ordering::SeqCst);
        self.end_even(cx);
        self.show_sign_in(String::new(), None, window, cx);
    }

    fn start_sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self._screen.clear();
        let Ok(attempt) = auth::Attempt::start() else {
            self.screen = Screen::Browser {
                waiting: None,
                error: true,
            };
            cx.notify();
            return;
        };
        self.cancel.store(true, Ordering::SeqCst);
        let cancel = Arc::new(AtomicBool::new(false));
        self.cancel = cancel.clone();
        cx.open_url(&attempt.url);
        self.screen = Screen::Browser {
            waiting: Some(attempt.url.clone()),
            error: false,
        };
        cx.notify();
        let task = cx.background_executor().spawn(async move { attempt.finish(cancel) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                if !matches!(this.screen, Screen::Browser { waiting: Some(_), .. }) {
                    return;
                }
                match result {
                    Ok(token) => {
                        this.load(token, window, cx);
                        menu_bar::come_forward(cx);
                    }
                    Err(error) if error.to_string() == "cancelled" => {}
                    Err(_) => {
                        this.screen = Screen::Browser {
                            waiting: None,
                            error: true,
                        };
                        cx.notify();
                    }
                }
            });
        })
        .detach();
    }

    fn retry(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.even.clone() {
            Some(token) => self.load(token, window, cx),
            None => self.closed(window, cx),
        }
    }

    // What the menu bar and the keys ask for.

    // The browser extension (src/browser.rs).

    /// Starts hearing the browser extension's questions; each is answered here, in the window.
    fn hear_browsers(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut questions) = browser::start() else { return };
        cx.spawn_in(window, async move |this, cx| {
            while let Some(question) = questions.next().await {
                // A question the window can't take is dropped: the helper then says the app isn't there.
                if this
                    .update_in(cx, |this, window, cx| this.asked(question, window, cx))
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
    }

    /// How the vault is, as every answer to the extension says it.
    fn browser_about(&self, cx: &App) -> Value {
        if !browser::enabled() {
            return browser::about("off");
        }
        if let Screen::Open(view) = &self.screen {
            return view.read(cx).browser_about();
        }
        // A vault of this device's own that is closed: locked. No vault here yet: none.
        match link::stored() {
            Some(link) => {
                let mut about = browser::about("locked");
                about["user"] = json!({ "id": link.user_id, "email": link.email });
                about
            }
            None => browser::about("none"),
        }
    }

    fn asked(&mut self, question: browser::Question, window: &mut Window, cx: &mut Context<Self>) {
        let request = question.request().clone();
        let about = self.browser_about(cx);
        if request["v"].as_u64() != Some(VERSION) {
            return question.answer(browser::about("unreachable"));
        }
        if about["state"] == "off" {
            return question.answer(about);
        }
        match request["type"].as_str() {
            // A conversation starts, whatever the vault's state: the key agreed on opens nothing by itself.
            Some("hello") => {
                let Some(exchange) = request["publicKey"].as_str().and_then(answer_exchange) else {
                    return question.answer(browser::about("unreachable"));
                };
                self.talks.push((exchange.public_key.clone(), exchange.key));
                // A browser that was closed never says so: the oldest make room.
                if self.talks.len() > MOST_TALKS {
                    self.talks.remove(0);
                }
                let mut about = about;
                about["publicKey"] = Value::String(exchange.public_key);
                question.answer(about)
            }
            Some("status") => {
                if request["used"] == true {
                    self.with_vault(cx, |view, _| view.used_in_browser());
                }
                question.answer(about)
            }
            // To unlock, or to look something up: the window comes to the front.
            Some("show") => {
                menu_bar::come_forward(cx);
                window.activate_window();
                question.answer(about)
            }
            Some("lock") => {
                let open = matches!(self.screen, Screen::Open(_));
                self.with_vault(cx, |view, cx| view.lock(cx));
                // The view goes a moment later; for the extension it is locked now.
                let mut about = about;
                if open {
                    about["state"] = Value::String("locked".into());
                    about.as_object_mut().map(|about| about.remove("stamp"));
                }
                question.answer(about)
            }
            Some("ask") => {
                let Screen::Open(view) = &self.screen else {
                    return question.answer(about);
                };
                let key = request["talk"]
                    .as_str()
                    .and_then(|talk| self.talks.iter().find(|(public_key, _)| public_key == talk))
                    .map(|(_, key)| key.clone());
                let opened = key.as_ref().and_then(|key| {
                    let plain = open_ask(key, request["box"].as_str()?).ok()?;
                    serde_json::from_slice::<Ask>(&plain).ok()
                });
                let (Some(key), Some(ask)) = (key, opened) else {
                    // A conversation from before this app was started, or not one at all: begin again.
                    let mut about = about;
                    about["again"] = Value::Bool(true);
                    return question.answer(about);
                };
                let view = view.clone();
                view.update(cx, |view, cx| {
                    view.answer_browser(ask, question.sealed(key), window, cx)
                });
            }
            _ => question.answer(browser::about("unreachable")),
        }
    }

    fn with_vault(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut VaultView, &mut Context<VaultView>)) {
        if let Screen::Open(view) = &self.screen {
            view.update(cx, f);
        }
    }

    // The screens before the vault.

    fn render_browser(&self, waiting: Option<String>, error: bool, cx: &mut Context<Self>) -> Div {
        let tall = |button: Stateful<Div>| button.h(px(42.));
        let back = |cx: &mut Context<Self>| {
            tall(ui::button("back", t("Back", "Terug"), Variant::Ghost))
                .on_click(cx.listener(|this, _, window, cx| this.leave_even(window, cx)))
        };
        div()
            .flex()
            .flex_col()
            .gap(px(28.))
            .w(px(380.))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .child(
                        div()
                            .text_size(px(28.))
                            .line_height(px(35.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(t("Go on with your Even account", "Ga verder met je Even-account")),
                    )
                    .child(div().text_size(px(14.)).line_height(px(24.)).text_color(theme::muted()).child(
                        if waiting.is_some() {
                            t("Finish signing in in your browser.", "Rond het inloggen af in je browser.")
                        } else {
                            t(
                                "Sign in to Even in your browser. That says whose vault this is, and it is asked this once: afterwards your vault opens with its own lock, without your Even account.",
                                "Log in bij Even via je browser. Dat zegt van wie deze kluis is, en het wordt deze ene keer gevraagd: daarna gaat je kluis open met zijn eigen slot, zonder je Even-account.",
                            )
                        },
                    )),
            )
            .when(error, |el| {
                el.child(
                    div()
                        .px(px(12.))
                        .py(px(10.))
                        .rounded(theme::RADIUS)
                        .border_1()
                        .border_color(theme::mix(theme::danger(), 40.))
                        .bg(theme::mix(theme::danger(), 8.))
                        .text_size(px(14.))
                        .text_color(theme::danger())
                        .child(t("Signing in didn't work. Try again.", "Inloggen is niet gelukt. Probeer het opnieuw.")),
                )
            })
            .map(|el| match waiting {
                Some(url) => el.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(12.))
                        .child(ui::disabled(tall(
                            ui::button("signing-in", t("Sign in with your browser", "Inloggen via je browser"), Variant::Primary)
                                .child(ui::spinner()),
                        )))
                        .child(
                            div()
                                .flex()
                                .gap(px(12.))
                                .child(
                                    tall(ui::button("again", t("Open the browser again", "Browser opnieuw openen"), Variant::Outline))
                                        .flex_1()
                                        .on_click(move |_, _, cx| cx.open_url(&url)),
                                )
                                .child(back(cx)),
                        ),
                ),
                None => el.child(
                    div()
                        .flex()
                        .gap(px(12.))
                        .child(
                            tall(ui::button("sign-in", t("Sign in with your browser", "Inloggen via je browser"), Variant::Primary))
                                .flex_1()
                                .child(theme::hi("arrow-up-right-01").text_color(theme::primary_foreground()))
                                .on_click(cx.listener(|this, _, window, cx| this.start_sign_in(window, cx))),
                        )
                        .child(back(cx)),
                ),
            })
            .child(
                div()
                    .flex()
                    .justify_center()
                    .gap(px(5.))
                    .text_size(px(14.))
                    .text_color(theme::muted())
                    .child(t("No account yet?", "Nog geen account?"))
                    .child(
                        div()
                            .id("create-account")
                            .text_color(theme::foreground())
                            .underline()
                            .cursor_pointer()
                            .hover(|el| el.text_color(theme::primary_mark()))
                            .child(t("Create one", "Maak er een"))
                            .on_click(|_, _, cx| cx.open_url(&format!("{}/signup", api::auth_url()))),
                    ),
            )
    }

    fn render_failed(&self, message: SharedString, retry: bool, cx: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .items_center()
            .gap(px(16.))
            .w(px(380.))
            .child(theme::hi("alert-02").size(px(24.)).text_color(theme::muted()))
            .child(
                div()
                    .text_size(px(16.))
                    .font_weight(FontWeight::MEDIUM)
                    .child(t("Your vault couldn't be reached.", "Je kluis is niet bereikbaar.")),
            )
            .child(
                div()
                    .text_center()
                    .line_height(px(22.))
                    .text_color(theme::muted())
                    .child(message),
            )
            .child(
                div()
                    .flex()
                    .gap(px(8.))
                    .when(retry, |el| {
                        el.child(
                            ui::button("retry", t("Try again", "Opnieuw proberen"), Variant::Primary)
                                .on_click(cx.listener(|this, _, window, cx| this.retry(window, cx))),
                        )
                    })
                    .child(
                        ui::button("back", t("Back", "Terug"), Variant::Ghost)
                            .on_click(cx.listener(|this, _, window, cx| this.leave_even(window, cx))),
                    ),
            )
    }

    /// The question before this device forgets its secret key.
    fn render_forget(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        ui::modal(
            "forget",
            ui::dialog_panel("forget-panel", window)
                .child(ui::dialog_header(
                    t("Sign out on this device?", "Uitloggen op dit apparaat?"),
                    Some(
                        t(
                            "This device forgets your secret key. To sign in again you need your e-mail address, your secret key and your master password. Check first that you have your emergency sheet.",
                            "Dit apparaat vergeet je geheime sleutel. Om opnieuw in te loggen heb je je e-mailadres, je geheime sleutel en je hoofdwachtwoord nodig. Controleer eerst of je je noodblad hebt.",
                        )
                        .into(),
                    ),
                    true,
                ))
                .child(
                    ui::dialog_footer()
                        .child(
                            ui::button("forget-cancel", t("Cancel", "Annuleren"), Variant::Outline).on_click(
                                cx.listener(|this, _, _, cx| {
                                    this.forgetting = false;
                                    cx.notify();
                                }),
                            ),
                        )
                        .child(
                            ui::button("forget-confirm", t("Sign out", "Uitloggen"), Variant::Destructive)
                                .on_click(cx.listener(|this, _, window, cx| this.forget_device(window, cx))),
                        ),
                ),
        )
    }
}

/// The brand at the top, over the strip that drags the window; `content` in the middle.
fn page(content: impl IntoElement) -> Div {
    div()
        .size_full()
        .flex()
        .flex_col()
        .bg(theme::sidebar())
        .child(
            div()
                .window_control_area(WindowControlArea::Drag)
                .pt(px(44.))
                .pb(px(28.))
                .px(px(36.))
                .child(ui::brand("Even inloggen")),
        )
        .child(
            div()
                .flex()
                .flex_1()
                .items_center()
                .justify_center()
                .pt(px(32.))
                .px(px(24.))
                .pb(px(72.))
                .child(content),
        )
}

impl Render for Shell {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let root = app_window::title_bar(div())
            .size_full()
            .relative()
            .font_family(theme::FONT)
            .text_size(px(14.))
            .bg(theme::background())
            .text_color(theme::foreground());
        let root = match &self.screen {
            Screen::Browser { waiting, error } => root.child(page(self.render_browser(waiting.clone(), *error, cx))),
            Screen::Loading => root.child(page(
                div()
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .text_color(theme::muted())
                    .child(ui::spinner())
                    .child(t("Loading…", "Laden…")),
            )),
            Screen::Failed { message, retry } => root.child(page(self.render_failed(message.clone(), *retry, cx))),
            Screen::Gate(gate) => root.child(gate.clone()),
            Screen::Open(view) => root.child(view.clone()),
        };
        // With the vault open the sidebar has it; a closed one must be able to update too,
        // above all when the API no longer answers this version.
        let update = match &self.screen {
            Screen::Open(_) => None,
            _ => updates::ready(cx),
        };
        let root = root.when_some(update, |el, version| {
            let installing = updates::status(cx) == updates::Status::Installing;
            el.child(
                div()
                    .absolute()
                    .bottom(px(24.))
                    .left_0()
                    .w_full()
                    .flex()
                    .justify_center()
                    .child(
                        ui::update_row(version, installing)
                            .w(px(280.))
                            .on_click(|_, _, cx| updates::install(cx, update_failed)),
                    ),
            )
        });
        root.when(self.forgetting, |el| el.child(self.render_forget(window, cx)))
            .child(toast::layer(cx))
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, _, cx| {
                if this.forgetting && event.keystroke.key == "escape" {
                    this.forgetting = false;
                    cx.notify();
                }
            }))
    }
}
