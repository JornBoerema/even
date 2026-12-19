//! What the browser extension asks of the open vault: its items, opened, and
//! to save one. How the question gets here is in src/browser.rs; this is the
//! window's answer. The extension holds no keys: sealing stays here.

use even_vault_core::browser::{Ask, Entry as Sent, Page};
use even_vault_core::items::{Login, Passkey, VaultItem, MAX_PASSKEYS};
use even_vault_core::passkey::{self, CreateRequest, GetRequest, PasskeyError};
use gpui_kit::*;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::VaultView;
use crate::api;
use crate::browser::{self, Reply};
use crate::vault::{self, Entry};

fn sent(entry: &Entry) -> Sent<'_> {
    Sent::new(
        &entry.id,
        &entry.vault_id,
        entry.revision,
        &entry.updated_at,
        entry.item.as_ref(),
    )
}

/// What the extension saves, with what only the app decides: the group the item
/// is in, and its passkeys. The extension never had their private keys, so it can
/// neither change nor add one this way. `None` when a login with passkeys would
/// become something else.
fn with_own_parts(mut item: VaultItem, kept: Option<&VaultItem>) -> Option<VaultItem> {
    item.set_group(kept.map_or("", VaultItem::group));
    let passkeys = match kept {
        Some(VaultItem::Login(login)) => login.passkeys.clone(),
        _ => Vec::new(),
    };
    match &mut item {
        VaultItem::Login(login) => login.passkeys = passkeys,
        _ if !passkeys.is_empty() => return None,
        _ => {}
    }
    Some(item)
}

/// The login a passkey goes in, with the passkey: `kept`, or a new one for the
/// site. One the site made for the same account before is replaced: it keeps one
/// per account. `None` when there is no room, or the item is no login.
fn with_passkey(kept: Option<VaultItem>, request: &CreateRequest, passkey: Passkey) -> Option<VaultItem> {
    let mut item = kept.unwrap_or_else(|| {
        let mut login = Login::default();
        let name = request.rp_name.trim();
        login.title = if name.is_empty() { &request.rp_id } else { name }
            .chars()
            .take(200)
            .collect();
        login.username = passkey.user_name.clone();
        login.urls = vec![request.rp_id.clone()];
        VaultItem::Login(login)
    });
    let VaultItem::Login(login) = &mut item else {
        return None;
    };
    login
        .passkeys
        .retain(|kept| kept.rp_id != passkey.rp_id || kept.user_handle != passkey.user_handle);
    if login.passkeys.len() >= MAX_PASSKEYS {
        return None;
    }
    login.passkeys.insert(0, passkey);
    Some(item)
}

/// Why a passkey was refused, as the extension reads it.
fn refused(error: PasskeyError) -> &'static str {
    match error {
        PasskeyError::OtherSite => "other-site",
        PasskeyError::Malformed | PasskeyError::Key => "failed",
    }
}

impl VaultView {
    /// How the vault is, as every answer to the extension says it: open,
    /// whose it is, and a stamp that changes when its items do.
    pub fn browser_about(&self) -> Value {
        let mut about = browser::about("open");
        about["user"] = json!({ "id": self.session.user.id, "email": self.session.user.email });
        about["stamp"] = Value::String(self.stamp());
        about
    }

    /// The extension is being used: that counts as using the vault.
    pub fn used_in_browser(&mut self) {
        self.touch();
    }

    /// What the extension gets: everything that is not in the bin, in an order that holds between pages.
    fn sendable(&self) -> Vec<&Entry> {
        let mut entries: Vec<&Entry> = self
            .vault
            .entries
            .iter()
            .filter(|entry| entry.deleted_at.is_none())
            .collect();
        entries.sort_by(|a, b| a.id.cmp(&b.id));
        entries
    }

    /// Says nothing of the items but whether they are still the ones the extension has (FNV-1a).
    fn stamp(&self) -> String {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        let mut take = |bytes: &[u8]| {
            for byte in bytes {
                hash ^= u64::from(*byte);
                hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
            }
        };
        for entry in self.sendable() {
            take(entry.id.as_bytes());
            take(&entry.revision.to_le_bytes());
            take(&[0xff]);
        }
        format!("{hash:016x}")
    }

