//! The vaults in the sidebar: groups the person makes to keep their items
//! apart. A group has a name and nothing else; an item is in one or in none.
//! All of them open with the one lock (core/src/items.rs, `Group`).

use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::prelude::*;
use gpui_kit::*;

use super::VaultView;
use crate::i18n::t;
use crate::ui::{self, Variant};
use crate::vault::{self, GroupEntry, View};
use crate::{gate, theme};

/// The dialog that names a vault: a new one (no `id`), or one there is.
pub(super) struct Naming {
    id: Option<String>,
    input: Entity<InputState>,
    error: Option<SharedString>,
    busy: bool,
    _typing: Subscription,
}

/// An item on its way to a vault, and how it looks under the pointer.
#[derive(Clone)]
pub(super) struct Dragged {
    pub id: String,
    pub title: SharedString,
}

impl Render for Dragged {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .max_w(px(240.))
            .px(px(12.))
            .py(px(7.))
            .rounded(theme::RADIUS)
            .bg(theme::popover())
            .border_1()
            .border_color(theme::border())
            .shadow_lg()
            .font_family(theme::FONT)
            .text_size(px(13.5))
            .text_color(theme::foreground())
            .truncate()
            .child(self.title.clone())
    }
}

/// The small square before a vault's name: its first letter, in the colour the name gives it.
fn sign(title: &str) -> Div {
    let (fill, letter) = theme::tile_for(title);
    let first = title
        .trim()
        .chars()
        .next()
        .map(|first| first.to_uppercase().to_string());
    div()
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(px(18.))
        .rounded(px(5.))
        .bg(fill)
        .text_color(letter)
        .text_size(px(10.5))
        .font_weight(FontWeight::BOLD)
        .child(first.unwrap_or_default())
}

impl VaultView {
    /// The vaults under their heading, each a place to drop an item on.
    pub(super) fn render_groups(&self, cx: &mut Context<Self>) -> Div {
        let groups = self.vault.groups();
        // The plus is as high as the word's own line, so the two share a middle and the
        // heading is as high as the one above it. It ends where the counts below it end.
        let heading = div()
            .flex()
            .flex_none()
            .items_center()
            .justify_between()
            .pt(px(14.))
            .pb(px(4.))
            .pr(px(6.5))
            .child(ui::section_label(t("VAULTS", "KLUIZEN")).pt(px(0.)).pb(px(0.)))
            .when(!groups.is_empty(), |el| {
                el.child(
                    ui::icon_button_sized("new-group", "add-01", 18., 13.)
                        .tooltip(ui::tip(t("New vault", "Nieuwe kluis")))
                        .on_click(cx.listener(|this, _, window, cx| this.name_group(None, window, cx))),
                )
            });
        let rows = groups
            .iter()
            .enumerate()
            .map(|(index, group)| self.render_group(index, group, cx))
            .collect::<Vec<_>>();
        div().flex().flex_col().flex_none().child(heading).child(
            div()
                .flex()
                .flex_col()
                .gap(px(2.))
                .when(rows.is_empty(), |el| {
                    el.child(
                        ui::list_link(
                            "first-group",
                            "folder-add",
                            theme::muted(),
                            t("New vault", "Nieuwe kluis"),
                            false,
                        )
                        .on_click(cx.listener(|this, _, window, cx| this.name_group(None, window, cx))),
                    )
                })
                .children(rows),
        )
    }

    fn render_group(&self, index: usize, group: &GroupEntry, cx: &mut Context<Self>) -> Stateful<Div> {
        let view = View::Group(group.id.clone());
        let selected = self.view == view && self.sheet.is_none();
        let count = self.count(&view).to_string();
        let target = group.id.clone();
        ui::list_row(("group", index), selected)
            .child(sign(&group.title))
            .child(div().flex_1().min_w_0().truncate().child(group.title.clone()))
            .child(ui::list_count(count))
            .drag_over::<Dragged>(|style, _, _, _| style.bg(theme::mix(theme::primary_mark(), 22.)))
            .on_drop(
                cx.listener(move |this, dragged: &Dragged, window, cx| this.move_to(&dragged.id, &target, window, cx)),
            )
            .on_click(cx.listener(move |this, _, _, cx| this.show(view.clone(), cx)))
    }

    /// What can be done with the vault in view, beside its name above the list.
    pub(super) fn group_actions(&self, cx: &mut Context<Self>) -> Vec<Stateful<Div>> {
        let View::Group(id) = &self.view else {
            return Vec::new();
        };
        let (rename, delete) = (id.clone(), id.clone());
        vec![
            ui::icon_button("rename-group", "pencil-edit-02")
                .tooltip(ui::tip(t("Rename vault", "Kluis hernoemen")))
                .on_click(cx.listener(move |this, _, window, cx| this.name_group(Some(&rename), window, cx))),
            ui::icon_button("delete-group", "delete-02")
                .tooltip(ui::tip(t(
                    "Delete vault. Its items stay.",
                    "Kluis verwijderen. De items blijven.",
                )))
                .on_click(cx.listener(move |this, _, window, cx| this.delete_group(&delete, window, cx))),
        ]
    }

