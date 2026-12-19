//! The open vault: the sidebar with its views, the list, and beside it one
//! item (detail.rs), the form that makes or changes one (editor.rs) or the
//! security page (security.rs). The port of apps/vault-web/src/app.tsx and
//! its components.
//!
//! The vault's keys and opened items live in this view and nowhere else.
//! Locking emits [`VaultEvent::Locked`]; the shell then drops the view, and
//! with it everything that was open.

mod detail;
mod editor;
mod security;

use std::collections::HashSet;
use std::time::{Duration, SystemTime};

use even_vault_core::items::{Kind, VaultItem};
use even_vault_core::wire::{KdfParams, SealedItem};
use gpui_kit::component::button::{Button, ButtonVariants as _};
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::menu::{DropdownMenu as _, PopupMenuItem};
use gpui_kit::component::Icon;
use gpui_kit::prelude::*;
use gpui_kit::*;

use self::editor::{EditorEvent, ItemEditor};
use self::security::Security;
use crate::gate::RecoverySheet;
use crate::i18n::t;
use crate::shell::Session;
use crate::ui::{self, Variant};
use crate::vault::{self, Entry, Vault, View};
use crate::{api, clipboard, theme};

pub enum VaultEvent {
    /// The vault was locked: drop this view and ask for the master password.
    Locked,
    /// The API said the session is gone.
    SignedOut,
    /// The person asked to sign out.
    SignOut,
}

impl EventEmitter<VaultEvent> for VaultView {}

pub struct VaultView {
    session: Session,
    vault: Vault,
    view: View,
    /// The item shown beside the list.
    selected: Option<String>,
    search: Entity<InputState>,
    editor: Option<Entity<ItemEditor>>,
    /// The lines of the shown item whose secret is readable.
    revealed: HashSet<String>,
    /// The item asked to be deleted for good, until that is confirmed.
    deleting: Option<String>,
    security: Security,
    /// A recovery key, shown over everything until it is read.
    sheet: Option<Entity<RecoverySheet>>,
    /// When the vault was last used, by the wall clock: a computer that slept counts too.
    last_used: SystemTime,
    locked: bool,
    _subscriptions: Vec<Subscription>,
    _editor: Option<Subscription>,
    _sheet: Option<Subscription>,
    _clock: Task<()>,
}

