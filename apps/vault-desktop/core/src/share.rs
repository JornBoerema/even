//! An item shared by a link: https://…/share/<id>#<secret>. What is shared is
//! a copy, sealed under a key made from the secret. The secret is the part
//! after the #, which a browser never sends along: the API keeps the sealed
//! copy and can't open it.
//!
//!   secret (random) ──HKDF──▶ key       (opens the copy)
//!                         └─▶ auth key  (proves to the API that someone has the whole link)
//!
//! The same as packages/vault-core/src/share.ts, which the page that opens
//! the links uses.

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::bytes::{from_base64url, random_bytes, to_base64url, Key};
use crate::items::{open_json, seal_json, Api, Card, Database, ItemError, Login, Note, Password, VaultItem};
use crate::keys::branch;

pub struct ShareKeys {
    pub key: Key,
    pub auth_key: Key,
}

pub fn new_share_secret() -> Key {
    Zeroizing::new(random_bytes())
}

pub fn derive_from_share(secret: &Key) -> ShareKeys {
    ShareKeys {
        key: branch(secret.as_slice(), "share-key"),
        auth_key: branch(secret.as_slice(), "share-auth"),
    }
}

/// The link to give away. `site` is the web app, without a slash at its end.
pub fn share_link(site: &str, id: &str, secret: &Key) -> Zeroizing<String> {
    let secret = Zeroizing::new(to_base64url(secret.as_slice()));
    Zeroizing::new(format!("{site}/share/{id}#{}", secret.as_str()))
}

/// The id and the secret of a link.
pub fn read_share_link(link: &str) -> Option<(String, Key)> {
    let (address, secret) = link.split_once('#')?;
    let id = address.rsplit_once("/share/")?.1.to_string();
    let bytes = Zeroizing::new(from_base64url(secret)?);
    let secret: [u8; 32] = bytes.as_slice().try_into().ok()?;
    Some((id, Zeroizing::new(secret)))
}

/// What goes along with an item only when that is chosen. The rest always does.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Along {
    /// The two-factor secret: whoever has it makes codes from then on.
    pub totp: bool,
    /// The notes and the fields of the person's own making. Of a secure note they
    /// are the thing itself: there they always go along.
    pub notes: bool,
    /// The PIN of a card.
    pub pin: bool,
}

/// The copy to share. Never in it: passkeys, earlier passwords, and where the
/// person keeps the item.
pub fn shared_copy(item: &VaultItem, along: Along) -> VaultItem {
    match item {
        VaultItem::Login(login) => {
            let mut copy = Login::default();
            copy.title = login.title.clone();
            copy.username = login.username.clone();
            copy.password = login.password.clone();
            copy.urls = login.urls.clone();
            // Only which service it is, and whose account: nothing that opens one.
            copy.sign_ins = login.sign_ins.clone();
            if along.totp {
                copy.totp = login.totp.clone();
            }
            if along.notes {
                copy.notes = login.notes.clone();
                copy.fields = login.fields.clone();
            }
            VaultItem::Login(copy)
        }
        VaultItem::Note(note) => {
            let mut copy = Note::default();
            copy.title = note.title.clone();
            copy.notes = note.notes.clone();
            copy.fields = note.fields.clone();
            VaultItem::Note(copy)
        }
        VaultItem::Card(card) => {
            let mut copy = Card::default();
            copy.title = card.title.clone();
            copy.holder = card.holder.clone();
            copy.number = card.number.clone();
            copy.expiry = card.expiry.clone();
            copy.code = card.code.clone();
            if along.pin {
                copy.pin = card.pin.clone();
            }
            if along.notes {
                copy.notes = card.notes.clone();
                copy.fields = card.fields.clone();
            }
            VaultItem::Card(copy)
        }
        VaultItem::Password(password) => {
            let mut copy = Password::default();
            copy.title = password.title.clone();
            copy.password = password.password.clone();
            copy.url = password.url.clone();
            if along.notes {
                copy.notes = password.notes.clone();
                copy.fields = password.fields.clone();
            }
            VaultItem::Password(copy)
        }
        VaultItem::Api(api) => {
            let mut copy = Api::default();
            copy.title = api.title.clone();
            copy.username = api.username.clone();
            copy.key = api.key.clone();
            copy.url = api.url.clone();
            copy.expires = api.expires.clone();
            if along.notes {
                copy.notes = api.notes.clone();
                copy.fields = api.fields.clone();
            }
            VaultItem::Api(copy)
        }
        VaultItem::Database(database) => {
            let mut copy = Database::default();
            copy.title = database.title.clone();
            copy.engine = database.engine.clone();
            copy.server = database.server.clone();
            copy.port = database.port.clone();
            copy.database = database.database.clone();
            copy.username = database.username.clone();
            copy.password = database.password.clone();
            copy.options = database.options.clone();
            if along.notes {
                copy.notes = database.notes.clone();
                copy.fields = database.fields.clone();
            }
            VaultItem::Database(copy)
        }
    }
}

fn context(id: &str) -> String {
    format!("share/{id}")
}

pub fn seal_share(key: &Key, id: &str, item: &VaultItem) -> Result<String, ItemError> {
    if !item.within_limits() {
        return Err(ItemError::Shape);
    }
    seal_json(key, &context(id), item)
}

pub fn open_share(key: &Key, id: &str, sealed: &str) -> Result<VaultItem, ItemError> {
    open_json(key, &context(id), sealed)
}

/// Which item a link is a copy of: for who shared it, sealed under the vault's key.
#[derive(Serialize, Deserialize)]
struct About {
    item: String,
}

