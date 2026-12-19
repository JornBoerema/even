//! The dialog that shares an item by a link: how long it works, what goes
//! along, then the link itself, once. Links made before are under it, with a
//! way to stop each. What is sealed and sent is in src/share.rs.

use even_vault_core::items::{Kind, VaultItem};
use even_vault_core::share::Along;
use gpui_kit::component::switch::Switch;
use gpui_kit::prelude::*;
use gpui_kit::*;
use zeroize::Zeroizing;

use super::VaultView;
use crate::i18n::t;
use crate::share::{self, Choices, Share, HOURS};
use crate::ui::{self, SelectOption, Variant};
use crate::{api, clipboard, gate, theme};

pub(super) struct Sharing {
    /// The item that is shared, looked up again when the link is made.
    id: String,
    kind: Kind,
    title: SharedString,
    has_totp: bool,
    has_pin: bool,
    has_notes: bool,
    has_passkeys: bool,
    /// The place in [`HOURS`].
    hours: usize,
    once: bool,
    along: Along,
    /// The link just made: it is nowhere else.
    link: Option<Zeroizing<String>>,
    /// The links made before that the API still keeps.
    links: Vec<Share>,
    error: Option<SharedString>,
    busy: bool,
}

impl Sharing {
    fn new(id: &str, item: &VaultItem) -> Self {
        let extras = !item.notes().is_empty() || !item.fields().is_empty();
        Self {
            id: id.to_string(),
            kind: item.kind(),
            title: super::detail::title_of(Some(item)),
            has_totp: matches!(item, VaultItem::Login(login) if !login.totp.is_empty()),
            has_pin: matches!(item, VaultItem::Card(card) if !card.pin.is_empty()),
            // A secure note is its notes: there is nothing to choose.
            has_notes: extras && item.kind() != Kind::Note,
            has_passkeys: matches!(item, VaultItem::Login(login) if !login.passkeys.is_empty()),
            hours: 1,
            once: true,
            along: Along::default(),
            link: None,
            links: Vec::new(),
            error: None,
            busy: false,
        }
    }
}

/// A choice that is on or off, with what it means under it.
fn choice(title: &'static str, about: &'static str, control: impl IntoElement) -> Div {
    div()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(16.))
        .child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .gap(px(1.))
                .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).child(title))
                .child(ui::hint(about)),
        )
        .child(control)
}

