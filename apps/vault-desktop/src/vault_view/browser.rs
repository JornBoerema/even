//! What the browser extension asks of the open vault: its items, opened, and
//! to save one. How the question gets here is in src/browser.rs; this is the
//! window's answer. The extension holds no keys: sealing stays here.

use even_vault_core::browser::{Ask, Entry as Sent, Page};
use even_vault_core::items::VaultItem;
use gpui_kit::*;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::VaultView;
use crate::api;
use crate::browser::{self, Reply};
use crate::vault::{self, Entry};

fn sent(entry: &Entry) -> Sent<'_> {
    Sent {
        id: &entry.id,
        vault_id: &entry.vault_id,
        revision: entry.revision,
        updated_at: &entry.updated_at,
        item: entry.item.as_ref(),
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
                self.save_from_browser(id, *item, reply, window, cx);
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

    /// Seals what the extension wants saved, here, and sends it as the editor's own would be.
    fn save_from_browser(
        &mut self,
        id: Option<String>,
        item: VaultItem,
        reply: Reply,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let failed = |this: &Self, reply: Reply, why: &str| reply.send(this.browser_about(), &json!({ "error": why }));
        let entry = match &id {
            None => None,
            // A change to an item that is gone, or in the bin, is not a new item.
            Some(id) => match self.vault.entry(id).filter(|entry| entry.deleted_at.is_none()) {
                Some(entry) => Some(entry.clone()),
                None => return failed(self, reply, "failed"),
            },
        };
        let pending = match self.vault.prepare(entry.as_ref(), &item) {
            Ok(pending) => pending,
            Err(vault::Error::TooLong) => return failed(self, reply, "too-long"),
            Err(_) => return failed(self, reply, "failed"),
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
                        Some(entry) => reply.send(this.browser_about(), &json!({ "entry": sent(entry) })),
                        None => failed(this, reply, "failed"),
                    }
                }
                // Another device was first: its version is the one kept, here and there.
                Err((vault::Error::Conflict, newer)) => {
                    if let Some(newer) = newer {
                        this.vault.accept(newer);
                        cx.notify();
                    }
                    failed(this, reply, "conflict")
                }
                Err((error @ (vault::Error::Locked | vault::Error::Api(api::Error::SignedOut)), _)) => {
                    this.failed_quietly(error, cx);
                    reply.refuse(browser::about("locked"))
                }
                Err(_) => failed(this, reply, "failed"),
            });
        })
        .detach();
    }
}