fn about_context(vault_id: &str, id: &str) -> String {
    format!("share-about/{vault_id}/{id}")
}

pub fn seal_about(vault_key: &Key, vault_id: &str, id: &str, item_id: &str) -> Result<String, ItemError> {
    let about = About {
        item: item_id.to_string(),
    };
    seal_json(vault_key, &about_context(vault_id, id), &about)
}

/// The id of the item.
pub fn open_about(vault_key: &Key, vault_id: &str, id: &str, sealed: &str) -> Result<String, ItemError> {
    let about: About = open_json(vault_key, &about_context(vault_id, id), sealed)?;
    Ok(about.item)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::items::{Field, Passkey, PastPassword};

    fn login() -> VaultItem {
        let mut login = Login::default();
        login.title = "GitHub".into();
        login.username = "sam@example.nl".into();
        login.password = "the password".into();
        login.urls = vec!["https://github.com".into()];
        login.totp = "JBSWY3DPEHPK3PXP".into();
        login.notes = "the notes".into();
        login.fields = vec![Field {
            label: "PIN".into(),
            value: "0000".into(),
            hidden: true,
            kind: "password".into(),
        }];
        login.favorite = true;
        login.group = "a group".into();
        login.passkeys = vec![Passkey::default()];
        login.history = vec![PastPassword {
            password: "the one before".into(),
            until: String::new(),
        }];
        VaultItem::Login(login)
    }

    #[test]
    fn a_link_opens_its_own_copy_and_no_other() {
        let secret = new_share_secret();
        let item = shared_copy(&login(), Along::default());
        let sealed = seal_share(&derive_from_share(&secret).key, "one", &item).unwrap();
        let link = share_link("https://example.nl", "one", &secret);
        let (id, read) = read_share_link(&link).unwrap();
        assert_eq!((id.as_str(), &read), ("one", &secret));
        let keys = derive_from_share(&read);
        assert_eq!(open_share(&keys.key, "one", &sealed).unwrap(), item);
        assert!(open_share(&keys.key, "two", &sealed).is_err());
        // What proves the link to the API opens nothing.
        assert!(open_share(&keys.auth_key, "one", &sealed).is_err());
        assert!(open_share(&derive_from_share(&new_share_secret()).key, "one", &sealed).is_err());
        assert!(read_share_link(&link[..link.len() - 1]).is_none());
    }

    #[test]
    fn only_what_was_chosen_goes_along() {
        let plain = match shared_copy(&login(), Along::default()) {
            VaultItem::Login(login) => login,
            _ => unreachable!(),
        };
        assert_eq!((plain.password.as_str(), plain.urls.len()), ("the password", 1));
        assert!(plain.totp.is_empty() && plain.notes.is_empty() && plain.fields.is_empty());
        let all = match shared_copy(
            &login(),
            Along {
                totp: true,
                notes: true,
                pin: true,
            },
        ) {
            VaultItem::Login(login) => login,
            _ => unreachable!(),
        };
        assert!(!all.totp.is_empty() && !all.notes.is_empty() && all.fields.len() == 1);
        for copy in [plain, all] {
            assert!(copy.passkeys.is_empty() && copy.history.is_empty());
            assert!(copy.group.is_empty() && !copy.favorite);
        }
    }

    #[test]
    fn a_database_goes_with_what_opens_it_and_without_its_place() {
        let mut database = Database::default();
        database.server = "db.example.nl".into();
        database.password = "the password".into();
        database.notes = "the notes".into();
        database.group = "a group".into();
        let VaultItem::Database(copy) = shared_copy(&VaultItem::Database(database), Along::default()) else {
            unreachable!()
        };
        assert_eq!(
            (copy.server.as_str(), copy.password.as_str()),
            ("db.example.nl", "the password")
        );
        assert!(copy.notes.is_empty() && copy.group.is_empty());
        let mut password = Password::default();
        password.history = vec![PastPassword {
            password: "the one before".into(),
            until: String::new(),
        }];
        let copy = shared_copy(&VaultItem::Password(password), Along::default());
        assert!(matches!(copy, VaultItem::Password(copy) if copy.history.is_empty()));
    }

    #[test]
    fn a_note_goes_whole_and_a_card_without_its_pin() {
        let mut note = Note::default();
        note.title = "Wifi".into();
        note.notes = "the text".into();
        note.group = "a group".into();
        let copy = shared_copy(&VaultItem::Note(note), Along::default());
        assert_eq!((copy.title(), copy.notes(), copy.group()), ("Wifi", "the text", ""));

        let mut card = Card::default();
        card.number = "4111 1111 1111 1111".into();
        card.code = "123".into();
        card.pin = "0000".into();
        card.notes = "the notes".into();
        let card = VaultItem::Card(card);
        let pins = [
            Along::default(),
            Along {
                pin: true,
                ..Along::default()
            },
        ]
        .map(|along| {
            let VaultItem::Card(copy) = shared_copy(&card, along) else {
                unreachable!()
            };
            assert_eq!((copy.code.as_str(), copy.notes.as_str()), ("123", ""));
            copy.pin.clone()
        });
        assert_eq!(pins, ["", "0000"]);
    }

    #[test]
    fn about_says_which_item_only_to_the_vault() {
        let key = new_share_secret();
        let sealed = seal_about(&key, "vault", "share", "item").unwrap();
        assert_eq!(open_about(&key, "vault", "share", &sealed).unwrap(), "item");
        assert!(open_about(&key, "vault", "other", &sealed).is_err());
    }
}