    /// Puts an item in a vault.
    pub(super) fn move_to(&mut self, id: &str, group: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(entry) = self.vault.entry(id).cloned() else {
            return;
        };
        let (Some(mut item), Some(to)) = (entry.item.clone(), self.vault.group(group)) else {
            return;
        };
        if item.group() == group {
            return;
        }
        let said = t(
            format!("Moved to {}", to.title),
            format!("Verplaatst naar {}", to.title),
        );
        item.set_group(group);
        self.save(Some(entry), item, false, Some(said.into()), window, cx);
    }

    /// The vault goes; its items stay, in none. Undoing brings them back together.
    fn delete_group(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.change(
            id,
            vault::trash,
            |this, id| {
                this.vault.set_deleted(id, true);
                this.leave_lost_group();
                t(
                    "Vault deleted. Its items are still under All items.",
                    "Kluis verwijderd. De items staan nog bij Alle items.",
                )
            },
            Some(Self::restore),
            window,
            cx,
        );
    }

    /// A vault that is gone, here or on another device, is no longer in view.
    pub(super) fn leave_lost_group(&mut self) {
        if matches!(&self.view, View::Group(id) if self.vault.group(id).is_none()) {
            self.view = View::All;
        }
    }

    // The dialog that names one.

    pub(super) fn name_group(&mut self, id: Option<&str>, window: &mut Window, cx: &mut Context<Self>) {
        let title = id.and_then(|id| self.vault.group(id)).map(|group| group.title.clone());
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder(t("Work, Family, Clients…", "Werk, Gezin, Klanten…"))
                .default_value(title.unwrap_or_default())
        });
        let typing = cx.subscribe_in(&input, window, |this, _, event: &InputEvent, window, cx| match event {
            InputEvent::Change => cx.notify(),
            InputEvent::PressEnter { .. } => this.save_group(window, cx),
            _ => {}
        });
        input.update(cx, |input, cx| input.focus(window, cx));
        self.naming = Some(Naming {
            id: id.map(str::to_string),
            input,
            error: None,
            busy: false,
            _typing: typing,
        });
        cx.notify();
    }

    /// Answers whether the dialog was open.
    pub(super) fn close_naming(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(naming) = &self.naming else { return false };
        if !naming.busy {
            self.naming = None;
            cx.notify();
        }
        true
    }

    fn save_group(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(naming) = &mut self.naming else { return };
        let title = naming.input.read(cx).value().trim().to_string();
        if naming.busy || title.is_empty() {
            return;
        }
        let made = naming.id.is_none();
        let pending = match self.vault.prepare_group(naming.id.as_deref(), &title) {
            Ok(pending) => pending,
            Err(error) => {
                naming.error = Some(error.to_string().into());
                return cx.notify();
            }
        };
        naming.busy = true;
        naming.error = None;
        cx.notify();
        let remote = self.session.remote.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::save(&remote, &pending) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, _, cx| {
                match result {
                    Ok(sealed) => {
                        let id = this.vault.accept(sealed);
                        this.naming = None;
                        if made {
                            this.show(View::Group(id), cx);
                        }
                    }
                    Err((error, newer)) => {
                        if let Some(newer) = newer {
                            this.vault.accept(newer);
                        }
                        let message = this.failed_quietly(error, cx);
                        if let Some(naming) = &mut this.naming {
                            naming.busy = false;
                            naming.error = message;
                        }
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn render_naming(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let naming = self.naming.as_ref()?;
        let ready = !naming.input.read(cx).value().trim().is_empty() && !naming.busy;
        let (title, about, confirm) = match &naming.id {
            None => (
                t("New vault", "Nieuwe kluis"),
                Some(t(
                    "Keeps items together in the sidebar. It opens along with the rest, with your master password.",
                    "Houdt items bij elkaar in de zijbalk. Gaat samen met de rest open, met je hoofdwachtwoord.",
                )),
                t("Create vault", "Kluis maken"),
            ),
            Some(_) => (t("Rename vault", "Kluis hernoemen"), None, t("Save", "Opslaan")),
        };
        let confirm = ui::button("naming-confirm", confirm, Variant::Primary);
        Some(ui::modal(
            "naming",
            ui::dialog_panel("naming-panel", window)
                .child(ui::dialog_header(title, about.map(Into::into), true))
                .child(
                    gate::form()
                        .child(ui::vault_field(t("Name", "Naam"), ui::field(&naming.input, window, cx)))
                        .children(naming.error.clone().map(ui::error)),
                )
                .child(
                    ui::dialog_footer()
                        .child(
                            ui::button("naming-cancel", t("Cancel", "Annuleren"), Variant::Outline).on_click(
                                cx.listener(|this, _, _, cx| {
                                    this.close_naming(cx);
                                }),
                            ),
                        )
                        .child(if ready {
                            confirm.on_click(cx.listener(|this, _, window, cx| this.save_group(window, cx)))
                        } else if naming.busy {
                            ui::disabled(confirm.child(ui::spinner()))
                        } else {
                            ui::disabled(confirm)
                        }),
                ),
        ))
    }
}
