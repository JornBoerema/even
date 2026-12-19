//! What the app and the browser extension say to each other, sealed
//! (packages/vault-core/src/browser.ts is the extension's half).
//!
//! The extension has no lock of its own: it shows what the app's open vault
//! holds, and asks the app to save. Between the two sit the browser, a helper
//! process and a socket. None of them reads what passes: the extension sends a
//! one-time public key, the app answers with its own, and from then on every
//! question and answer is sealed with the key both arrive at.
//!
//! A key agreement without a signature doesn't say who is on the other end.
//! That is checked outside this file: the app checks the helper, the helper
//! checks the browser, the browser vouches for the extension.

use std::borrow::Cow;

use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::bytes::{from_base64, random_bytes, to_base64, Key};
use crate::items::VaultItem;
use crate::passkey::{CreateRequest, GetRequest};
use crate::seal::{open, seal, SealError, KEY_LENGTH};

/// The version both ends name in every message: another one is not answered.
pub const VERSION: u64 = 2;

const CONTEXT: &str = "even-vault/v2/browser";
const ASK: &str = "even-vault/v2/browser/ask";
const ANSWER: &str = "even-vault/v2/browser/answer";

fn public_key_from(text: &str) -> Option<[u8; 32]> {
    from_base64(text)?.as_slice().try_into().ok()
}

/// The key both ends arrive at; bound to both public keys, so it fits this exchange only.
fn shared_key(secret: &[u8; 32], theirs: &[u8; 32], asker: &[u8; 32], answerer: &[u8; 32]) -> Option<Key> {
    let shared = Zeroizing::new(x25519_dalek::x25519(*secret, *theirs));
    // A public key picked to give nothing: no key comes of it.
    if shared.iter().all(|byte| *byte == 0) {
        return None;
    }
    let salt = [asker.as_slice(), answerer.as_slice()].concat();
    let mut out = Zeroizing::new([0u8; KEY_LENGTH]);
    Hkdf::<Sha256>::new(Some(&salt), shared.as_slice())
        .expand(CONTEXT.as_bytes(), out.as_mut_slice())
        .expect("32 bytes is a valid HKDF length");
    Some(out)
}

/// The app's half of an exchange: its one-time public key, and the key for what follows.
pub struct Exchange {
    pub public_key: String,
    pub key: Key,
}

/// Answers the extension's one-time public key. `None` when that is no key.
pub fn answer_exchange(asker_public_key: &str) -> Option<Exchange> {
    let asker = public_key_from(asker_public_key)?;
    let secret = Zeroizing::new(random_bytes::<32>());
    let mine = x25519_dalek::x25519(*secret, x25519_dalek::X25519_BASEPOINT_BYTES);
    let key = shared_key(&secret, &asker, &asker, &mine)?;
    Some(Exchange {
        public_key: to_base64(&mine),
        key,
    })
}

/// Opens a question the extension sealed.
pub fn open_ask(key: &Key, sealed: &str) -> Result<Zeroizing<Vec<u8>>, SealError> {
    open(key, sealed, ASK)
}

/// Seals an answer for the extension.
pub fn seal_answer(key: &Key, plaintext: &[u8]) -> String {
    seal(key, plaintext, ANSWER)
}

/// A sealed question, opened.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Ask {
    /// The items, a page at a time, from the place `after`. `fresh`: read them from the API again first.
    Items { after: usize, fresh: bool },
    /// Save a new item (no `id`), or a change to one.
    Save { id: Option<String>, item: Box<VaultItem> },
    /// Make a passkey and save it in the login `item`, or in a new one (no `item`).
    PasskeyCreate {
        item: Option<String>,
        #[serde(flatten)]
        request: CreateRequest,
    },
    /// Sign in with a passkey of the login `item`.
    PasskeyGet {
        item: String,
        #[serde(flatten)]
        request: GetRequest,
    },
}

/// An item of the vault as the extension gets it: opened by the app.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry<'a> {
    id: &'a str,
    vault_id: &'a str,
    revision: u32,
    updated_at: &'a str,
    item: Option<Cow<'a, VaultItem>>,
}

