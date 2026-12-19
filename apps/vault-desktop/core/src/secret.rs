//! The secret key: 144 random bits made on the device, the second half of
//! what opens a vault that has its own lock (keys.rs). The master password is
//! the half a person remembers; this is the half a device keeps. A new device
//! needs both, so a guessed or leaked master password alone opens nothing,
//! and neither does anything the API stores.
//!
//! The API never gets it. It is written as 8 groups of 4 characters (the
//! recovery key has 10, so one can't be taken for the other); the last two
//! bytes are a check on typing mistakes.

use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::bytes::{equal_bytes, random_bytes};
use crate::groups::{from_groups, to_groups};

pub const SECRET_KEY_LENGTH: usize = 18;
const CHECK_LENGTH: usize = 2;
const TYPED_LENGTH: usize = SECRET_KEY_LENGTH + CHECK_LENGTH;
/// How many characters a secret key is when typed, without the dashes.
pub const SECRET_KEY_CHARS: usize = TYPED_LENGTH * 8 / 5;

pub type SecretKey = Zeroizing<[u8; SECRET_KEY_LENGTH]>;

fn checksum(secret: &[u8]) -> [u8; CHECK_LENGTH] {
    let mut hash = Sha256::new();
    hash.update(b"even-vault/v2/secret-key-check");
    hash.update(secret);
    let digest = hash.finalize();
    [digest[0], digest[1]]
}

pub fn new_secret_key() -> SecretKey {
    Zeroizing::new(random_bytes())
}

/// "ABCD-EFGH-…": what the person keeps for their next device.
pub fn format_secret_key(secret: &[u8; SECRET_KEY_LENGTH]) -> Zeroizing<String> {
    let mut bytes = Zeroizing::new([0u8; TYPED_LENGTH]);
    bytes[..SECRET_KEY_LENGTH].copy_from_slice(secret);
    bytes[SECRET_KEY_LENGTH..].copy_from_slice(&checksum(secret));
    Zeroizing::new(to_groups(bytes.as_slice()))
}

/// Reads a typed secret key; `None` when it can't be one (wrong length, a typo, a recovery key).
pub fn parse_secret_key(typed: &str) -> Option<SecretKey> {
    let bytes = from_groups::<TYPED_LENGTH>(typed)?;
    let mut secret = Zeroizing::new([0u8; SECRET_KEY_LENGTH]);
    secret.copy_from_slice(&bytes[..SECRET_KEY_LENGTH]);
    equal_bytes(&checksum(secret.as_slice()), &bytes[SECRET_KEY_LENGTH..]).then_some(secret)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recovery::{format_recovery_key, parse_recovery_key};

    #[test]
    fn reads_back_what_it_wrote_however_it_is_typed() {
        let secret = new_secret_key();
        let text = format_secret_key(&secret);
        assert_eq!(text.len(), 39);
        assert_eq!(text.split('-').count(), 8);
        assert_eq!(parse_secret_key(&text).unwrap(), secret);
        assert_eq!(
            parse_secret_key(&text.to_lowercase().replace('-', " ")).unwrap(),
            secret
        );
    }

    #[test]
    fn catches_a_typo_and_the_other_key() {
        let text = format_secret_key(&[9; SECRET_KEY_LENGTH]);
        let swapped = format!("{}{}", if text.starts_with('A') { "B" } else { "A" }, &text[1..]);
        assert!(parse_secret_key(&swapped).is_none());
        assert!(parse_secret_key(&text[1..]).is_none());
        assert!(parse_secret_key("").is_none());
        // A recovery key is not a secret key, and the other way round.
        assert!(parse_secret_key(&format_recovery_key(&[9; 23])).is_none());
        assert!(parse_recovery_key(&text).is_none());
    }
}
