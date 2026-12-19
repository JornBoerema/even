//! The open vault: the sidebar with its views, the list, and beside it one
//! item (detail.rs) or the form that makes or changes one (editor.rs), and the
//! settings over it (settings.rs). The sidebar's vaults are in groups.rs. The port of apps/vault-web/src/app.tsx and
//! its components.
//!
//! The vault's keys and opened items live in this view and nowhere else.
//! Locking emits [`VaultEvent::Locked`]; the shell then drops the view, and
//! with it everything that was open.

mod browser;
mod detail;
mod editor;
mod groups;
mod settings;
mod share;

use std::collections::HashSet;
use std::time::{Duration, SystemTime};

use even_vault_core::items::{Kind, VaultItem};
use even_vault_core::wire::SealedItem;
use gpui_kit::component::button::{Button, ButtonVariants as _};
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::Icon;
use gpui_kit::prelude::*;
use gpui_kit::*;

use self::editor::{EditorEvent, ItemEditor};
use self::groups::{Dragged, Naming};
use self::settings::Settings;
use self::share::Sharing;
use crate::gate::Sheet;
use crate::i18n::t;
use crate::shell::Session;
use crate::ui::{self, Variant};
use crate::vault::{self, Entry, Sort, Vault, View};
use crate::{api, clipboard, theme, updates};

pub enum VaultEvent {
    /// The vault was locked: drop this view and ask for the master password.
    Locked,
    /// The API no longer knows this device: it signs in again with the master password.
    SignedOut,
    /// The person asked to sign out.
    SignOut,
}

impl EventEmitter<VaultEvent> for VaultView {}

/// What a new item can be, in the order the choice shows them.
const KINDS: [Kind; 6] = [
    Kind::Login,
    Kind::Password,
    Kind::Note,
    Kind::Card,
    Kind::Api,
    Kind::Database,
];
/// How many of them stand beside each other in the choice of what to add.
const KINDS_IN_A_ROW: usize = 3;

/// What takes a change to an item back: the toast offers it.
type Undo = fn(&mut VaultView, &str, &mut Window, &mut Context<VaultView>);