impl<'a> Entry<'a> {
    /// `item` is `None` for one the app could not open. A passkey's private key
    /// is left out here, so no answer can carry one.
    pub fn new(
        id: &'a str,
        vault_id: &'a str,
        revision: u32,
        updated_at: &'a str,
        item: Option<&'a VaultItem>,
    ) -> Self {
        Self {
            id,
            vault_id,
            revision,
            updated_at,
            item: item.map(VaultItem::without_private_keys),
        }
    }
}

/// The answer to `Ask::Items`: a page, and where the next one starts.
#[derive(Serialize)]
pub struct Page<'a> {
    pub entries: Vec<Entry<'a>>,
    pub next: Option<usize>,
}

/// The extension's half. The extension itself is TypeScript; this is here so
/// the tests can be both ends, and open what the web's tests sealed.
pub mod asker {
    use super::*;

    /// A one-time key pair: the secret, and the public key as it is sent.
    pub fn new_exchange() -> (Zeroizing<[u8; 32]>, String) {
        let secret = Zeroizing::new(random_bytes::<32>());
        let public = x25519_dalek::x25519(*secret, x25519_dalek::X25519_BASEPOINT_BYTES);
        (secret, to_base64(&public))
    }

    pub fn key_of(secret: &[u8; 32], answerer_public_key: &str) -> Option<Key> {
        let answerer = public_key_from(answerer_public_key)?;
        let mine = x25519_dalek::x25519(*secret, x25519_dalek::X25519_BASEPOINT_BYTES);
        shared_key(secret, &answerer, &mine, &answerer)
    }

    pub fn seal_ask(key: &Key, plaintext: &[u8]) -> String {
        seal(key, plaintext, ASK)
    }

    pub fn open_answer(key: &Key, sealed: &str) -> Result<Zeroizing<Vec<u8>>, SealError> {
        open(key, sealed, ANSWER)
    }
}

#[cfg(test)]
mod tests {
    use super::asker::{key_of, new_exchange, open_answer, seal_ask};
    use super::{answer_exchange, open_ask, seal_answer};
    use crate::bytes::to_base64;

    #[test]
    fn both_ends_arrive_at_the_same_key() {
        let (secret, public) = new_exchange();
        let app = answer_exchange(&public).unwrap();
        let key = key_of(&secret, &app.public_key).unwrap();
        assert_eq!(*key, *app.key);
        let ask = seal_ask(&key, b"{\"type\":\"items\"}");
        assert_eq!(open_ask(&app.key, &ask).unwrap().as_slice(), b"{\"type\":\"items\"}");
        let answer = seal_answer(&app.key, b"{\"entries\":[]}");
        assert_eq!(open_answer(&key, &answer).unwrap().as_slice(), b"{\"entries\":[]}");
    }

    #[test]
    fn a_question_is_not_taken_for_an_answer() {
        let (secret, public) = new_exchange();
        let app = answer_exchange(&public).unwrap();
        let key = key_of(&secret, &app.public_key).unwrap();
        assert!(open_answer(&key, &seal_ask(&key, b"x")).is_err());
        assert!(open_ask(&app.key, &seal_answer(&app.key, b"x")).is_err());
    }

    #[test]
    fn another_exchange_opens_nothing() {
        let (secret, public) = new_exchange();
        let app = answer_exchange(&public).unwrap();
        let other = answer_exchange(&public).unwrap();
        let key = key_of(&secret, &app.public_key).unwrap();
        assert!(open_ask(&other.key, &seal_ask(&key, b"x")).is_err());
    }

    #[test]
    fn what_is_no_key_gives_no_key() {
        assert!(answer_exchange("not a key").is_none());
        assert!(answer_exchange(&to_base64(&[0u8; 31])).is_none());
        // The point that gives nothing, whatever the secret.
        assert!(answer_exchange(&to_base64(&[0u8; 32])).is_none());
    }
}
