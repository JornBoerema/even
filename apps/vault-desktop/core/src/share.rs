//! A login shared by a link: https://…/share/<id>#<secret>. What is shared is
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
use crate::items::{open_json, seal_json, ItemError, Login, VaultItem};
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

/// What goes along with a login that is shared. The rest always does: its name,
/// user name, password and web addresses.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Along {
    /// The two-factor secret: whoever has it makes codes from then on.
    pub totp: bool,
    /// The notes and the fields of the person's own making.
    pub notes: bool,
}

/// The copy to share. Never in it: passkeys, earlier passwords, and where the
/// person keeps the login.
pub fn shared_copy(login: &Login, along: Along) -> VaultItem {
    let mut copy = Login::default();
    copy.title = login.title.clone();
    copy.username = login.username.clone();
    copy.password = login.password.clone();
    copy.urls = login.urls.clone();
    if along.totp {
        copy.totp = login.totp.clone();
    }
    if along.notes {
        copy.notes = login.notes.clone();
        copy.fields = login.fields.clone();
    }
    VaultItem::Login(copy)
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

    fn login() -> Login {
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
        }];
        login.favorite = true;
        login.group = "a group".into();
        login.passkeys = vec![Passkey::default()];
        login.history = vec![PastPassword {
            password: "the one before".into(),
            until: String::new(),
        }];
        login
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
    fn about_says_which_item_only_to_the_vault() {
        let key = new_share_secret();
        let sealed = seal_about(&key, "vault", "share", "item").unwrap();
        assert_eq!(open_about(&key, "vault", "share", &sealed).unwrap(), "item");
        assert!(open_about(&key, "vault", "other", &sealed).is_err());
    }
}
