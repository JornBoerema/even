//! The settings: a large dialog over the vault, the port of the web's
//! SettingsDialog (packages/ui/src/components/settings-dialog.tsx) as Even's
//! desktop app shows it. Pages to search and choose at the left, the chosen one
//! at the right. The pages are this app's own: the account, how it looks, how
//! the vault locks, the emergency sheet, the browser extension and the version.

use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::switch::Switch;
use gpui_kit::prelude::*;
use gpui_kit::*;

use super::VaultView;
use crate::gate::{self, NewPassword, Sheet, SheetDone, SubmitNewPassword};
use crate::i18n::{self, t, Lang};
use crate::ui::{self, Variant};
use crate::vault;
use crate::{browser, login_item, menu_bar, theme, updates, window as app_window};

/// The pages, in the order the dialog lists them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Page {
    Account,
    Appearance,
    Security,
    Keys,
    Browser,
    About,
}

/// Where a page is listed: on top, under the vault's heading, or last of all.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Place {
    Top,
    Vault,
    End,
}

impl Page {
    const ALL: [Page; 6] = [
        Page::Account,
        Page::Appearance,
        Page::Security,
        Page::Keys,
        Page::Browser,
        Page::About,
    ];

    fn label(self) -> &'static str {
        match self {
            Page::Account => t("Account", "Account"),
            Page::Appearance => t("Appearance", "Weergave"),
            Page::Security => t("Security", "Beveiliging"),
            Page::Keys => t("Emergency sheet", "Noodblad"),
            Page::Browser => t("Browser extension", "Browserextensie"),
            Page::About => t("About", "Over"),
        }
    }

    fn icon(self) -> &'static str {
        match self {
            Page::Account => "user-circle",
            Page::Appearance => "paint-board",
            Page::Security => "security-check",
            Page::Keys => "key-01",
            Page::Browser => "puzzle",
            Page::About => "information-circle",
        }
    }

    fn place(self) -> Place {
        match self {
            Page::Account | Page::Appearance => Place::Top,
            Page::Security | Page::Keys | Page::Browser => Place::Vault,
            Page::About => Place::End,
        }
    }

    /// What the search finds a page by, beside its name: in both languages.
    fn keywords(self) -> &'static str {
        match self {
            Page::Account => "email e-mail sign out uitloggen",
            Page::Appearance => {
                "theme thema dark donker light licht colour color kleur language taal menu bar menubalk dock start login opstarten"
            }
            Page::Security => "lock vergrendelen slot password hoofdwachtwoord master wachtwoord",
            Page::Keys => "secret key geheime sleutel recovery herstelsleutel emergency",
            Page::Browser => "chrome arc brave edge dia extensie koppeling",
            Page::About => "version versie update updates bijwerken",
        }
    }

    fn matches(self, query: &str) -> bool {
        let query = query.trim().to_lowercase();
        let group = if self.place() == Place::Vault {
            vault_group()
        } else {
            ""
        };
        [self.label(), group, self.keywords()]
            .iter()
            .any(|words| words.to_lowercase().contains(&query))
    }
}

fn vault_group() -> &'static str {
    t("Vault", "Kluis")
}

/// What the dialog keeps while it is used.
pub(super) struct Settings {
    /// The page that is open; none: the dialog is closed.
    page: Option<Page>,
    /// The dialog was closed: it is drawn a moment longer while it leaves.
    going: bool,
    /// Holds the keys while the dialog is open, so Escape closes it.
    focus: FocusHandle,
    search: Entity<InputState>,
    /// The vault's pages are folded away under their heading.
    folded: bool,
    current: Entity<InputState>,
    new_password: Entity<NewPassword>,
    changing: bool,
    change_error: Option<SharedString>,
    /// The dialog that asks for the master password before a new recovery key is made.
    renewing: Option<Entity<InputState>>,
    renew_busy: bool,
    renew_error: Option<SharedString>,
    _subscriptions: Vec<Subscription>,
}

