//! The window: signing in to Even until there is a session, then the closed
//! vault (src/gate.rs) until the master password opens it (src/vault_view).
//!
//! The Even session only says whose vault this is. The keys that open it are
//! made from the master password and live in the open vault alone: this file
//! never sees them.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use even_vault_core::items::Kind;
use even_vault_core::wire::KdfParams;
use gpui_kit::component::WindowExt as _;
use gpui_kit::prelude::*;
use gpui_kit::*;

use crate::api::{self, Client, User};
use crate::gate::{Gate, GateEvent};
use crate::i18n::t;
use crate::ui::{self, Variant};
use crate::vault::{self, Remote, Vault};
use crate::vault_view::{VaultEvent, VaultView};
use crate::{auth, clipboard, theme, window as app_window};

actions!(inloggen, [OpenSettings, LockVault, NewLogin, SignOut]);

pub fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("cmd-,", OpenSettings, None),
        KeyBinding::new("cmd-l", LockVault, None),
        KeyBinding::new("cmd-n", NewLogin, None),
    ]);
}

/// Who is signed in, and the way to their vault at the API.
#[derive(Clone)]
pub struct Session {
    pub remote: Remote,
    pub user: User,
}

enum Screen {
    SignIn { waiting: Option<String>, error: bool },
    Loading,
    Failed { message: SharedString, retry: bool },
    Gate(Entity<Gate>),
    Open(Entity<VaultView>),
}