impl VaultView {
    pub fn new(session: Session, vault: Vault, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("Search vault", "Zoek in kluis")));
        let subscriptions = vec![
            cx.subscribe(&search, |_, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify()
                }
            }),
            // Back at the window: lock if it was away too long, else see what other devices changed.
            cx.observe_window_activation(window, |this, window, cx| {
                if window.is_window_active() && !this.lock_if_due(cx) {
                    this.refresh(window, cx);
                }
            }),
        ];
        // Every second: lock when it is time, and move a two-factor code's clock.
        let clock = cx.spawn(async move |this, cx| loop {
            cx.background_executor().timer(Duration::from_secs(1)).await;
            let alive = this.update(cx, |this, cx| {
                if !this.lock_if_due(cx) && this.shows_code() {
                    cx.notify();
                }
            });
            if alive.is_err() {
                break;
            }
        });
        let security = Security::new(window, cx);
        let mut view = Self {
            session,
            vault,
            view: View::All,
            selected: None,
            search,
            editor: None,
            revealed: HashSet::new(),
            deleting: None,
            security,
            sheet: None,
            last_used: SystemTime::now(),
            locked: false,
            _subscriptions: subscriptions,
            _editor: None,
            _sheet: None,
            _clock: clock,
        };
        // `EVEN_DEMO_VIEW=security|bin|edit|new|generator|item|delete|renew|key|lock` opens the demo vault there, to look at.
        #[cfg(debug_assertions)]
        if std::env::var_os("EVEN_DEMO").is_some() {
            view.demo(window, cx);
        }
        #[cfg(not(debug_assertions))]
        let _ = &mut view;
        view
    }

    #[cfg(debug_assertions)]
    fn demo(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let first = self.visible(cx).first().map(|entry| entry.id.clone());
        match std::env::var("EVEN_DEMO_VIEW").as_deref() {
            Ok("security") => self.view = View::Security,
            Ok("renew") => {
                self.view = View::Security;
                self.ask_renew(window, cx);
            }
            Ok("key") => {
                let key = "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789-ABCD-EFGH".to_string();
                self.show_sheet(zeroize::Zeroizing::new(key), true, cx)
            }
            Ok("bin") => {
                self.view = View::Bin;
                self.selected = self.visible(cx).first().map(|entry| entry.id.clone());
            }
            Ok("delete") => {
                self.view = View::Bin;
                self.selected = self.visible(cx).first().map(|entry| entry.id.clone());
                self.deleting = self.selected.clone();
            }
            Ok("new") => self.new_item(Kind::Login, window, cx),
            Ok("generator") => {
                self.new_item(Kind::Login, window, cx);
                if let Some(editor) = &self.editor {
                    editor.update(cx, |editor, cx| editor.toggle_generator(cx));
                }
            }
            // Locks right after opening: the shell must come back to the gate.
            Ok("lock") => cx.defer_in(window, |this, _, cx| this.lock(cx)),
            Ok("edit") => {
                if let Some(id) = first {
                    self.edit(&id, window, cx)
                }
            }
            Ok("item") => self.selected = first,
            _ => {}
        }
    }

    /// How the master key is derived: what the gate needs to ask for the password again.
    pub fn kdf(&self) -> KdfParams {
        self.vault.kdf().clone()
    }

    fn touch(&mut self) {
        self.last_used = SystemTime::now();
    }

    // Locking.

    /// Locks: the clipboard forgets what was copied, the API forgets that the
    /// master password was proven, and the shell drops this view with its keys.
    pub fn lock(&mut self, cx: &mut Context<Self>) {
        if std::mem::replace(&mut self.locked, true) {
            return;
        }
        clipboard::clear(cx);
        let remote = self.session.remote.clone();
        cx.background_executor()
            .spawn(async move { vault::lock(&remote) })
            .detach();
        cx.emit(VaultEvent::Locked);
    }

    /// Locks when the vault went unused for as long as was chosen. Answers whether it did.
    fn lock_if_due(&mut self, cx: &mut Context<Self>) -> bool {
        let minutes = vault::auto_lock_minutes();
        if self.locked || minutes == vault::NEVER {
            return self.locked;
        }
        // A clock set back counts as no time gone by, never as a reason to stay open for longer.
        let unused = SystemTime::now().duration_since(self.last_used).unwrap_or_default();
        if unused >= Duration::from_secs(u64::from(minutes) * 60) {
            self.lock(cx);
        }
        self.locked
    }

    fn sign_out(&mut self, cx: &mut Context<Self>) {
        clipboard::clear(cx);
        cx.emit(VaultEvent::SignOut);
    }

    // What goes wrong.

    /// Deals with an error that is about the session or the lock, and answers
    /// the words for any other, for the caller to show where it happened.
    fn failed_quietly(&mut self, error: vault::Error, cx: &mut Context<Self>) -> Option<SharedString> {
        match error {
            vault::Error::Api(api::Error::SignedOut) => {
                cx.emit(VaultEvent::SignedOut);
                None
            }
            vault::Error::Locked => {
                self.lock(cx);
                None
            }
            other => Some(other.to_string().into()),
        }
    }

    fn failed(&mut self, error: vault::Error, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(message) = self.failed_quietly(error, cx) {
            ui::toast_error(message, window, cx);
        }
    }

    // The items.

    /// Reads the items again: another device may have changed them.
    fn refresh(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let remote = self.session.remote.clone();
        let task = cx.background_executor().spawn(async move { vault::items(&remote) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, _, cx| match result {
                Ok(items) => {
                    this.vault.replace_all(items);
                    cx.notify();
                }
                // Offline: what is open stays as it is.
                Err(vault::Error::Api(api::Error::Unreachable)) => {}
                Err(error) => {
                    this.failed_quietly(error, cx);
                }
            });
        })
        .detach();
    }

    fn query(&self, cx: &App) -> String {
        self.search.read(cx).value().to_string()
    }

    /// The entries of the chosen view that answer the search, by title.
    fn visible(&self, cx: &App) -> Vec<&Entry> {
        let query = self.query(cx);
        let mut entries: Vec<&Entry> = self
            .vault
            .entries
            .iter()
            .filter(|entry| vault::in_view(entry, self.view) && vault::matches(entry.item.as_ref(), &query))
            .collect();
        entries.sort_by_cached_key(|entry| {
            (
                entry.item.is_none(),
                entry.item.as_ref().map(|item| item.title().to_lowercase()),
                entry.id.clone(),
            )
        });
        entries
    }

    fn count(&self, view: View) -> usize {
        self.vault
            .entries
            .iter()
            .filter(|entry| vault::in_view(entry, view))
            .count()
    }

    /// The item shown beside the list, while it is still in the vault.
    fn shown(&self) -> Option<&Entry> {
        self.vault.entry(self.selected.as_deref()?)
    }

    fn close_editor(&mut self) {
        self.editor = None;
        self._editor = None;
    }

    fn show(&mut self, view: View, cx: &mut Context<Self>) {
        if self.view != view {
            self.view = view;
            self.selected = None;
            self.revealed.clear();
            self.close_editor();
        }
        cx.notify();
    }

    pub fn show_security(&mut self, cx: &mut Context<Self>) {
        self.show(View::Security, cx);
    }

    fn select(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.selected.as_deref() != Some(id) {
            self.selected = Some(id.to_string());
            self.revealed.clear();
        }
        self.close_editor();
        cx.notify();
    }

    fn open_editor(&mut self, entry: Option<Entry>, start: VaultItem, window: &mut Window, cx: &mut Context<Self>) {
        let editor = cx.new(|cx| ItemEditor::new(entry, start, window, cx));
        self._editor = Some(cx.subscribe_in(
            &editor,
            window,
            |this, editor, event: &EditorEvent, window, cx| match event {
                EditorEvent::Cancel => {
                    this.close_editor();
                    cx.notify();
                }
                EditorEvent::Save(item) => {
                    let entry = editor.read(cx).entry.clone();
                    this.save(entry, (**item).clone(), true, window, cx);
                }
            },
        ));
        self.editor = Some(editor);
        self.revealed.clear();
        cx.notify();
    }

    pub fn new_item(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        if self.sheet.is_some() {
            return;
        }
        if matches!(self.view, View::Bin | View::Security) {
            self.view = View::All;
        }
        self.selected = None;
        self.open_editor(None, VaultItem::blank(kind), window, cx);
    }

    fn edit(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(entry) = self.vault.entry(id).cloned() else {
            return;
        };
        let Some(item) = entry.item.clone() else { return };
        self.open_editor(Some(entry), item, window, cx);
    }

    /// Seals an item on this device and sends it. `from_editor`: the form is
    /// open and hears how it went; otherwise a toast does.
    fn save(
        &mut self,
        entry: Option<Entry>,
        item: VaultItem,
        from_editor: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let pending = match self.vault.prepare(entry.as_ref(), &item) {
            Ok(pending) => pending,
            Err(error) => return self.not_saved(error, None, from_editor, window, cx),
        };
        let remote = self.session.remote.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::save(&remote, &pending) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok(sealed) => {
                    let id = this.vault.accept(sealed);
                    if from_editor {
                        this.close_editor();
                        this.selected = Some(id);
                        ui::toast(t("Saved", "Opgeslagen"), window, cx);
                    }
                    cx.notify();
                }
                Err((error, newer)) => this.not_saved(error, newer, from_editor, window, cx),
            });
        })
        .detach();
    }

    fn not_saved(
        &mut self,
        error: vault::Error,
        newer: Option<SealedItem>,
        from_editor: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if matches!(error, vault::Error::Conflict) {
            // Another device was first: its version shows, the change here is let go.
            match newer {
                Some(sealed) => {
                    self.selected = Some(self.vault.accept(sealed));
                }
                None => self.refresh(window, cx),
            }
            self.close_editor();
            ui::toast_error(error.to_string(), window, cx);
            cx.notify();
            return;
        }
        let Some(message) = self.failed_quietly(error, cx) else {
            return;
        };
        match self.editor.clone().filter(|_| from_editor) {
            Some(editor) => editor.update(cx, |editor, cx| editor.fail(message, cx)),
            None => ui::toast_error(message, window, cx),
        }
    }

    fn toggle_favorite(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(entry) = self.vault.entry(id).cloned() else {
            return;
        };
        let Some(mut item) = entry.item.clone() else { return };
        item.set_favorite(!item.favorite());
        self.save(Some(entry), item, false, window, cx);
    }

    /// Asks the API for a change to where an item is, then shows it here.
    fn change(
        &mut self,
        id: &str,
        ask: fn(&vault::Remote, &str) -> Result<(), vault::Error>,
        done: fn(&mut Self, &str) -> &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let remote = self.session.remote.clone();
        let id = id.to_string();
        let asked = id.clone();
        let task = cx.background_executor().spawn(async move { ask(&remote, &asked) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok(()) => {
                    let message = done(this, &id);
                    if this.selected.as_deref() == Some(id.as_str()) {
                        this.selected = None;
                        this.revealed.clear();
                    }
                    ui::toast(message, window, cx);
                    cx.notify();
                }
                Err(error) => this.failed(error, window, cx),
            });
        })
        .detach();
    }

    fn trash(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.change(
            id,
            vault::trash,
            |this, id| {
                this.vault.set_deleted(id, true);
                t("Moved to the bin", "Naar de prullenbak verplaatst")
            },
            window,
            cx,
        );
    }

    fn restore(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.change(
            id,
            vault::restore,
            |this, id| {
                this.vault.set_deleted(id, false);
                t("Restored", "Teruggezet")
            },
            window,
            cx,
        );
    }

    fn delete_for_good(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.deleting.take() else { return };
        self.change(
            &id,
            vault::remove,
            |this, id| {
                this.vault.forget(id);
                t("Deleted", "Verwijderd")
            },
            window,
            cx,
        );
        cx.notify();
    }

    // The sidebar.

    fn render_sidebar(&self, cx: &mut Context<Self>) -> Div {
        let view = cx.entity().downgrade();
        let new_item = Button::new("new-item")
            .primary()
            .icon(Icon::default().path("hi/add-01.svg"))
            .label(t("New item", "Nieuw item"))
            .w_full()
            .dropdown_menu(move |mut menu, _, _| {
                for kind in [Kind::Login, Kind::Note, Kind::Card] {
                    let view = view.clone();
                    menu = menu.item(
                        PopupMenuItem::new(detail::kind_name(kind))
                            .icon(Icon::default().path(format!("hi/{}.svg", detail::kind_icon(kind))))
                            .on_click(move |_, window, cx| {
                                let _ = view.update(cx, |view, cx| view.new_item(kind, window, cx));
                            }),
                    );
                }
                menu.min_w(px(200.))
            });
        let link = |id: &'static str, icon: &str, label: &'static str, view: View, cx: &mut Context<Self>| {
            let row = ui::list_link(id, icon, label, self.view == view && self.sheet.is_none());
            let row = if view == View::Security {
                row
            } else {
                row.child(ui::list_count(self.count(view).to_string()))
            };
            row.on_click(cx.listener(move |this, _, _, cx| this.show(view, cx)))
        };
        div().flex_none().h_full().p(px(8.)).child(
            ui::list_sidebar()
                .h_full()
                .pt(px(46.))
                .child(
                    div()
                        .px(px(6.))
                        .pb(px(10.))
                        .child(ui::brand("square-lock-02", "Even inloggen")),
                )
                .child(div().pb(px(8.)).child(new_item))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(link(
                            "view-all",
                            "grid-view",
                            t("All items", "Alle items"),
                            View::All,
                            cx,
                        ))
                        .child(link(
                            "view-favorites",
                            "star",
                            t("Favorites", "Favorieten"),
                            View::Favorites,
                            cx,
                        ))
                        .child(link(
                            "view-logins",
                            "login-03",
                            t("Logins", "Logins"),
                            View::Kind(Kind::Login),
                            cx,
                        ))
                        .child(link(
                            "view-notes",
                            "note-01",
                            t("Secure notes", "Veilige notities"),
                            View::Kind(Kind::Note),
                            cx,
                        ))
                        .child(link(
                            "view-cards",
                            "credit-card",
                            t("Cards", "Kaarten"),
                            View::Kind(Kind::Card),
                            cx,
                        ))
                        .child(link("view-bin", "delete-02", t("Bin", "Prullenbak"), View::Bin, cx)),
                )
                .child(div().flex_1())
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(link(
                            "view-security",
                            "security-check",
                            t("Security", "Beveiliging"),
                            View::Security,
                            cx,
                        ))
                        .child(
                            ui::list_link("lock", "square-lock-02", t("Lock vault", "Kluis vergrendelen"), false)
                                .child(ui::kbd("⌘L"))
                                .on_click(cx.listener(|this, _, _, cx| this.lock(cx))),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .pt(px(8.))
                        .pl(px(10.))
                        .border_t_1()
                        .border_color(theme::border())
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(px(12.5))
                                .text_color(theme::muted())
                                .child(self.session.user.email.clone()),
                        )
                        .child(
                            ui::icon_button("sign-out", "logout-01")
                                .tooltip(ui::tip(t("Sign out", "Uitloggen")))
                                .on_click(cx.listener(|this, _, _, cx| this.sign_out(cx))),
                        ),
                ),
        )
    }

    // The list.

    fn view_name(&self) -> &'static str {
        match self.view {
            View::All => t("All items", "Alle items"),
            View::Favorites => t("Favorites", "Favorieten"),
            View::Kind(Kind::Login) => t("Logins", "Logins"),
            View::Kind(Kind::Note) => t("Secure notes", "Veilige notities"),
            View::Kind(Kind::Card) => t("Cards", "Kaarten"),
            View::Bin => t("Bin", "Prullenbak"),
            View::Security => t("Security", "Beveiliging"),
        }
    }

    fn render_list(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let entries = self.visible(cx);
        let searching = !self.query(cx).trim().is_empty();
        let focused = self.search.read(cx).focus_handle(cx).is_focused(window);
        let rows: Vec<AnyElement> = entries
            .iter()
            .enumerate()
            .map(|(index, entry)| {
                let item = entry.item.as_ref();
                let id = entry.id.clone();
                let selected = self.selected.as_deref() == Some(entry.id.as_str()) && self.editor.is_none();
                let subtitle = item.map(vault::subtitle).unwrap_or_default();
                ui::list_row(("item", index), selected)
                    .min_h(px(52.))
                    .gap(px(12.))
                    .child(detail::avatar(item, 32.))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .flex_1()
                            .min_w_0()
                            .child(div().truncate().child(detail::title_of(item)))
                            .when(!subtitle.is_empty(), |el| {
                                el.child(
                                    div()
                                        .truncate()
                                        .text_size(px(12.5))
                                        .font_weight(FontWeight::NORMAL)
                                        .text_color(theme::muted())
                                        .child(subtitle),
                                )
                            }),
                    )
                    .when(item.is_some_and(VaultItem::favorite), |el| {
                        el.child(theme::hi("star").size(px(14.)).text_color(theme::starred()))
                    })
                    .on_click(cx.listener(move |this, _, _, cx| this.select(&id, cx)))
                    .into_any_element()
            })
            .collect();
        let empty = rows.is_empty().then(|| {
            let (title, body) = if searching {
                (t("Nothing found", "Niets gevonden"), "")
            } else if self.view == View::Bin {
                (
                    t("The bin is empty", "De prullenbak is leeg"),
                    t(
                        "Deleted items stay here for 30 days.",
                        "Verwijderde items blijven hier 30 dagen staan.",
                    ),
                )
            } else {
                (
                    t("Nothing here yet", "Nog niets hier"),
                    t(
                        "Add your first login, note or card.",
                        "Voeg je eerste login, notitie of kaart toe.",
                    ),
                )
            };
            div()
                .flex()
                .flex_col()
                .items_center()
                .gap(px(4.))
                .px(px(24.))
                .pt(px(64.))
                .text_center()
                .child(div().font_weight(FontWeight::MEDIUM).child(title))
                .when(!body.is_empty(), |el| {
                    el.child(div().text_size(px(13.)).text_color(theme::muted()).child(body))
                })
        });
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(320.))
            .h_full()
            .border_r_1()
            .border_color(theme::border())
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .px(px(16.))
                    .pt(px(20.))
                    .pb(px(10.))
                    .child(
                        div()
                            .text_size(px(16.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(self.view_name()),
                    )
                    .child(
                        ui::field_shell(focused).child(
                            Input::new(&self.search)
                                .appearance(false)
                                .cleanable(true)
                                .prefix(theme::hi("search-01").text_color(theme::muted())),
                        ),
                    ),
            )
            .child(
                div()
                    .id("items")
                    .flex()
                    .flex_col()
                    .flex_1()
                    .gap(px(2.))
                    .px(px(8.))
                    .pb(px(8.))
                    .overflow_y_scroll()
                    .children(rows)
                    .children(empty),
            )
    }

    fn render_delete(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        self.deleting.as_ref()?;
        Some(ui::modal(
            "delete",
            ui::dialog_panel("delete-panel", window)
                .child(ui::dialog_header(
                    t("Delete this item for good?", "Dit item definitief verwijderen?"),
                    Some(t("It can't be brought back.", "Het kan niet worden teruggehaald.").into()),
                    true,
                ))
                .child(
                    ui::dialog_footer()
                        .child(
                            ui::button("delete-cancel", t("Cancel", "Annuleren"), Variant::Outline).on_click(
                                cx.listener(|this, _, _, cx| {
                                    this.deleting = None;
                                    cx.notify();
                                }),
                            ),
                        )
                        .child(
                            ui::button(
                                "delete-confirm",
                                t("Delete for good", "Definitief verwijderen"),
                                Variant::Destructive,
                            )
                            .on_click(cx.listener(|this, _, window, cx| this.delete_for_good(window, cx))),
                        ),
                ),
        ))
    }

    /// Escape closes the dialog that is open. Answers whether there was one.
    fn close_dialog(&mut self, cx: &mut Context<Self>) -> bool {
        if self.deleting.take().is_some() {
            cx.notify();
            return true;
        }
        if self.security.has_dialog() {
            self.close_renew(cx);
            return true;
        }
        false
    }
}

impl Render for VaultView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let root = div()
            .size_full()
            .relative()
            .flex()
            .bg(theme::background())
            // Any use of the vault puts off locking by itself.
            .on_mouse_move(cx.listener(|this, _, _, _| this.touch()))
            .on_any_mouse_down(cx.listener(|this, _, _, _| this.touch()))
            .on_scroll(cx.listener(|this, _, _, _| this.touch()))
            .capture_key_down(cx.listener(|this, event: &KeyDownEvent, _, cx| {
                this.touch();
                if event.keystroke.key == "escape" && this.close_dialog(cx) {
                    cx.stop_propagation();
                }
            }));
        if let Some(sheet) = &self.sheet {
            return root.child(sheet.clone());
        }
        let body = match self.view {
            View::Security => self.render_security(window, cx).into_any_element(),
            _ => div()
                .flex()
                .flex_1()
                .min_w_0()
                .h_full()
                .child(self.render_list(window, cx))
                .child(div().flex_1().min_w_0().h_full().child(self.render_detail(cx)))
                .into_any_element(),
        };
        root.child(self.render_sidebar(cx))
            .child(body)
            .children(self.render_delete(window, cx))
            .children(self.render_renew(window, cx))
    }
}