    /// Reading the items is not using the vault (the extension looks now and
    /// then by itself, and would keep it from ever locking); saving is.
    pub fn answer_browser(&mut self, ask: Ask, reply: Reply, window: &mut Window, cx: &mut Context<Self>) {
        match ask {
            // Another device may have changed them: read again first, as the window does when it comes back.
            Ask::Items { after: 0, fresh: true } => {
                let remote = self.session.remote.clone();
                let task = cx.background_executor().spawn(async move { vault::items(&remote) });
                cx.spawn_in(window, async move |this, cx| {
                    let result = task.await;
                    let _ = this.update_in(cx, |this, _, cx| {
                        match result {
                            Ok(items) => {
                                this.vault.replace_all(items);
                                this.leave_lost_group();
                                cx.notify();
                            }
                            // Offline: what is open stays as it is, and is what the extension gets.
                            Err(vault::Error::Api(api::Error::Unreachable)) => {}
                            Err(error @ (vault::Error::Locked | vault::Error::Api(api::Error::SignedOut))) => {
                                this.failed_quietly(error, cx);
                                return reply.refuse(browser::about("locked"));
                            }
                            Err(_) => {}
                        }
                        this.send_page(0, reply);
                    });
                })
                .detach();
            }
            Ask::Items { after, .. } => self.send_page(after, reply),
            Ask::Save { id, item } => {
                self.touch();
                let kept = match self.kept(id.as_deref()) {
                    Ok(kept) => kept,
                    Err(()) => return self.failed_save(reply, "failed"),
                };
                let own = with_own_parts(*item, kept.as_ref().and_then(|entry| entry.item.as_ref()));
                let Some(item) = own else {
                    return self.failed_save(reply, "failed");
                };
                self.save_from_browser(kept, item, None, reply, window, cx);
            }
            Ask::PasskeyCreate { item, request } => {
                self.touch();
                self.create_passkey(item, request, reply, window, cx);
            }
            Ask::PasskeyGet { item, request } => {
                self.touch();
                self.use_passkey(&item, &request, reply);
            }
        }
    }

    /// As many items as fit in one answer, from the place `after`.
    fn send_page(&self, after: usize, reply: Reply) {
        if self.locked {
            return reply.refuse(browser::about("locked"));
        }
        let mut entries = Vec::new();
        let mut size = 0;
        let mut next = None;
        for (place, entry) in self.sendable().into_iter().enumerate().skip(after) {
            let entry = sent(entry);
            // Measured as it will be sent; the copy holds secrets and is wiped.
            let length = serde_json::to_vec(&entry).map_or(0, |bytes| Zeroizing::new(bytes).len());
            if !entries.is_empty() && size + length > browser::PAGE_BYTES {
                next = Some(place);
                break;
            }
            size += length;
            entries.push(entry);
        }
        reply.send(self.browser_about(), &Page { entries, next });
    }

    fn failed_save(&self, reply: Reply, why: &str) {
        reply.send(self.browser_about(), &json!({ "error": why }));
    }

    /// The item a question names; a change to one that is gone, or in the bin, is not a new item.
    fn kept(&self, id: Option<&str>) -> Result<Option<Entry>, ()> {
        let Some(id) = id else {
            return Ok(None);
        };
        let entry = self.vault.entry(id).filter(|entry| entry.deleted_at.is_none());
        entry.cloned().map(Some).ok_or(())
    }

    /// Makes a passkey, saves it with its login, and only then tells the site about it.
    fn create_passkey(
        &mut self,
        id: Option<String>,
        request: CreateRequest,
        reply: Reply,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Ok(kept) = self.kept(id.as_deref()) else {
            return self.failed_save(reply, "failed");
        };
        // One that can't be opened can't be added to.
        if kept.as_ref().is_some_and(|entry| entry.item.is_none()) {
            return self.failed_save(reply, "failed");
        }
        let (passkey, created) = match passkey::create(&request, &vault::now_iso()) {
            Ok(made) => made,
            Err(error) => return self.failed_save(reply, refused(error)),
        };
        let Some(item) = with_passkey(kept.as_ref().and_then(|entry| entry.item.clone()), &request, passkey) else {
            return self.failed_save(reply, "too-long");
        };
        self.save_from_browser(kept, item, Some(json!(created)), reply, window, cx);
    }

    /// Signs in with a passkey: the key stays here, the site gets a signature.
    fn use_passkey(&self, id: &str, request: &GetRequest, reply: Reply) {
        let Ok(Some(Entry {
            item: Some(VaultItem::Login(login)),
            ..
        })) = self.kept(Some(id))
        else {
            return self.failed_save(reply, "failed");
        };
        let passkey = login
            .passkeys
            .iter()
            .find(|passkey| passkey.credential_id == request.credential_id);
        let Some(passkey) = passkey else {
            return self.failed_save(reply, "failed");
        };
        match passkey::sign(passkey, request) {
            Ok(signed) => reply.send(self.browser_about(), &json!({ "passkey": signed })),
            Err(error) => self.failed_save(reply, refused(error)),
        }
    }