impl Settings {
    pub(super) fn new(window: &mut Window, cx: &mut Context<VaultView>) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("Search", "Zoeken")));
        let current = cx.new(|cx| InputState::new(window, cx).masked(true));
        let new_password = cx.new(|cx| {
            NewPassword::new(
                t("New master password", "Nieuw hoofdwachtwoord"),
                t("Repeat new master password", "Herhaal nieuw hoofdwachtwoord"),
                window,
                cx,
            )
        });
        let subscriptions = vec![
            cx.subscribe(&search, |_, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify()
                }
            }),
            cx.subscribe_in(
                &current,
                window,
                |this, _, event: &InputEvent, window, cx| match event {
                    InputEvent::Change => cx.notify(),
                    InputEvent::PressEnter { .. } => this.change_password(window, cx),
                    _ => {}
                },
            ),
            cx.observe(&new_password, |_, _, cx| cx.notify()),
            cx.subscribe_in(&new_password, window, |this, _, _: &SubmitNewPassword, window, cx| {
                this.change_password(window, cx)
            }),
        ];
        Self {
            page: None,
            going: false,
            focus: cx.focus_handle(),
            search,
            folded: false,
            current,
            new_password,
            changing: false,
            change_error: None,
            renewing: None,
            renew_busy: false,
            renew_error: None,
            _subscriptions: subscriptions,
        }
    }

    /// Whether the question before a new recovery key is open.
    pub(super) fn is_renewing(&self) -> bool {
        self.renewing.is_some()
    }

    pub(super) fn is_open(&self) -> bool {
        self.page.is_some() && !self.going
    }
}