pub struct VaultView {
    session: Session,
    vault: Vault,
    view: View,
    /// How the list is ordered and grouped.
    sort: Sort,
    /// The item shown beside the list.
    selected: Option<String>,
    search: Entity<InputState>,
    editor: Option<Entity<ItemEditor>>,
    /// The lines of the shown item whose secret is readable.
    revealed: HashSet<String>,
    /// The item asked to be deleted for good, until that is confirmed.
    deleting: Option<String>,
    /// Choosing what a new item will be: the place in `KINDS` the keys are at.
    adding: Option<usize>,
    /// That choice was made or let go: it is drawn a moment longer while it leaves.
    adding_going: bool,
    /// Holds the keys while that choice is open.
    adding_focus: FocusHandle,
    /// Giving a vault its name, until that is saved or let go.
    naming: Option<Naming>,
    /// Sharing an item by a link, until that is closed.
    sharing: Option<Sharing>,
    settings: Settings,
    /// The emergency sheet, shown over everything until it is read.
    sheet: Option<Entity<Sheet>>,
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
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("Search your vault", "Zoek in je kluis")));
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
        let settings = Settings::new(window, cx);
        let mut view = Self {
            session,
            vault,
            view: View::All,
            sort: vault::sort(),
            selected: None,
            search,
            editor: None,
            revealed: HashSet::new(),
            deleting: None,
            adding: None,
            adding_going: false,
            adding_focus: cx.focus_handle(),
            naming: None,
            sharing: None,
            settings,
            sheet: None,
            last_used: SystemTime::now(),
            locked: false,
            _subscriptions: subscriptions,
            _editor: None,
            _sheet: None,
            _clock: clock,
        };
        // `EVEN_DEMO_VIEW=vault|name|share|shared|share-note|share-card|password|api|database|new-password|new-api|new-database|calendar|calendar-month|settings|appearance|security|about|bin|edit|new|fields|add|generator|item|delete|renew|key|lock` opens the demo vault there, to look at.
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
            Ok("vault") => {
                if let Some(id) = self.vault.groups().first().map(|group| group.id.clone()) {
                    self.show(View::Group(id), cx);
                }
            }
            Ok("name") => self.name_group(None, window, cx),
            Ok("settings") => self.open_settings(window, cx),
            Ok("appearance") => self.open_settings_at(settings::Page::Appearance, window, cx),
            Ok("about") => self.open_settings_at(settings::Page::About, window, cx),
            Ok("security") => self.open_settings_at(settings::Page::Security, window, cx),
            Ok("renew") => {
                self.open_settings_at(settings::Page::Keys, window, cx);
                self.ask_renew(window, cx);
            }
            Ok("key") => {
                let key = "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789-ABCD-EFGH".to_string();
                self.show_sheet(zeroize::Zeroizing::new(key), true, window, cx)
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
            Ok("add") => self.choose_new(window, cx),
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
            Ok("fields") => {
                self.new_item(Kind::Note, window, cx);
                if let Some(editor) = &self.editor {
                    editor.update(cx, |editor, cx| {
                        for kind in even_vault_core::items::FieldKind::ALL {
                            editor.add_field(kind, window, cx);
                        }
                    });
                }
            }
            Ok("item") => self.selected = first,
            Ok(screen @ ("password" | "api" | "database")) => {
                let kind = match screen {
                    "password" => Kind::Password,
                    "api" => Kind::Api,
                    _ => Kind::Database,
                };
                let of_kind = |entry: &&Entry| entry.item.as_ref().is_some_and(|item| item.kind() == kind);
                self.selected = self.visible(cx).into_iter().find(of_kind).map(|entry| entry.id.clone());
            }
            Ok(screen @ ("calendar" | "calendar-month")) => {
                let kind = if screen == "calendar" { Kind::Api } else { Kind::Card };
                self.new_item(kind, window, cx);
                if let Some(editor) = &self.editor {
                    editor.update(cx, |editor, cx| editor.demo_calendar(cx));
                }
            }
            Ok("new-password") => self.new_item(Kind::Password, window, cx),
            Ok("new-api") => self.new_item(Kind::Api, window, cx),
            Ok("new-database") => self.new_item(Kind::Database, window, cx),
            Ok(screen @ ("share" | "shared" | "share-note" | "share-card")) => {
                let kind = match screen {
                    "share-note" => Kind::Note,
                    "share-card" => Kind::Card,
                    _ => Kind::Login,
                };
                let of_kind = |entry: &&Entry| entry.item.as_ref().is_some_and(|item| item.kind() == kind);
                let shared = self.visible(cx).into_iter().find(of_kind).map(|entry| entry.id.clone());
                self.selected = shared.clone();
                if let Some(id) = shared {
                    self.demo_share(&id, screen == "shared", cx);
                }
            }
            _ => {}
        }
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
                    this.leave_lost_group();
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

    /// The entries of the chosen view that answer the search, in the chosen order.
    fn visible(&self, cx: &App) -> Vec<&Entry> {
        let query = self.query(cx);
        let mut entries: Vec<&Entry> = self
            .vault
            .entries
            .iter()
            .filter(|entry| vault::in_view(entry, &self.view) && vault::matches(entry.item.as_ref(), &query))
            .collect();
        entries.sort_by_cached_key(|entry| {
            (
                entry.item.is_none(),
                entry.item.as_ref().map(|item| item.title().to_lowercase()),
                entry.id.clone(),
            )
        });
        if self.sort == Sort::Recent {
            // Stable: items changed at the same moment stay by title.
            entries.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        }
        entries
    }

    fn toggle_sort(&mut self, cx: &mut Context<Self>) {
        self.sort = match self.sort {
            Sort::Recent => Sort::Name,
            Sort::Name => Sort::Recent,
        };
        vault::set_sort(self.sort);
        cx.notify();
    }

    fn count(&self, view: &View) -> usize {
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

    fn select(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.selected.as_deref() != Some(id) {
            self.selected = Some(id.to_string());
            self.revealed.clear();
        }
        self.close_editor();
        cx.notify();
    }

    fn open_editor(&mut self, entry: Option<Entry>, start: VaultItem, window: &mut Window, cx: &mut Context<Self>) {
        let groups = self.vault.groups();
        let groups = groups
            .iter()
            .map(|group| (group.id.clone(), group.title.clone().into()))
            .collect();
        let editor = cx.new(|cx| ItemEditor::new(entry, start, groups, window, cx));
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
                    this.save(entry, (**item).clone(), true, None, window, cx);
                }
            },
        ));
        self.editor = Some(editor);
        self.revealed.clear();
        cx.notify();
    }

    /// Asks what the new item will be: a login, a note or a card.
    pub fn choose_new(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sheet.is_some()
            || self.deleting.is_some()
            || self.naming.is_some()
            || self.sharing.is_some()
            || self.settings.is_renewing()
        {
            return;
        }
        self.close_settings(window, cx);
        self.adding = Some(0);
        self.adding_going = false;
        self.adding_focus.focus(window, cx);
        cx.notify();
    }

    /// Lets the choice of what to add go: it fades, then it is gone.
    fn close_adding(&mut self, cx: &mut Context<Self>) {
        if self.adding.is_none() || self.adding_going {
            return;
        }
        self.adding_going = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(ui::DIALOG_OUT).await;
            let _ = this.update(cx, |this, cx| {
                // Asked for again meanwhile: it stays.
                if this.adding_going {
                    this.adding = None;
                    this.adding_going = false;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    /// Takes a kind from the choice.
    fn pick_new(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        if !self.adding_going {
            self.new_item(kind, window, cx);
        }
    }

    pub fn new_item(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        self.close_adding(cx);
        if self.sheet.is_some() {
            return;
        }
        if self.view == View::Bin {
            self.view = View::All;
        }
        self.selected = None;
        let mut item = VaultItem::blank(kind);
        // Made while looking at a vault: it goes in there.
        if let View::Group(id) = &self.view {
            item.set_group(id);
        }
        self.open_editor(None, item, window, cx);
    }

    fn edit(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(entry) = self.vault.entry(id).cloned() else {
            return;
        };
        let Some(item) = entry.item.clone() else { return };
        self.open_editor(Some(entry), item, window, cx);
    }

    /// Seals an item on this device and sends it. `from_editor`: the form is
    /// open and hears how it went; otherwise a toast does. `said`: what a toast
    /// says when it went well, for a change that doesn't show by itself.
    fn save(
        &mut self,
        entry: Option<Entry>,
        item: VaultItem,
        from_editor: bool,
        said: Option<SharedString>,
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
                    } else if let Some(said) = said {
                        ui::toast(said, window, cx);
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
        self.save(Some(entry), item, false, None, window, cx);
    }

    /// Asks the API for a change to where an item is, then shows it here.
    fn change(
        &mut self,
        id: &str,
        ask: fn(&vault::Remote, &str) -> Result<(), vault::Error>,
        done: fn(&mut Self, &str) -> &'static str,
        undo: Option<Undo>,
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
                    match undo {
                        Some(undo) => {
                            let view = cx.entity().downgrade();
                            let id = id.clone();
                            ui::toast_with(
                                message,
                                t("Undo", "Ongedaan maken"),
                                move |window, cx| {
                                    let _ = view.update(cx, |this, cx| undo(this, &id, window, cx));
                                },
                                cx,
                            );
                        }
                        None => ui::toast(message, window, cx),
                    }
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
            Some(Self::restore),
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
            None,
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
            None,
            window,
            cx,
        );
        cx.notify();
    }

    /// Goes on in the new version. The vault is closed after it, so what is being typed must be kept first.
    pub(super) fn restart_to_update(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.editor.is_some() {
            return ui::toast_error(
                t(
                    "Save or cancel what you are editing first.",
                    "Sla eerst op wat je bewerkt, of annuleer het.",
                ),
                window,
                cx,
            );
        }
        updates::install(cx, crate::shell::update_failed);
    }

    // The sidebar.

    fn render_sidebar(&self, cx: &mut Context<Self>) -> Div {
        let link =
            |id: &'static str, icon: &str, color: Rgba, label: &'static str, view: View, cx: &mut Context<Self>| {
                let row = ui::list_link(id, icon, color, label, self.view == view && self.sheet.is_none());
                row.child(ui::list_count(self.count(&view).to_string()))
                    .on_click(cx.listener(move |this, _, _, cx| this.show(view.clone(), cx)))
            };
        let group = || div().flex().flex_col().flex_none().gap(px(2.));
        // The three everyone has always show; the others once there is one.
        let kinds: Vec<_> = KINDS
            .into_iter()
            .filter(|kind| {
                let view = View::Kind(*kind);
                matches!(kind, Kind::Login | Kind::Note | Kind::Card) || self.view == view || self.count(&view) > 0
            })
            .map(|kind| {
                let id = match kind {
                    Kind::Login => "view-logins",
                    Kind::Note => "view-notes",
                    Kind::Card => "view-cards",
                    Kind::Password => "view-passwords",
                    Kind::Api => "view-api",
                    Kind::Database => "view-databases",
                };
                link(
                    id,
                    detail::kind_icon(kind),
                    detail::kind_color(kind).1,
                    detail::kind_names(kind),
                    View::Kind(kind),
                    cx,
                )
            })
            .collect();
        // With many vaults these scroll; the bin, the settings and the lock stay where they are.
        let places = div()
            .id("places")
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .overflow_y_scroll();
        div().flex_none().h_full().p(px(8.)).child(
            ui::list_sidebar()
                .h_full()
                .gap(px(0.))
                .pt(px(48.))
                .px(px(10.))
                .pb(px(10.))
                .child(div().px(px(8.)).pb(px(14.)).child(ui::brand("Even inloggen")))
                .child(
                    places
                        .child(
                            group()
                                .child(link(
                                    "view-all",
                                    "grid-view",
                                    theme::primary_mark(),
                                    t("All items", "Alle items"),
                                    View::All,
                                    cx,
                                ))
                                .child(link(
                                    "view-favorites",
                                    "star",
                                    theme::starred(),
                                    t("Favorites", "Favorieten"),
                                    View::Favorites,
                                    cx,
                                )),
                        )
                        .child(ui::section_label(t("CATEGORIES", "CATEGORIEËN")))
                        .child(group().children(kinds))
                        .child(self.render_groups(cx)),
                )
                .child(
                    group()
                        .pt(px(8.))
                        .when_some(updates::ready(cx), |el, version| {
                            let installing = updates::status(cx) == updates::Status::Installing;
                            el.child(
                                ui::update_row(version, installing)
                                    .mb(px(6.))
                                    .on_click(cx.listener(|this, _, window, cx| this.restart_to_update(window, cx))),
                            )
                        })
                        .child(link(
                            "view-bin",
                            "delete-02",
                            theme::muted(),
                            t("Bin", "Prullenbak"),
                            View::Bin,
                            cx,
                        ))
                        .child(
                            ui::list_link(
                                "settings",
                                "settings-01",
                                theme::muted(),
                                t("Settings", "Instellingen"),
                                false,
                            )
                            .child(ui::kbd("⌘,"))
                            .on_click(cx.listener(|this, _, window, cx| this.open_settings(window, cx))),
                        )
                        .child(
                            ui::list_link(
                                "lock",
                                "square-lock-02",
                                theme::muted(),
                                t("Lock", "Vergrendelen"),
                                false,
                            )
                            .child(ui::kbd("⌘L"))
                            .on_click(cx.listener(|this, _, _, cx| this.lock(cx))),
                        ),
                ),
        )
    }

    // The bar above the list and the item: looking for one, and making one.

    fn render_top_bar(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let new_item = Button::new("new-item")
            .primary()
            .icon(Icon::default().path("hi/add-01.svg"))
            .label(t("New item", "Nieuw item"))
            .on_click(cx.listener(|this, _, window, cx| this.choose_new(window, cx)));
        let focused = self.search.read(cx).focus_handle(cx).is_focused(window);
        div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(12.))
            .h(px(56.))
            .pl(px(8.))
            .pr(px(16.))
            .border_b_1()
            .border_color(theme::border())
            .child(
                div().flex_1().min_w_0().max_w(px(520.)).child(
                    ui::field_shell(focused).h(px(34.)).child(
                        Input::new(&self.search)
                            .appearance(false)
                            .cleanable(true)
                            .prefix(theme::hi("search-01").text_color(theme::muted())),
                    ),
                ),
            )
            .child(div().flex_1())
            .child(new_item)
    }

    // The list.

    fn view_name(&self) -> SharedString {
        let name = match &self.view {
            View::Group(id) => {
                let group = self.vault.group(id);
                return group.map(|group| group.title.clone()).unwrap_or_default().into();
            }
            View::All => t("All items", "Alle items"),
            View::Favorites => t("Favorites", "Favorieten"),
            View::Kind(kind) => detail::kind_names(*kind),
            View::Bin => t("Bin", "Prullenbak"),
        };
        name.into()
    }

    fn render_list(&self, cx: &mut Context<Self>) -> Div {
        let entries = self.visible(cx);
        let searching = !self.query(cx).trim().is_empty();
        let count = entries.len();
        let mut rows: Vec<AnyElement> = Vec::with_capacity(count * 2);
        let mut group = None;
        for (index, entry) in entries.iter().enumerate() {
            // A word above each month, or each letter: where one group ends and the next starts.
            let name = vault::group_of(entry, self.sort);
            if group.as_ref() != Some(&name) {
                if !name.is_empty() {
                    rows.push(ui::section_label(name.clone()).into_any_element());
                }
                group = Some(name);
            }
            let item = entry.item.as_ref();
            let id = entry.id.clone();
            let selected = self.selected.as_deref() == Some(entry.id.as_str()) && self.editor.is_none();
            let subtitle = item.map(vault::subtitle).unwrap_or_default();
            rows.push(
                div()
                    .id(("item", index))
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(12.))
                    .w_full()
                    .min_h(px(56.))
                    .px(px(10.))
                    .py(px(8.))
                    .rounded(theme::RADIUS)
                    .cursor_pointer()
                    // The chosen item is the one filled row on the screen.
                    .when(selected, |el| {
                        el.bg(theme::primary()).text_color(theme::primary_foreground())
                    })
                    .when(!selected, |el| el.hover(|el| el.bg(theme::muted_bg())))
                    .child(detail::avatar(item, 36.))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .truncate()
                                    .text_size(px(14.5))
                                    .font_weight(FontWeight::MEDIUM)
                                    .child(detail::title_of(item)),
                            )
                            .when(!subtitle.is_empty(), |el| {
                                el.child(
                                    div()
                                        .truncate()
                                        .text_size(px(12.5))
                                        .text_color(if selected {
                                            theme::with_alpha(theme::primary_foreground(), 0.8)
                                        } else {
                                            theme::muted()
                                        })
                                        .child(subtitle),
                                )
                            }),
                    )
                    .when(item.is_some_and(VaultItem::favorite), |el| {
                        el.child(theme::hi("star").size(px(14.)).text_color(if selected {
                            theme::primary_foreground()
                        } else {
                            theme::starred()
                        }))
                    })
                    // On to a vault in the sidebar; what is in the bin or can't be opened stays where it is.
                    .when(item.is_some() && entry.deleted_at.is_none(), |el| {
                        let dragged = Dragged {
                            id: id.clone(),
                            title: detail::title_of(item),
                        };
                        el.on_drag(dragged, |dragged, _, _, cx| cx.new(|_| dragged.clone()))
                    })
                    .on_click(cx.listener(move |this, _, _, cx| this.select(&id, cx)))
                    .into_any_element(),
            );
        }
        let empty = (count == 0).then(|| {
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
            } else if matches!(self.view, View::Group(_)) {
                (
                    t("This vault is empty", "Deze kluis is leeg"),
                    t(
                        "Drag items here, or choose this vault when you edit one.",
                        "Sleep items hierheen, of kies deze kluis bij het bewerken.",
                    ),
                )
            } else {
                (
                    t("Nothing here yet", "Nog niets hier"),
                    t("Add your first item.", "Voeg je eerste item toe."),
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
        let (sort_icon, sort_tip) = match self.sort {
            Sort::Recent => (
                "clock-01",
                t(
                    "Last changed first. Click to sort by name.",
                    "Laatst gewijzigd eerst. Klik om op naam te sorteren.",
                ),
            ),
            Sort::Name => (
                "sorting-az-01",
                t(
                    "By name. Click to sort by last changed.",
                    "Op naam. Klik om op laatst gewijzigd te sorteren.",
                ),
            ),
        };
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(332.))
            .h_full()
            .border_r_1()
            .border_color(theme::border())
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(8.))
                    .pl(px(18.))
                    .pr(px(10.))
                    .pt(px(14.))
                    .pb(px(2.))
                    .child(
                        div()
                            .truncate()
                            .text_size(px(16.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(self.view_name()),
                    )
                    .child(
                        div()
                            .flex_1()
                            .text_size(px(13.))
                            .text_color(theme::faint())
                            .child(count.to_string()),
                    )
                    .children(self.group_actions(cx))
                    .child(
                        ui::icon_button("sort", sort_icon)
                            .tooltip(ui::tip(sort_tip))
                            .on_click(cx.listener(|this, _, _, cx| this.toggle_sort(cx))),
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

    /// The choice of what to add: a tile per kind. The arrows move, Enter
    /// takes the one they are at, a click takes its own.
    fn render_adding(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let at = self.adding?;
        let tiles = KINDS.iter().enumerate().map(|(place, &kind)| {
            let about = match kind {
                Kind::Login => t(
                    "A username, a password and a website",
                    "Een gebruikersnaam, wachtwoord en website",
                ),
                Kind::Password => t("Only a password", "Alleen een wachtwoord"),
                Kind::Note => t("Text only you can read", "Tekst die alleen jij kunt lezen"),
                Kind::Card => t("A bank card or credit card", "Een bankpas of creditcard"),
                Kind::Api => t("A key and its address", "Een sleutel en het adres"),
                Kind::Database => t("A server and how to get in", "Een server en hoe je erin komt"),
            };
            let (fill, sign) = theme::tile(detail::kind_color(kind).0);
            div()
                .id(("add-kind", place))
                .flex_1()
                .min_w_0()
                .h(px(148.))
                .p(px(16.))
                .flex()
                .flex_col()
                .gap(px(14.))
                .rounded(px(12.))
                .border_1()
                .border_color(if place == at { theme::primary() } else { theme::border() })
                .when(place == at, |el| el.bg(theme::accent()))
                .cursor_pointer()
                .child(
                    div()
                        .flex()
                        .flex_none()
                        .items_center()
                        .justify_center()
                        .size(px(44.))
                        .rounded(px(11.))
                        .bg(fill)
                        .child(theme::hi(detail::kind_icon(kind)).size(px(22.)).text_color(sign)),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(3.))
                        .child(
                            div()
                                .text_size(px(15.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(detail::kind_name(kind)),
                        )
                        .child(
                            div()
                                .text_size(px(12.))
                                .line_height(px(16.))
                                .text_color(theme::muted())
                                .child(about),
                        ),
                )
                .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                    if *hovered && !this.adding_going && this.adding.is_some() && this.adding != Some(place) {
                        this.adding = Some(place);
                        cx.notify();
                    }
                }))
                .on_click(cx.listener(move |this, _, window, cx| this.pick_new(kind, window, cx)))
        });
        let mut tiles: Vec<_> = tiles.collect();
        let mut rows = Vec::new();
        while !tiles.is_empty() {
            let row = tiles.drain(..KINDS_IN_A_ROW.min(tiles.len()));
            rows.push(div().flex().gap(px(10.)).children(row));
        }
        let width = (window.viewport_size().width - px(32.)).min(px(600.));
        let panel = ui::dialog_panel("add-panel", window)
            .w(width)
            .gap(px(22.))
            .track_focus(&self.adding_focus)
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                let Some(at) = this.adding.filter(|_| !this.adding_going) else {
                    return;
                };
                match event.keystroke.key.as_str() {
                    "down" => this.adding = Some((at + KINDS_IN_A_ROW) % KINDS.len()),
                    "up" => this.adding = Some((at + KINDS.len() - KINDS_IN_A_ROW) % KINDS.len()),
                    "right" | "tab" if !event.keystroke.modifiers.shift => {
                        this.adding = Some((at + 1) % KINDS.len());
                    }
                    "left" | "tab" => this.adding = Some((at + KINDS.len() - 1) % KINDS.len()),
                    "enter" | "space" => this.pick_new(KINDS[at], window, cx),
                    _ => return,
                }
                cx.stop_propagation();
                cx.notify();
            }))
            .child(
                div()
                    .pt(px(10.))
                    .text_center()
                    .text_size(px(20.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(t("What would you like to add?", "Wat wil je toevoegen?")),
            )
            .child(div().flex().flex_col().gap(px(10.)).children(rows))
            .child(div().absolute().top(px(12.)).right(px(12.)).child(
                ui::icon_button("add-close", "cancel-01").on_click(cx.listener(|this, _, _, cx| this.close_adding(cx))),
            ));
        // A click beside the choice lets it go.
        Some(
            ui::modal_moving("add", panel, self.adding_going)
                .on_click(cx.listener(|this, _, _, cx| this.close_adding(cx))),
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
    fn close_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.deleting.take().is_some() {
            cx.notify();
            return true;
        }
        if self.close_share(cx) {
            return true;
        }
        if self.close_naming(cx) {
            return true;
        }
        if self.adding.is_some() {
            self.close_adding(cx);
            return true;
        }
        if self.settings.is_renewing() {
            self.close_renew(window, cx);
            return true;
        }
        if self.settings.is_open() {
            self.close_settings(window, cx);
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
            .capture_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                this.touch();
                if event.keystroke.key == "escape" && this.close_dialog(window, cx) {
                    cx.stop_propagation();
                }
            }));
        if let Some(sheet) = &self.sheet {
            return root.child(sheet.clone());
        }
        let body = div()
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .h_full()
            .child(self.render_top_bar(window, cx))
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .child(self.render_list(cx))
                    .child(div().flex_1().min_w_0().h_full().child(self.render_detail(cx))),
            );
        root.child(self.render_sidebar(cx))
            .child(body)
            .children(self.render_delete(window, cx))
            .children(self.render_naming(window, cx))
            .children(self.render_share(window, cx))
            .children(self.render_settings(window, cx))
            .children(self.render_renew(window, cx))
            .children(self.render_adding(window, cx))
    }
}