    /// Seals what the extension wants saved, here, and sends it as the editor's
    /// own would be. `created`: what a site gets once its new passkey is kept.
    fn save_from_browser(
        &mut self,
        entry: Option<Entry>,
        item: VaultItem,
        created: Option<Value>,
        reply: Reply,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let pending = match self.vault.prepare(entry.as_ref(), &item) {
            Ok(pending) => pending,
            Err(vault::Error::TooLong) => return self.failed_save(reply, "too-long"),
            Err(_) => return self.failed_save(reply, "failed"),
        };
        let remote = self.session.remote.clone();
        let task = cx
            .background_executor()
            .spawn(async move { vault::save(&remote, &pending) });
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |this, _, cx| match result {
                Ok(sealed) => {
                    let id = this.vault.accept(sealed);
                    cx.notify();
                    match this.vault.entry(&id) {
                        Some(entry) => {
                            let mut answer = json!({ "entry": sent(entry) });
                            if let Some(created) = created {
                                answer["passkey"] = created;
                            }
                            reply.send(this.browser_about(), &answer)
                        }
                        None => this.failed_save(reply, "failed"),
                    }
                }
                // Another device was first: its version is the one kept, here and there.
                Err((vault::Error::Conflict, newer)) => {
                    if let Some(newer) = newer {
                        this.vault.accept(newer);
                        cx.notify();
                    }
                    this.failed_save(reply, "conflict")
                }
                Err((error @ (vault::Error::Locked | vault::Error::Api(api::Error::SignedOut)), _)) => {
                    this.failed_quietly(error, cx);
                    reply.refuse(browser::about("locked"))
                }
                Err(_) => this.failed_save(reply, "failed"),
            });
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    // Named one by one: `use super::*` would bring in GPUI's own `test` macro over Rust's.
    use super::{with_own_parts, with_passkey, CreateRequest, Login, Passkey, VaultItem, MAX_PASSKEYS};

    fn passkey(handle: &str, key: &str) -> Passkey {
        let mut passkey = Passkey::default();
        passkey.rp_id = "example.com".into();
        passkey.user_handle = handle.into();
        passkey.user_name = "sam@example.nl".into();
        passkey.private_key = key.into();
        passkey
    }

    fn request(name: &str) -> CreateRequest {
        serde_json::from_value(serde_json::json!({
            "origin": "https://example.com", "rpId": "example.com", "rpName": name, "userId": "YQ", "challenge": "YQ",
        }))
        .unwrap()
    }

    fn keys(item: &VaultItem) -> Vec<&str> {
        match item {
            VaultItem::Login(login) => login
                .passkeys
                .iter()
                .map(|passkey| passkey.private_key.as_str())
                .collect(),
            _ => Vec::new(),
        }
    }

    #[test]
    fn the_extension_cannot_touch_passkeys() {
        let mut kept = Login::default();
        kept.passkeys = vec![passkey("a", "kept")];
        kept.group = "work".into();
        let kept = VaultItem::Login(kept);
        let mut change = Login::default();
        change.title = "Changed".into();
        change.passkeys = vec![passkey("a", ""), passkey("b", "planted")];
        let change = VaultItem::Login(change);
        let saved = with_own_parts(change.clone(), Some(&kept)).unwrap();
        assert_eq!(keys(&saved), ["kept"]);
        assert_eq!(saved.title(), "Changed");
        assert_eq!(saved.group(), "work");
        assert!(keys(&with_own_parts(change, None).unwrap()).is_empty());
        let note = VaultItem::blank(even_vault_core::items::Kind::Note);
        assert!(with_own_parts(note.clone(), Some(&kept)).is_none());
        assert!(with_own_parts(note, None).is_some());
    }

    #[test]
    fn a_passkey_goes_in_a_login_once_per_account() {
        let made = with_passkey(None, &request(" Example "), passkey("a", "1")).unwrap();
        let VaultItem::Login(login) = &made else {
            panic!("a login")
        };
        assert_eq!(
            (login.title.as_str(), login.username.as_str()),
            ("Example", "sam@example.nl")
        );
        assert_eq!(login.urls, ["example.com"]);
        assert_eq!(
            with_passkey(None, &request(""), passkey("a", "1")).unwrap().title(),
            "example.com"
        );
        let both = with_passkey(Some(made), &request("x"), passkey("b", "2")).unwrap();
        assert_eq!(keys(&both), ["2", "1"]);
        let again = with_passkey(Some(both), &request("x"), passkey("a", "3")).unwrap();
        assert_eq!(keys(&again), ["3", "2"]);
        let mut full = Login::default();
        full.passkeys = (0..MAX_PASSKEYS)
            .map(|index| passkey(&index.to_string(), "k"))
            .collect();
        assert!(with_passkey(Some(VaultItem::Login(full)), &request("x"), passkey("new", "k")).is_none());
        let card = VaultItem::blank(even_vault_core::items::Kind::Card);
        assert!(with_passkey(Some(card), &request("x"), passkey("a", "k")).is_none());
    }
}