pub struct Shell {
    screen: Screen,
    /// Stops a sign-in that waits for the browser.
    cancel: Arc<AtomicBool>,
    client: Option<Client>,
    session: Option<Session>,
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
        let mut shell = Self {
            screen: Screen::SignIn {
                waiting: None,
                error: false,
            },
            cancel: Arc::new(AtomicBool::new(false)),
            client: None,
            session: None,
            turn: 0,
            _subscriptions: vec![appearance, bounds],
            _screen: Vec::new(),
        };
        // `EVEN_DEMO=…` shows a screen with made-up content and no API, to look at (scripts/shot.sh).
        #[cfg(debug_assertions)]
        if let Ok(demo) = std::env::var("EVEN_DEMO") {
            shell.demo(&demo, window, cx);
            return shell;
        }
        if let Some(token) = auth::stored_token() {
            shell.load(token, window, cx);
        }
        shell
    }

    #[cfg(debug_assertions)]
    fn demo(&mut self, demo: &str, window: &mut Window, cx: &mut Context<Self>) {
        let client = Client::offline();
        self.client = Some(client.clone());
        self.session = Some(Session {
            remote: Remote::new(client),
            user: User {
                id: "demo".into(),
                email: "demo@example.com".into(),
            },
        });
        match demo {
            "signin" => {}
            "waiting" => {
                self.screen = Screen::SignIn {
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
            "setup" => self.show_gate(None, window, cx),
            "unlock" | "recover" => self.show_gate(Some(Vault::demo().kdf().clone()), window, cx),
            _ => self.show_vault(Vault::demo(), window, cx),
        }
    }

    /// With a session token: who is this, and do they have a vault yet?
    fn load(&mut self, token: String, window: &mut Window, cx: &mut Context<Self>) {
        let client = Client::new(token);
        let remote = Remote::new(client.clone());
        self.client = Some(client.clone());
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
                        this.session = Some(Session { remote, user });
                        match (account.exists, account.kdf) {
                            (false, _) => this.show_gate(None, window, cx),
                            (true, Some(kdf)) => this.show_gate(Some(kdf), window, cx),
                            (true, None) => this.fail(api::Error::Unexpected.to_string(), true, cx),
                        }
                    }
                    Err(vault::Error::Api(api::Error::SignedOut)) => this.signed_out(window, cx),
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

    /// The closed vault: setting one up (no `kdf` yet), or the master password.
    fn show_gate(&mut self, kdf: Option<KdfParams>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(session) = self.session.clone() else { return };
        let gate = cx.new(|cx| Gate::new(session, kdf, window, cx));
        self._screen = vec![
            cx.subscribe_in(&gate, window, |this, gate, event: &GateEvent, window, cx| match event {
                GateEvent::Opened => {
                    if let Some(vault) = gate.update(cx, |gate, _| gate.take_vault()) {
                        this.show_vault(vault, window, cx);
                    }
                }
                GateEvent::SignedOut => this.signed_out(window, cx),
                GateEvent::SignOut => this.sign_out(window, cx),
            }),
        ];
        self.screen = Screen::Gate(gate);
        cx.notify();
    }

    fn show_vault(&mut self, vault: Vault, window: &mut Window, cx: &mut Context<Self>) {
        let Some(session) = self.session.clone() else { return };
        let view = cx.new(|cx| VaultView::new(session, vault, window, cx));
        self._screen = vec![cx.subscribe_in(
            &view,
            window,
            |this, view, event: &VaultEvent, window, cx| match event {
                VaultEvent::Locked => {
                    // Dropping the view drops the vault, and wipes its keys and items.
                    let kdf = view.read(cx).kdf();
                    window.clear_notifications(cx);
                    this.show_gate(Some(kdf), window, cx);
                }
                VaultEvent::SignedOut => this.signed_out(window, cx),
                VaultEvent::SignOut => this.sign_out(window, cx),
            },
        )];
        self.screen = Screen::Open(view);
        cx.notify();
    }

    // Signing in and out.

    /// The session is gone (signed out here, or the API said so): forget it,
    /// drop the vault with its keys, and show the sign-in screen.
    fn signed_out(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        auth::forget_token();
        clipboard::clear(cx);
        window.clear_notifications(cx);
        self.turn += 1;
        self.client = None;
        self.session = None;
        self._screen.clear();
        self.screen = Screen::SignIn {
            waiting: None,
            error: false,
        };
        cx.notify();
    }

    /// Signs out on the server too, then here. The vault locks with it.
    fn sign_out(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else { return };
        let remote = self.session.as_ref().map(|session| session.remote.clone());
        let task = cx.background_executor().spawn(async move {
            if let Some(remote) = remote {
                vault::lock(&remote);
            }
            client.sign_out()
        });
        // This computer forgets the session at once, offline or not.
        self.signed_out(window, cx);
        cx.background_executor().spawn(async move { drop(task.await) }).detach();
    }

    fn start_sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Ok(attempt) = auth::Attempt::start() else {
            self.screen = Screen::SignIn {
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
        self.screen = Screen::SignIn {
            waiting: Some(attempt.url.clone()),
            error: false,
        };
        cx.notify();
        let task = cx.background_executor().spawn(async move { attempt.finish(cancel) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                if !matches!(this.screen, Screen::SignIn { waiting: Some(_), .. }) {
                    return;
                }
                match result {
                    Ok(token) => {
                        auth::store_token(&token);
                        this.load(token, window, cx);
                        cx.activate(true);
                    }
                    Err(error) if error.to_string() == "cancelled" => {}
                    Err(_) => {
                        this.screen = Screen::SignIn {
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

    fn cancel_sign_in(&mut self, cx: &mut Context<Self>) {
        self.cancel.store(true, Ordering::SeqCst);
        self.screen = Screen::SignIn {
            waiting: None,
            error: false,
        };
        cx.notify();
    }

    fn retry(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match auth::stored_token() {
            Some(token) => self.load(token, window, cx),
            None => self.signed_out(window, cx),
        }
    }

    // What the menu bar and the keys ask for.

    fn with_vault(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut VaultView, &mut Context<VaultView>)) {
        if let Screen::Open(view) = &self.screen {
            view.update(cx, f);
        }
    }

    // The screens before the vault.

    fn render_sign_in(&self, waiting: Option<String>, error: bool, cx: &mut Context<Self>) -> Div {
        let tall = |button: Stateful<Div>| button.h(px(42.));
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
                            .child(t("Sign in to Even", "Log in bij Even")),
                    )
                    .child(div().text_size(px(14.)).line_height(px(24.)).text_color(theme::muted()).child(
                        if waiting.is_some() {
                            t("Finish signing in in your browser.", "Rond het inloggen af in je browser.")
                        } else {
                            t(
                                "Sign in with your Even account, in your browser. That only says whose vault this is: it opens with your master password, which only you know.",
                                "Log in met je Even-account, via je browser. Dat zegt alleen van wie deze kluis is: hij gaat open met je hoofdwachtwoord, dat alleen jij kent.",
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
                                .child(
                                    tall(ui::button("cancel", t("Cancel", "Annuleren"), Variant::Ghost))
                                        .on_click(cx.listener(|this, _, _, cx| this.cancel_sign_in(cx))),
                                ),
                        ),
                ),
                None => el.child(
                    tall(ui::button("sign-in", t("Sign in with your browser", "Inloggen via je browser"), Variant::Primary))
                        .child(theme::hi("arrow-up-right-01").text_color(theme::primary_foreground()))
                        .on_click(cx.listener(|this, _, window, cx| this.start_sign_in(window, cx))),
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
                        ui::button("sign-out", t("Sign out", "Uitloggen"), Variant::Ghost)
                            .on_click(cx.listener(|this, _, window, cx| this.sign_out(window, cx))),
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
                .child(ui::brand("square-lock-02", "Even inloggen")),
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
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let root = app_window::title_bar(div())
            .size_full()
            .relative()
            .font_family(theme::FONT)
            .text_size(px(14.))
            .bg(theme::background())
            .text_color(theme::foreground())
            .on_action(cx.listener(|this, _: &SignOut, window, cx| this.sign_out(window, cx)))
            .on_action(cx.listener(|this, _: &LockVault, _, cx| this.with_vault(cx, |view, cx| view.lock(cx))))
            .on_action(
                cx.listener(|this, _: &OpenSettings, _, cx| this.with_vault(cx, |view, cx| view.show_security(cx))),
            )
            .on_action(cx.listener(|this, _: &NewLogin, window, cx| {
                if let Screen::Open(view) = &this.screen {
                    view.update(cx, |view, cx| view.new_item(Kind::Login, window, cx));
                }
            }));
        match &self.screen {
            Screen::SignIn { waiting, error } => root.child(page(self.render_sign_in(waiting.clone(), *error, cx))),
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
        }
    }
}