impl VaultView {
    /// Opens the settings at their first page; open already, they stay where they are.
    pub fn open_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.close_adding(cx);
        if !self.settings.is_open() {
            self.open_settings_at(Page::Account, window, cx);
        }
    }

    pub(super) fn open_settings_at(&mut self, page: Page, window: &mut Window, cx: &mut Context<Self>) {
        self.settings.page = Some(page);
        self.settings.going = false;
        self.settings
            .search
            .update(cx, |search, cx| search.set_value("", window, cx));
        // The dialog itself, not its search field: as on the web.
        self.settings.focus.focus(window, cx);
        cx.notify();
    }

    /// Lets the settings go: they fade, then they are gone.
    pub(super) fn close_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.settings.is_open() {
            return;
        }
        self.settings.going = true;
        // A password half typed does not wait here for the next time.
        self.clear_change(window, cx);
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(ui::DIALOG_OUT).await;
            let _ = this.update(cx, |this, cx| {
                // Asked for again meanwhile: they stay.
                if this.settings.going {
                    this.settings.page = None;
                    this.settings.going = false;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    /// Empties the form that changes the master password.
    fn clear_change(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.settings.change_error = None;
        self.settings.current.update(cx, |input, cx| {
            input.set_value("", window, cx);
            input.set_masked(true, window, cx);
        });
        self.settings
            .new_password
            .update(cx, |fields, cx| fields.clear(window, cx));
    }

    /// Gives the keys back to the settings when what was over them is gone.
    fn back_to_settings(&self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.is_open() {
            self.settings.focus.focus(window, cx);
        }
    }

    fn can_change(&self, cx: &App) -> bool {
        !self.settings.current.read(cx).value().is_empty() && self.settings.new_password.read(cx).ready(cx)
    }

    fn change_password(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.changing || !self.can_change(cx) {
            return;
        }
        self.settings.changing = true;
        self.settings.change_error = None;
        cx.notify();
        let current = gate::secret_of(&self.settings.current, cx);
        let next = self.settings.new_password.read(cx).value(cx);
        let keys = self.vault.lock_keys();
        let remote = self.session.remote.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::change_password(&remote, &keys, &current, &next, vault::keeps_proof()) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.settings.changing = false;
                match result {
                    Ok(kdf) => {
                        this.vault.password_changed(kdf);
                        this.clear_change(window, cx);
                        ui::toast(t("Master password changed", "Hoofdwachtwoord gewijzigd"), window, cx);
                    }
                    Err(vault::Error::WrongKey) => {
                        this.settings.change_error =
                            Some(t("That master password isn't right.", "Dat hoofdwachtwoord klopt niet.").into())
                    }
                    Err(error) => {
                        if let Some(message) = this.failed_quietly(error, cx) {
                            this.settings.change_error = Some(message);
                        }
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Shows the emergency sheet over the whole vault until it is read: the
    /// secret key, and this recovery key.
    pub(super) fn show_sheet(
        &mut self,
        recovery_key: zeroize::Zeroizing<String>,
        fresh: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let (email, secret_key) = (self.session.user.email.clone(), self.vault.secret_key());
        let sheet = cx.new(|_| Sheet::new(email, secret_key, recovery_key, fresh));
        self._sheet = Some(cx.subscribe_in(&sheet, window, |this, _, _: &SheetDone, window, cx| {
            this.sheet = None;
            this._sheet = None;
            this.back_to_settings(window, cx);
            cx.notify();
        }));
        self.sheet = Some(sheet);
        cx.notify();
    }

    fn show_recovery_key(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.vault.recovery_key() {
            Ok(key) => self.show_sheet(key, false, window, cx),
            Err(error) => ui::toast_error(error.to_string(), window, cx),
        }
    }

    pub(super) fn ask_renew(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let input = cx.new(|cx| InputState::new(window, cx).masked(true));
        self.settings._subscriptions.push(cx.subscribe_in(
            &input,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::Change => cx.notify(),
                InputEvent::PressEnter { .. } => this.renew(window, cx),
                _ => {}
            },
        ));
        input.update(cx, |input, cx| input.focus(window, cx));
        self.settings.renewing = Some(input);
        self.settings.renew_error = None;
        cx.notify();
    }

    pub(super) fn close_renew(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.settings.renew_busy {
            self.settings.renewing = None;
            self.settings.renew_error = None;
            self.back_to_settings(window, cx);
            cx.notify();
        }
    }

    fn renew(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.settings.renewing.clone() else {
            return;
        };
        let password = gate::secret_of(&input, cx);
        if self.settings.renew_busy || password.is_empty() {
            return;
        }
        self.settings.renew_busy = true;
        self.settings.renew_error = None;
        cx.notify();
        let keys = self.vault.lock_keys();
        let remote = self.session.remote.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::renew_recovery_key(&remote, &keys, &password) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.settings.renew_busy = false;
                match result {
                    Ok((key, wrapped)) => {
                        this.vault.recovery_renewed(wrapped);
                        this.settings.renewing = None;
                        this.show_sheet(key, true, window, cx);
                    }
                    Err(vault::Error::WrongKey) => {
                        this.settings.renew_error =
                            Some(t("That master password isn't right.", "Dat hoofdwachtwoord klopt niet.").into())
                    }
                    Err(error) => {
                        if let Some(message) = this.failed_quietly(error, cx) {
                            this.settings.renew_error = Some(message);
                        }
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// The dialog over the page, when one is open.
    pub(super) fn render_renew(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let input = self.settings.renewing.as_ref()?;
        let ready = !input.read(cx).value().is_empty() && !self.settings.renew_busy;
        let confirm = ui::button(
            "renew-confirm",
            t("Make new key", "Nieuwe sleutel maken"),
            Variant::Primary,
        );
        Some(ui::modal(
            "renew",
            ui::dialog_panel("renew-panel", window)
                .child(ui::dialog_header(
                    t("Make a new recovery key?", "Nieuwe herstelsleutel maken?"),
                    Some(
                        t(
                            "The key you kept before stops working. Enter your master password to go on.",
                            "De sleutel die je eerder bewaarde werkt dan niet meer. Vul je hoofdwachtwoord in om door te gaan.",
                        )
                        .into(),
                    ),
                    true,
                ))
                .child(
                    gate::form()
                        .child(ui::vault_field(
                            t("Current master password", "Huidig hoofdwachtwoord"),
                            ui::secret_field(input, window, cx),
                        ))
                        .children(self.settings.renew_error.clone().map(ui::error)),
                )
                .child(
                    ui::dialog_footer()
                        .child(
                            ui::button("renew-cancel", t("Cancel", "Annuleren"), Variant::Outline)
                                .on_click(cx.listener(|this, _, window, cx| this.close_renew(window, cx))),
                        )
                        .child(if ready {
                            confirm.on_click(cx.listener(|this, _, window, cx| this.renew(window, cx)))
                        } else if self.settings.renew_busy {
                            ui::disabled(confirm.child(ui::spinner()))
                        } else {
                            ui::disabled(confirm)
                        }),
                ),
        ))
    }

    /// The dialog, when it is open.
    pub(super) fn render_settings(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let page = self.settings.page?;
        let viewport = window.viewport_size();
        let header = div()
            .flex()
            .flex_none()
            .items_center()
            .justify_between()
            .gap(px(16.))
            .h(px(56.))
            .px(px(20.))
            .border_b_1()
            .border_color(theme::border())
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(div().text_color(theme::muted()).child(t("Settings", "Instellingen")))
                    .child(div().text_color(theme::muted()).child("/"))
                    .child(div().font_weight(FontWeight::MEDIUM).child(page.label())),
            )
            .child(
                ui::icon_button("settings-close", "cancel-01")
                    .tooltip(ui::tip(t("Close", "Sluiten")))
                    .on_click(cx.listener(|this, _, window, cx| this.close_settings(window, cx))),
            );
        let panel = ui::dialog_panel("settings-panel", window)
            .track_focus(&self.settings.focus)
            .flex_row()
            .gap(px(0.))
            .p(px(0.))
            .w((viewport.width - px(32.)).min(px(1024.)))
            // Clear of the window's own buttons, which lie over everything.
            .h((viewport.height - px(96.)).min(px(760.)))
            .overflow_hidden()
            .child(self.render_settings_pages(page, window, cx))
            .child(
                div().flex().flex_col().flex_1().min_w_0().h_full().child(header).child(
                    // An id per page: each starts at its top.
                    div()
                        .id(("settings-page", page as usize))
                        .flex_1()
                        .min_h_0()
                        .overflow_y_scroll()
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(32.))
                                .w_full()
                                .max_w(px(768.))
                                .mx_auto()
                                .p(px(32.))
                                .children(self.render_settings_page(page, window, cx)),
                        ),
                ),
            );
        // A click beside the settings closes them.
        Some(
            ui::modal_moving("settings", panel, self.settings.going)
                .on_click(cx.listener(|this, _, window, cx| this.close_settings(window, cx))),
        )
    }

    /// The left side: a field to search, and the pages.
    fn render_settings_pages(&self, open: Page, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let query = self.settings.search.read(cx).value();
        let searching = !query.trim().is_empty();
        let found = |place: Place| -> Vec<Page> {
            Page::ALL
                .into_iter()
                .filter(|page| page.place() == place && page.matches(&query))
                .collect()
        };
        let row = |page: Page, cx: &mut Context<Self>| {
            let chosen = page == open;
            let color = if chosen { theme::foreground() } else { theme::muted() };
            div()
                .id(("settings-nav", page as usize))
                .group("settings-nav")
                .flex()
                .flex_none()
                .items_center()
                .gap(px(12.))
                // With its border: 36 high and 12 from the side, as on the web.
                .px(px(11.))
                .h(px(36.))
                .rounded(theme::RADIUS_MD)
                .border_1()
                .text_color(color)
                .cursor_pointer()
                .map(|el| {
                    if chosen {
                        el.bg(theme::background())
                            .border_color(theme::border())
                            .font_weight(FontWeight::MEDIUM)
                            .shadow_xs()
                    } else {
                        el.border_color(theme::with_alpha(theme::border(), 0.))
                            .hover(|el| el.bg(theme::muted_bg()).text_color(theme::foreground()))
                    }
                })
                .child(
                    theme::hi(page.icon())
                        .text_color(color)
                        .group_hover("settings-nav", |el| el.text_color(theme::foreground())),
                )
                .child(page.label())
                .on_click(cx.listener(move |this, _, _, cx| {
                    if this.settings.is_open() {
                        this.settings.page = Some(page);
                        cx.notify();
                    }
                }))
        };
        let group = || div().flex().flex_col().flex_none().gap(px(4.));
        let (top, vault, end) = (found(Place::Top), found(Place::Vault), found(Place::End));
        let nothing = top.is_empty() && vault.is_empty() && end.is_empty();
        // A search shows every match, also in a folded group.
        let folded = self.settings.folded && !searching;
        let focused = self.settings.search.read(cx).focus_handle(cx).is_focused(window);
        let mut list = div()
            .id("settings-nav-list")
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .gap(px(16.))
            .overflow_y_scroll();
        if !top.is_empty() {
            list = list.child(group().children(top.into_iter().map(|page| row(page, cx))));
        }
        if !vault.is_empty() {
            let arrow = theme::hi("arrow-down-01")
                .size(px(14.))
                .text_color(theme::muted())
                .when(folded, |el| {
                    el.with_transformation(Transformation::rotate(percentage(0.75)))
                });
            let heading = div()
                .id("settings-group")
                .flex()
                .items_center()
                .justify_between()
                .px(px(12.))
                .pb(px(4.))
                .text_size(px(12.))
                .text_color(theme::muted())
                .cursor_pointer()
                .hover(|el| el.text_color(theme::foreground()))
                .child(vault_group())
                .child(arrow)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.settings.folded = !this.settings.folded;
                    cx.notify();
                }));
            let mut vault_list = group().child(heading);
            if !folded {
                vault_list = vault_list.children(vault.into_iter().map(|page| row(page, cx)));
            }
            list = list.child(vault_list);
        }
        if !end.is_empty() {
            list = list.child(group().children(end.into_iter().map(|page| row(page, cx))));
        }
        if nothing {
            list = list.child(
                div()
                    .px(px(12.))
                    .py(px(8.))
                    .text_color(theme::muted())
                    .child(t("No settings found.", "Geen instellingen gevonden.")),
            );
        }
        div()
            .flex()
            .flex_col()
            .flex_none()
            .gap(px(12.))
            .w(px(256.))
            .h_full()
            .p(px(12.))
            .border_r_1()
            .border_color(theme::border())
            .rounded_l(theme::RADIUS_XL)
            .bg(theme::with_alpha(theme::muted_bg(), 0.4))
            .child(
                ui::field_shell(focused)
                    .flex_none()
                    .h(px(36.))
                    .bg(theme::background())
                    .border_color(if focused { theme::ring() } else { theme::border() })
                    .child(
                        Input::new(&self.settings.search)
                            .appearance(false)
                            .prefix(theme::hi("search-01").text_color(theme::muted())),
                    ),
            )
            .child(list)
    }

    fn render_settings_page(&self, page: Page, window: &mut Window, cx: &mut Context<Self>) -> Vec<Div> {
        match page {
            Page::Account => vec![self.render_account(cx)],
            Page::Appearance => {
                let mut sections = vec![Self::render_appearance()];
                if cfg!(target_os = "macos") {
                    sections.push(self.render_menu_bar(cx));
                }
                sections
            }
            Page::Security => vec![
                self.render_locking(cx),
                self.render_change_password(window, cx),
                Self::render_protection(),
            ],
            Page::Keys => vec![self.render_keys(cx)],
            Page::Browser => vec![self.render_extension(cx)],
            Page::About => vec![self.render_about(cx)],
        }
    }

    /// The version, and the update: looked for by itself, and here when asked.
    fn render_about(&self, cx: &mut Context<Self>) -> Div {
        use updates::Status;
        let status = updates::status(cx);
        let ready = updates::ready(cx);
        let about = match (&ready, status) {
            (Some(version), _) => t(
                format!("Version {version} is downloaded and installs when Even inloggen restarts."),
                format!("Versie {version} is gedownload en wordt geïnstalleerd als Even inloggen herstart."),
            ),
            (None, Status::Failed) => t(
                "Couldn't check for updates. Try again in a moment.",
                "Zoeken naar updates lukte niet. Probeer het zo nog eens.",
            )
            .into(),
            // `pnpm bundle:inloggen` and the development build.
            _ if !updates::enabled() && !cfg!(debug_assertions) => t(
                "This build was made on this computer and doesn't update itself.",
                "Deze versie is op deze computer gemaakt en werkt zichzelf niet bij.",
            )
            .into(),
            _ => t(
                "Even inloggen looks for a new version by itself.",
                "Even inloggen zoekt zelf naar een nieuwe versie.",
            )
            .into(),
        };
        let control = if ready.is_some() {
            let installing = status == Status::Installing;
            let button = ui::button(
                "install-update",
                if installing {
                    t("Restarting…", "Herstarten…")
                } else {
                    t("Restart to update", "Herstart om bij te werken")
                },
                Variant::Primary,
            );
            if installing {
                ui::disabled(button)
            } else {
                button.on_click(cx.listener(|this, _, window, cx| this.restart_to_update(window, cx)))
            }
        } else {
            let button = ui::button(
                "check-update",
                match status {
                    Status::Checking => t("Checking…", "Zoeken…"),
                    Status::Current => t("Up to date", "Bijgewerkt"),
                    _ => t("Check for updates", "Zoek naar updates"),
                },
                Variant::Outline,
            );
            if status == Status::Checking {
                ui::disabled(button)
            } else {
                button.on_click(|_, _, cx| updates::check_now(cx))
            }
        };
        ui::settings_section(
            "Even inloggen",
            None,
            vec![ui::settings_row(
                t("Version", "Versie"),
                Some(about.into()),
                div()
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .child(div().text_color(theme::muted()).child(updates::VERSION))
                    .child(control),
            )
            .into_any_element()],
        )
    }

    fn render_account(&self, cx: &mut Context<Self>) -> Div {
        ui::settings_section(
                t("Account", "Account"),
                None,
                vec![
                    ui::settings_row(
                        self.session.user.email.clone(),
                        Some(
                            t(
                                "Signing out takes the vault off this computer. Signing in again takes your secret key and your master password.",
                                "Uitloggen haalt de kluis van deze computer. Opnieuw inloggen kan met je geheime sleutel en je hoofdwachtwoord.",
                            )
                            .into(),
                        ),
                        ui::button("sign-out", t("Sign out", "Uitloggen"), Variant::Outline)
                            .on_click(cx.listener(|this, _, _, cx| this.sign_out(cx))),
                    )
                    .into_any_element(),
                ],
            )
    }

    fn render_appearance() -> Div {
        let choice = theme::choice();
        let themes = [
            (theme::Choice::System, t("System", "Systeem")),
            (theme::Choice::Light, t("Light", "Licht")),
            (theme::Choice::Dark, t("Dark", "Donker")),
        ];
        let theme_select = ui::select(
            "theme",
            themes
                .iter()
                .map(|(value, label)| ui::SelectOption::new(*label).selected(*value == choice))
                .collect(),
            move |index, _, cx| theme::set_choice(themes[index].0, cx),
        );
        let preference = i18n::preference();
        let languages = [
            (None, t("Automatic", "Automatisch")),
            (Some(Lang::En), "English"),
            (Some(Lang::Nl), "Nederlands"),
        ];
        let language_select = ui::select(
            "language",
            languages
                .iter()
                .map(|(value, label)| ui::SelectOption::new(*label).selected(*value == preference))
                .collect(),
            move |index, _, cx| {
                i18n::set_preference(languages[index].0);
                app_window::set_menus(cx);
                cx.refresh_windows();
            },
        );

        ui::settings_section(
            t("Theme", "Thema"),
            Some(t("Saved on this computer only.", "Alleen op deze computer bewaard.").into()),
            vec![
                ui::settings_row(
                    t("Colour scheme", "Kleurenschema"),
                    Some(
                        t(
                            "System follows your computer's light or dark mode.",
                            "Systeem volgt de licht- of donkermodus van je computer.",
                        )
                        .into(),
                    ),
                    theme_select,
                )
                .into_any_element(),
                ui::settings_row(
                    t("Language", "Taal"),
                    Some(
                        t(
                            "Automatic follows your computer's language.",
                            "Automatisch volgt de taal van je computer.",
                        )
                        .into(),
                    ),
                    language_select,
                )
                .into_any_element(),
            ],
        )
    }

    fn render_menu_bar(&self, cx: &mut Context<Self>) -> Div {
        let mut rows = vec![ui::settings_row(
            t("Show in the menu bar", "Toon in de menubalk"),
            Some(
                t(
                    "Close the window and Even inloggen leaves the Dock, but keeps running behind its icon at the top of your screen. Off: it stays in the Dock.",
                    "Sluit je het venster, dan gaat Even inloggen uit het Dock en blijft het draaien achter het icoon boven in je scherm. Uit: het blijft in het Dock.",
                )
                .into(),
            ),
            Switch::new("menu-bar")
                .checked(menu_bar::enabled())
                .on_click(cx.listener(|_, on: &bool, _, cx| {
                    menu_bar::set_enabled(*on, cx);
                    cx.notify();
                })),
        )
        .into_any_element()];
        if login_item::available() {
            rows.push(
                ui::settings_row(
                    t("Start with your Mac", "Start samen met je Mac"),
                    Some(
                        t(
                            "Even inloggen is ready after you log in to your Mac, without opening a window. Your vault stays locked until you open it.",
                            "Even inloggen staat klaar zodra je inlogt op je Mac, zonder een venster te openen. Je kluis blijft op slot tot je hem opent.",
                        )
                        .into(),
                    ),
                    Switch::new("login-item")
                        .checked(login_item::enabled())
                        .on_click(cx.listener(|_, on: &bool, window, cx| {
                            if !login_item::set_enabled(*on) {
                                ui::toast_error(t("That didn't work.", "Dat is niet gelukt."), window, cx);
                            }
                            cx.notify();
                        })),
                )
                .into_any_element(),
            );
        }
        ui::settings_section(t("On your Mac", "Op je Mac"), None, rows)
    }

    fn render_locking(&self, cx: &mut Context<Self>) -> Div {
        let view = cx.entity().downgrade();
        let minutes = vault::auto_lock_minutes();
        let remote = self.session.remote.clone();
        let auto_lock = ui::select(
            "auto-lock",
            vault::AUTO_LOCK_CHOICES
                .iter()
                .map(|choice| ui::SelectOption::new(vault::auto_lock_label(*choice)).selected(*choice == minutes))
                .collect(),
            {
                let view = view.clone();
                move |index, _, cx| {
                    vault::set_auto_lock_minutes(&remote, vault::AUTO_LOCK_CHOICES[index]);
                    let _ = view.update(cx, |_, cx| cx.notify());
                }
            },
        );

        ui::settings_section(
                t("Locking", "Vergrendelen"),
                None,
                vec![
                    ui::settings_row(
                        t("Lock automatically", "Automatisch vergrendelen"),
                        Some(
                            t(
                                "After this long without using the vault on this device. With Never it stays open until you lock it or quit Even inloggen.",
                                "Na zo lang zonder de kluis te gebruiken op dit apparaat. Met Nooit blijft hij open tot je hem vergrendelt of Even inloggen afsluit.",
                            )
                            .into(),
                        ),
                        auto_lock,
                    )
                    .into_any_element(),
                ],
            )
    }

    fn render_change_password(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let can_change = self.can_change(cx) && !self.settings.changing;
        let change = ui::button(
            "change-password",
            t("Change password", "Wachtwoord wijzigen"),
            Variant::Primary,
        );
        let change_form = gate::form()
            .px(px(20.))
            .py(px(16.))
            .child(ui::vault_field(
                t("Current master password", "Huidig hoofdwachtwoord"),
                ui::secret_field(&self.settings.current, window, cx),
            ))
            .child(self.settings.new_password.clone())
            .children(self.settings.change_error.clone().map(ui::error))
            .child(div().flex().child(if can_change {
                change.on_click(cx.listener(|this, _, window, cx| this.change_password(window, cx)))
            } else if self.settings.changing {
                ui::disabled(change.child(ui::spinner()))
            } else {
                ui::disabled(change)
            }));

        ui::settings_section(
            t("Change master password", "Hoofdwachtwoord wijzigen"),
            Some(
                t(
                    "Your other devices will ask for the new one.",
                    "Je andere apparaten vragen daarna om het nieuwe.",
                )
                .into(),
            ),
            vec![change_form.into_any_element()],
        )
    }

    fn render_protection() -> Div {
        let how = [
            t(
                "Everything in your vault is encrypted on this device, with a key made from your master password and your secret key together.",
                "Alles in je kluis wordt op dit apparaat versleuteld, met een sleutel die uit je hoofdwachtwoord en je geheime sleutel samen wordt gemaakt.",
            ),
            t(
                "Even's servers only store the encrypted result. They never see your master password, your secret key, your recovery key or what is in your vault.",
                "De servers van Even bewaren alleen het versleutelde resultaat. Ze zien nooit je hoofdwachtwoord, je geheime sleutel, je herstelsleutel of wat er in je kluis staat.",
            ),
            t(
                "Your vault has its own lock. Your Even account doesn't open it, so your Even password, codes and passkeys can live in here too.",
                "Je kluis heeft een eigen slot. Je Even-account opent hem niet, dus je Even-wachtwoord, codes en passkeys kunnen hier ook in.",
            ),
            t(
                "This computer keeps your secret key, so it only asks for your master password. The keys that open your vault stay in memory: locking or quitting wipes them, and nothing of your vault is written to this computer.",
                "Deze computer bewaart je geheime sleutel, zodat hij alleen om je hoofdwachtwoord vraagt. De sleutels die je kluis openen blijven in het geheugen: vergrendelen of afsluiten wist ze, en niets van je kluis wordt op deze computer weggeschreven.",
            ),
        ];

        ui::settings_section(
            t("How your vault is protected", "Zo is je kluis beveiligd"),
            None,
            vec![div()
                .flex()
                .flex_col()
                .gap(px(12.))
                .px(px(20.))
                .py(px(16.))
                .children(how.into_iter().map(|text| {
                    div()
                        .flex()
                        .items_start()
                        .gap(px(10.))
                        .child(
                            div()
                                .pt(px(3.))
                                .child(theme::hi("security-check").text_color(theme::primary_mark())),
                        )
                        .child(div().flex_1().min_w_0().line_height(px(22.)).child(text))
                }))
                .into_any_element()],
        )
    }

    fn render_keys(&self, cx: &mut Context<Self>) -> Div {
        ui::settings_section(
                t("Emergency sheet", "Noodblad"),
                None,
                vec![
                    ui::settings_row(
                        t("Your two keys", "Je twee sleutels"),
                        Some(
                            t(
                                "The secret key signs a new device in, together with your master password. The recovery key opens your vault when you forget your master password.",
                                "Met de geheime sleutel log je in op een nieuw apparaat, samen met je hoofdwachtwoord. De herstelsleutel opent je kluis als je je hoofdwachtwoord vergeet.",
                            )
                            .into(),
                        ),
                        ui::button("show-key", t("Show emergency sheet", "Noodblad tonen"), Variant::Outline)
                            .on_click(cx.listener(|this, _, window, cx| this.show_recovery_key(window, cx))),
                    )
                    .into_any_element(),
                    ui::settings_row(
                        t("New recovery key", "Nieuwe herstelsleutel"),
                        Some(
                            t(
                                "For when the one you kept may have been seen. The old one stops working.",
                                "Voor als iemand de sleutel die je bewaarde gezien kan hebben. De oude werkt dan niet meer.",
                            )
                            .into(),
                        ),
                        ui::button("new-key", t("Make a new one", "Nieuwe maken"), Variant::Outline)
                            .on_click(cx.listener(|this, _, window, cx| this.ask_renew(window, cx))),
                    )
                    .into_any_element(),
                ],
            )
    }

    fn render_extension(&self, cx: &mut Context<Self>) -> Div {
        ui::settings_section(
                t("Browser extension", "Browserextensie"),
                None,
                vec![
                    ui::settings_row(
                        t("Even's browser extension", "Browserextensie van Even"),
                        Some(
                            t(
                                "The extension shows and fills in your logins while the vault is open here, and locks along with it. It has no sign-in of its own. Off: the extension can't reach this app.",
                                "De extensie toont en vult je logins in zolang de kluis hier open is, en gaat mee op slot. Ze heeft geen eigen inlog. Uit: de extensie kan niet bij deze app.",
                            )
                            .into(),
                        ),
                        Switch::new("browser-extension")
                            .checked(browser::enabled())
                            .on_click(cx.listener(|_, on: &bool, _, cx| {
                                browser::set_enabled(*on);
                                cx.notify();
                            })),
                    )
                    .into_any_element(),
                ],
            )
    }
}

#[cfg(test)]
mod tests {
    // Named one by one: `use super::*` would bring in GPUI's own `test` macro over Rust's.
    use super::Page;

    #[test]
    fn finds_a_page_by_name_heading_and_other_words() {
        let found = |query: &str| -> Vec<Page> { Page::ALL.into_iter().filter(|page| page.matches(query)).collect() };
        assert_eq!(found(""), Page::ALL);
        assert_eq!(found(" Uitloggen "), [Page::Account]);
        assert_eq!(found("taal"), [Page::Appearance]);
        assert_eq!(found("menubalk"), [Page::Appearance]);
        assert_eq!(found("recovery"), [Page::Keys]);
        assert!(found("nothing like this").is_empty());
    }
}