impl VaultView {
    pub(super) fn open_share(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(item) = self.vault.entry(id).and_then(|entry| entry.item.as_ref()) else {
            return;
        };
        self.sharing = Some(Sharing::new(id, item));
        cx.notify();
        let remote = self.session.remote.clone();
        let task = cx.background_executor().spawn(async move { share::list(&remote) });
        let id = id.to_string();
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, _, cx| {
                match result {
                    Ok(links) => {
                        let links = this.vault.shares_of(&id, links);
                        if let Some(sharing) = this.sharing.as_mut().filter(|sharing| sharing.id == id) {
                            // One made while this was on its way is known here already.
                            for link in links {
                                if sharing.links.iter().all(|known| known.id != link.id) {
                                    sharing.links.push(link);
                                }
                            }
                        }
                    }
                    Err(error) => this.share_failed(error, cx),
                }
                cx.notify();
            });
        })
        .detach();
    }

    #[cfg(debug_assertions)]
    pub(super) fn demo_share(&mut self, id: &str, made: bool, cx: &mut Context<Self>) {
        let Some(item) = self.vault.entry(id).and_then(|entry| entry.item.as_ref()) else {
            return;
        };
        let mut sharing = Sharing::new(id, item);
        sharing.links = vec![Share::demo(id, false, false), Share::demo(id, true, true)];
        if made {
            let secret = even_vault_core::share::new_share_secret();
            let share = uuid::Uuid::new_v4().to_string();
            sharing.link = Some(even_vault_core::share::share_link(
                "https://app.jornboerema.nl",
                &share,
                &secret,
            ));
        }
        self.sharing = Some(sharing);
        cx.notify();
    }

    fn share_failed(&mut self, error: crate::vault::Error, cx: &mut Context<Self>) {
        let message = self.failed_quietly(error, cx);
        if let Some(sharing) = &mut self.sharing {
            sharing.busy = false;
            sharing.error = message;
        }
    }

    /// Answers whether the dialog was open.
    pub(super) fn close_share(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(sharing) = &self.sharing else { return false };
        // A link on its way is waited for: closed now, it would work without anyone having it.
        if !sharing.busy {
            self.sharing = None;
            cx.notify();
        }
        true
    }

    fn change_share(&mut self, change: impl FnOnce(&mut Sharing), cx: &mut Context<Self>) {
        if let Some(sharing) = self.sharing.as_mut().filter(|sharing| !sharing.busy) {
            change(sharing);
            cx.notify();
        }
    }

    fn make_link(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(sharing) = self.sharing.as_mut().filter(|sharing| !sharing.busy) else {
            return;
        };
        let Some(entry) = self.vault.entry(&sharing.id) else {
            self.sharing = None;
            return cx.notify();
        };
        let Some(item) = &entry.item else { return };
        let choices = Choices {
            hours: HOURS[sharing.hours],
            once: sharing.once,
            along: sharing.along,
        };
        let (pending, link) = match self.vault.prepare_share(entry, item, &choices, &api::auth_url()) {
            Ok(made) => made,
            Err(error) => {
                sharing.error = Some(error.to_string().into());
                return cx.notify();
            }
        };
        sharing.busy = true;
        sharing.error = None;
        cx.notify();
        let id = sharing.id.clone();
        let remote = self.session.remote.clone();
        let task = cx
            .background_executor()
            .spawn(async move { share::send(&remote, &pending) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, _, cx| {
                match result {
                    Ok(made) => {
                        let mut made = this.vault.shares_of(&id, vec![made]);
                        if let Some(sharing) = &mut this.sharing {
                            sharing.busy = false;
                            sharing.link = Some(link);
                            made.append(&mut sharing.links);
                            sharing.links = made;
                        }
                    }
                    Err(error) => this.share_failed(error, cx),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn copy_link(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(link) = self.sharing.as_ref().and_then(|sharing| sharing.link.clone()) else {
            return;
        };
        clipboard::copy(&link, cx);
        ui::toast(
            t(
                "Link copied. The clipboard clears in 30 seconds.",
                "Link gekopieerd. Het klembord wordt na 30 seconden gewist.",
            ),
            window,
            cx,
        );
    }

    fn stop_link(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let remote = self.session.remote.clone();
        let id = id.to_string();
        let asked = id.clone();
        let task = cx
            .background_executor()
            .spawn(async move { share::stop(&remote, &asked) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| {
                match result {
                    Ok(()) => {
                        if let Some(sharing) = &mut this.sharing {
                            sharing.links.retain(|link| link.id != id);
                            // The one just made, stopped again: there is nothing left to copy.
                            if sharing.link.as_ref().is_some_and(|link| link.contains(&id)) {
                                sharing.link = None;
                            }
                        }
                        ui::toast(t("Link stopped", "Link gestopt"), window, cx);
                    }
                    Err(error) => this.share_failed(error, cx),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn render_choices(&self, sharing: &Sharing, cx: &mut Context<Self>) -> Div {
        let view = cx.entity().downgrade();
        let hours = [t("1 hour", "1 uur"), t("1 day", "1 dag"), t("7 days", "7 dagen")];
        let hours = hours
            .into_iter()
            .enumerate()
            .map(|(place, label)| SelectOption::new(label).selected(place == sharing.hours))
            .collect();
        gate::form()
            .gap(px(16.))
            .child(choice(
                t("Works for", "Geldig"),
                t("After that the copy is deleted.", "Daarna wordt de kopie verwijderd."),
                ui::select("share-hours", hours, move |place, _, cx| {
                    let _ = view.update(cx, |this, cx| this.change_share(|sharing| sharing.hours = place, cx));
                }),
            ))
            .child(choice(
                t("Open once", "Eén keer te openen"),
                t(
                    "Stops as soon as someone has seen it.",
                    "Stopt zodra iemand hem heeft bekeken.",
                ),
                Switch::new("share-once")
                    .checked(sharing.once)
                    .on_click(cx.listener(|this, on: &bool, _, cx| {
                        let on = *on;
                        this.change_share(|sharing| sharing.once = on, cx)
                    })),
            ))
            .when(sharing.has_totp, |el| {
                el.child(choice(
                    t("Include two-factor codes", "Tweestapscodes meegeven"),
                    t(
                        "They can keep the secret and make codes after the link stops.",
                        "De ander kan het geheim bewaren en codes blijven maken nadat de link stopt.",
                    ),
                    Switch::new("share-totp")
                        .checked(sharing.along.totp)
                        .on_click(cx.listener(|this, on: &bool, _, cx| {
                            let on = *on;
                            this.change_share(|sharing| sharing.along.totp = on, cx)
                        })),
                ))
            })
            .when(sharing.has_pin, |el| {
                el.child(choice(
                    t("Include the PIN", "Pincode meegeven"),
                    t("Not needed to pay online.", "Niet nodig om online te betalen."),
                    Switch::new("share-pin")
                        .checked(sharing.along.pin)
                        .on_click(cx.listener(|this, on: &bool, _, cx| {
                            let on = *on;
                            this.change_share(|sharing| sharing.along.pin = on, cx)
                        })),
                ))
            })
            .when(sharing.has_notes, |el| {
                el.child(choice(
                    t("Include notes", "Notities meegeven"),
                    t("Own fields too.", "Ook eigen velden."),
                    Switch::new("share-notes")
                        .checked(sharing.along.notes)
                        .on_click(cx.listener(|this, on: &bool, _, cx| {
                            let on = *on;
                            this.change_share(|sharing| sharing.along.notes = on, cx)
                        })),
                ))
            })
            .when(sharing.has_passkeys, |el| {
                el.child(ui::hint(t(
                    "Passkeys are never shared.",
                    "Passkeys worden nooit gedeeld.",
                )))
            })
    }

    fn render_links(&self, sharing: &Sharing, cx: &mut Context<Self>) -> Option<Div> {
        if sharing.links.is_empty() {
            return None;
        }
        let rows = sharing.links.iter().enumerate().map(|(index, link)| {
            let id = link.id.clone();
            div()
                .flex()
                .items_center()
                .gap(px(12.))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_size(px(13.))
                        .line_height(px(18.))
                        .child(link.about()),
                )
                .child(
                    ui::icon_button(("stop-link", index), "delete-02")
                        .tooltip(ui::tip(t("Stop this link", "Deze link stoppen")))
                        .on_click(cx.listener(move |this, _, window, cx| this.stop_link(&id, window, cx))),
                )
        });
        Some(
            div()
                .flex()
                .flex_col()
                .gap(px(4.))
                .child(
                    div()
                        .text_size(px(12.5))
                        .text_color(theme::muted())
                        .child(match sharing.kind {
                            Kind::Login => t("Links to this login", "Links naar deze login"),
                            Kind::Note => t("Links to this note", "Links naar deze notitie"),
                            Kind::Card => t("Links to this card", "Links naar deze kaart"),
                            Kind::Password | Kind::Api | Kind::Database => {
                                t("Links to this item", "Links naar dit item")
                            }
                        }),
                )
                .child(
                    div()
                        .id("share-links")
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .max_h(px(140.))
                        .overflow_y_scroll()
                        .children(rows),
                ),
        )
    }

    pub(super) fn render_share(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let sharing = self.sharing.as_ref()?;
        let title = t(format!("Share {}", sharing.title), format!("{} delen", sharing.title));
        let panel = ui::dialog_panel("share-panel", window);
        let links = self.render_links(sharing, cx);
        let choices = sharing.link.is_none().then(|| self.render_choices(sharing, cx));
        let close = |label| {
            ui::button("share-close", label, Variant::Outline).on_click(cx.listener(|this, _, _, cx| {
                this.close_share(cx);
            }))
        };
        let panel = match &sharing.link {
            Some(link) => panel
                .child(ui::dialog_header(
                    title,
                    Some(
                        t(
                            "Copy the link now: it can't be shown again. Whoever has it can open it, so send it to that one person only.",
                            "Kopieer de link nu: hij is later niet meer te zien. Wie hem heeft, kan alles erin lezen. Stuur hem dus alleen naar die ene persoon.",
                        )
                        .into(),
                    ),
                    true,
                ))
                .child(
                    div()
                        .px(px(12.))
                        .py(px(10.))
                        .rounded(theme::RADIUS_MD)
                        .bg(theme::mix(theme::input(), 50.))
                        .font_family(theme::MONO)
                        .text_size(px(12.5))
                        .truncate()
                        .child(link.to_string()),
                )
                .children(sharing.error.clone().map(ui::error))
                .children(links)
                .child(
                    ui::dialog_footer().child(close(t("Done", "Klaar"))).child(
                        ui::button("share-copy", t("Copy link", "Link kopiëren"), Variant::Primary)
                            .on_click(cx.listener(|this, _, window, cx| this.copy_link(window, cx))),
                    ),
                ),
            None => {
                let make = ui::button("share-make", t("Create link", "Link maken"), Variant::Primary);
                panel
                    .child(ui::dialog_header(
                        title,
                        Some(
                            match sharing.kind {
                                Kind::Login => t(
                                    "Whoever has the link sees a copy of this login, without an account. Later changes don't go along.",
                                    "Wie de link heeft, ziet een kopie van deze login. Een account is niet nodig. Latere wijzigingen gaan niet mee.",
                                ),
                                Kind::Note => t(
                                    "Whoever has the link sees a copy of this note, without an account. Later changes don't go along.",
                                    "Wie de link heeft, ziet een kopie van deze notitie. Een account is niet nodig. Latere wijzigingen gaan niet mee.",
                                ),
                                Kind::Card => t(
                                    "Whoever has the link sees a copy of this card, with its number and security code, without an account. Later changes don't go along.",
                                    "Wie de link heeft, ziet een kopie van deze kaart, met nummer en beveiligingscode. Een account is niet nodig. Latere wijzigingen gaan niet mee.",
                                ),
                                Kind::Password | Kind::Api | Kind::Database => t(
                                    "Whoever has the link sees a copy of this item, with its password or key, without an account. Later changes don't go along.",
                                    "Wie de link heeft, ziet een kopie van dit item, met wachtwoord of sleutel. Een account is niet nodig. Latere wijzigingen gaan niet mee.",
                                ),
                            }
                            .into(),
                        ),
                        true,
                    ))
                    .children(choices)
                    .children(sharing.error.clone().map(ui::error))
                    .children(links)
                    .child(
                        ui::dialog_footer()
                            .child(close(t("Cancel", "Annuleren")))
                            .child(if sharing.busy {
                                ui::disabled(make.child(ui::spinner()))
                            } else {
                                make.on_click(cx.listener(|this, _, window, cx| this.make_link(window, cx)))
                            }),
                    )
            }
        };
        Some(ui::modal("share", panel))
    }
}
