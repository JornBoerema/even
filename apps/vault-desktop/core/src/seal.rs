//! Sealing: XChaCha20-Poly1305 with a random 192-bit nonce, which is safe to
//! pick at random for any number of messages under one key.
//!
//! A sealed value is base64 of: version (1 byte) | nonce (24) | ciphertext and tag.
//! `context` says what the value is and where it belongs
//! ("item/<vault>/<id>/<revision>"). It is checked on opening, so a server
//! can't hand back one sealed value in the place of another, or an old
//! revision as the newest.

use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use zeroize::Zeroizing;

use crate::bytes::{from_base64, random_bytes, to_base64};

const VERSION: u8 = 1;
const NONCE_LENGTH: usize = 24;
const TAG_LENGTH: usize = 16;
pub const KEY_LENGTH: usize = 32;

/// Opening failed: the wrong key, the wrong place, or the value was changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SealError;

impl std::fmt::Display for SealError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Could not open sealed value")
    }
}

impl std::error::Error for SealError {}

pub fn seal(key: &[u8; KEY_LENGTH], plaintext: &[u8], context: &str) -> String {
    let nonce: [u8; NONCE_LENGTH] = random_bytes();
    let ciphertext = XChaCha20Poly1305::new(key.into())
        .encrypt(
            &XNonce::from(nonce),
            Payload {
                msg: plaintext,
                aad: context.as_bytes(),
            },
        )
        // Fails only for a message of many gigabytes; an item is capped far below.
        .expect("sealing failed");
    let mut out = Vec::with_capacity(1 + NONCE_LENGTH + ciphertext.len());
    out.push(VERSION);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    to_base64(&out)
}

/// What was sealed, wiped when dropped.
pub fn open(key: &[u8; KEY_LENGTH], sealed: &str, context: &str) -> Result<Zeroizing<Vec<u8>>, SealError> {
    let bytes = from_base64(sealed).ok_or(SealError)?;
    if bytes.len() < 1 + NONCE_LENGTH + TAG_LENGTH || bytes[0] != VERSION {
        return Err(SealError);
    }
    let nonce: [u8; NONCE_LENGTH] = bytes[1..1 + NONCE_LENGTH].try_into().map_err(|_| SealError)?;
    XChaCha20Poly1305::new(key.into())
        .decrypt(
            &XNonce::from(nonce),
            Payload {
                msg: &bytes[1 + NONCE_LENGTH..],
                aad: context.as_bytes(),
            },
        )
        .map(Zeroizing::new)
        .map_err(|_| SealError)
}

/// Opens a sealed key: 32 bytes, or it is not one.
pub fn open_key(key: &[u8; KEY_LENGTH], sealed: &str, context: &str) -> Result<crate::bytes::Key, SealError> {
    let bytes = open(key, sealed, context)?;
    let opened: [u8; KEY_LENGTH] = bytes.as_slice().try_into().map_err(|_| SealError)?;
    Ok(Zeroizing::new(opened))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_what_it_sealed() {
        let sealed = seal(&[1; 32], "geheim".as_bytes(), "here");
        assert_eq!(open(&[1; 32], &sealed, "here").unwrap().as_slice(), "geheim".as_bytes());
    }

    #[test]
    fn never_seals_the_same_way_twice() {
        assert_ne!(seal(&[1; 32], b"x", "here"), seal(&[1; 32], b"x", "here"));
    }

    #[test]
    fn refuses_the_wrong_key_the_wrong_place_and_a_changed_value() {
        let sealed = seal(&[1; 32], "geheim".as_bytes(), "here");
        assert_eq!(open(&[2; 32], &sealed, "here"), Err(SealError));
        assert_eq!(open(&[1; 32], &sealed, "there"), Err(SealError));
        let mut bytes = from_base64(&sealed).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        assert_eq!(open(&[1; 32], &to_base64(&bytes), "here"), Err(SealError));
        assert_eq!(open(&[1; 32], "not base64!", "here"), Err(SealError));
        assert_eq!(open(&[1; 32], "", "here"), Err(SealError));
    }

    #[test]
    fn does_not_contain_the_plaintext() {
        let sealed = from_base64(&seal(&[1; 32], b"hunter2hunter2", "here")).unwrap();
        assert!(!sealed.windows(7).any(|window| window == b"hunter2"));
    }
}
