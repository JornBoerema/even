//! The security page: how the vault is protected, when it locks by itself,
//! the emergency sheet with the secret key and the recovery key, a new master
//! password, and what this app remembers on this computer.

use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::component::switch::Switch;
use gpui_kit::prelude::*;
use gpui_kit::*;

use super::VaultView;
use crate::gate::{self, NewPassword, Sheet, SheetDone, SubmitNewPassword};
use crate::i18n::{self, t, Lang};
use crate::ui::{self, Variant};
use crate::vault;
use crate::{browser, theme, window as app_window};

/// What the page keeps while it is used.
pub(super) struct Security {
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

impl Security {
    pub(super) fn new(window: &mut Window, cx: &mut Context<VaultView>) -> Self {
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

    pub(super) fn has_dialog(&self) -> bool {
        self.renewing.is_some()
    }
}

impl VaultView {
    fn can_change(&self, cx: &App) -> bool {
        !self.security.current.read(cx).value().is_empty() && self.security.new_password.read(cx).ready(cx)
    }

    fn change_password(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.security.changing || !self.can_change(cx) {
            return;
        }
        self.security.changing = true;
        self.security.change_error = None;
        cx.notify();
        let current = gate::secret_of(&self.security.current, cx);
        let next = self.security.new_password.read(cx).value(cx);
        let keys = self.vault.lock_keys();
        let remote = self.session.remote.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::change_password(&remote, &keys, &current, &next, vault::keeps_proof()) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.security.changing = false;
                match result {
                    Ok(kdf) => {
                        this.vault.password_changed(kdf);
                        this.security.current.update(cx, |input, cx| {
                            input.set_value("", window, cx);
                            input.set_masked(true, window, cx);
                        });
                        this.security
                            .new_password
                            .update(cx, |fields, cx| fields.clear(window, cx));
                        ui::toast(t("Master password changed", "Hoofdwachtwoord gewijzigd"), window, cx);
                    }
                    Err(vault::Error::WrongKey) => {
                        this.security.change_error =
                            Some(t("That master password isn't right.", "Dat hoofdwachtwoord klopt niet.").into())
                    }
                    Err(error) => {
                        if let Some(message) = this.failed_quietly(error, cx) {
                            this.security.change_error = Some(message);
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
    pub(super) fn show_sheet(&mut self, recovery_key: zeroize::Zeroizing<String>, fresh: bool, cx: &mut Context<Self>) {
        let (email, secret_key) = (self.session.user.email.clone(), self.vault.secret_key());
        let sheet = cx.new(|_| Sheet::new(email, secret_key, recovery_key, fresh));
        self._sheet = Some(cx.subscribe(&sheet, |this, _, _: &SheetDone, cx| {
            this.sheet = None;
            this._sheet = None;
            cx.notify();
        }));
        self.sheet = Some(sheet);
        cx.notify();
    }

    fn show_recovery_key(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.vault.recovery_key() {
            Ok(key) => self.show_sheet(key, false, cx),
            Err(error) => ui::toast_error(error.to_string(), window, cx),
        }
    }

    pub(super) fn ask_renew(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let input = cx.new(|cx| InputState::new(window, cx).masked(true));
        self.security._subscriptions.push(cx.subscribe_in(
            &input,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::Change => cx.notify(),
                InputEvent::PressEnter { .. } => this.renew(window, cx),
                _ => {}
            },
        ));
        input.update(cx, |input, cx| input.focus(window, cx));
        self.security.renewing = Some(input);
        self.security.renew_error = None;
        cx.notify();
    }

    pub(super) fn close_renew(&mut self, cx: &mut Context<Self>) {
        if !self.security.renew_busy {
            self.security.renewing = None;
            self.security.renew_error = None;
            cx.notify();
        }
    }

    fn renew(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.security.renewing.clone() else {
            return;
        };
        let password = gate::secret_of(&input, cx);
        if self.security.renew_busy || password.is_empty() {
            return;
        }
        self.security.renew_busy = true;
        self.security.renew_error = None;
        cx.notify();
        let keys = self.vault.lock_keys();
        let remote = self.session.remote.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::renew_recovery_key(&remote, &keys, &password) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, _, cx| {
                this.security.renew_busy = false;
                match result {
                    Ok((key, wrapped)) => {
                        this.vault.recovery_renewed(wrapped);
                        this.security.renewing = None;
                        this.show_sheet(key, true, cx);
                    }
                    Err(vault::Error::WrongKey) => {
                        this.security.renew_error =
                            Some(t("That master password isn't right.", "Dat hoofdwachtwoord klopt niet.").into())
                    }
                    Err(error) => {
                        if let Some(message) = this.failed_quietly(error, cx) {
                            this.security.renew_error = Some(message);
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
        let input = self.security.renewing.as_ref()?;
        let ready = !input.read(cx).value().is_empty() && !self.security.renew_busy;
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
                        .children(self.security.renew_error.clone().map(ui::error)),
                )
                .child(
                    ui::dialog_footer()
                        .child(
                            ui::button("renew-cancel", t("Cancel", "Annuleren"), Variant::Outline)
                                .on_click(cx.listener(|this, _, _, cx| this.close_renew(cx))),
                        )
                        .child(if ready {
                            confirm.on_click(cx.listener(|this, _, window, cx| this.renew(window, cx)))
                        } else if self.security.renew_busy {
                            ui::disabled(confirm.child(ui::spinner()))
                        } else {
                            ui::disabled(confirm)
                        }),
                ),
        ))
    }

    pub(super) fn render_security(&self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let view = cx.entity().downgrade();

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

        let can_change = self.can_change(cx) && !self.security.changing;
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
                ui::secret_field(&self.security.current, window, cx),
            ))
            .child(self.security.new_password.clone())
            .children(self.security.change_error.clone().map(ui::error))
            .child(div().flex().child(if can_change {
                change.on_click(cx.listener(|this, _, window, cx| this.change_password(window, cx)))
            } else if self.security.changing {
                ui::disabled(change.child(ui::spinner()))
            } else {
                ui::disabled(change)
            }));

        let page = div()
            .flex()
            .flex_col()
            .gap(px(32.))
            .w_full()
            .max_w(px(680.))
            .mx_auto()
            .px(px(32.))
            .pt(px(28.))
            .pb(px(48.))
            .child(div().text_size(px(22.)).font_weight(FontWeight::SEMIBOLD).child(t("Settings", "Instellingen")))
            .child(ui::settings_section(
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
            ))
            .child(ui::settings_section(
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
                            .child(div().pt(px(3.)).child(theme::hi("security-check").text_color(theme::primary_mark())))
                            .child(div().flex_1().min_w_0().line_height(px(22.)).child(text))
                    }))
                    .into_any_element()],
            ))
            .child(ui::settings_section(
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
            ))
            .child(ui::settings_section(
                t("Browser", "Browser"),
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
            ))
            .child(ui::settings_section(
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
            ))
            .child(ui::settings_section(
                t("Change master password", "Hoofdwachtwoord wijzigen"),
                Some(t("Your other devices will ask for the new one.", "Je andere apparaten vragen daarna om het nieuwe.").into()),
                vec![change_form.into_any_element()],
            ))
            .child(ui::settings_section(
                t("This computer", "Deze computer"),
                None,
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
                        Some(t("Automatic follows your computer's language.", "Automatisch volgt de taal van je computer.").into()),
                        language_select,
                    )
                    .into_any_element(),
                ],
            ));
        div()
            .id("security")
            .flex_1()
            .min_w_0()
            .h_full()
            .overflow_y_scroll()
            .child(page)
    }
}
