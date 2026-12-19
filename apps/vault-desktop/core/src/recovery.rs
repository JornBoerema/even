//! The recovery key: 184 random bits, shown once to print or keep. It opens the
//! vault when the master password is forgotten. Written as 10 groups of 4
//! characters (Crockford base32: no I, L, O or U); the last two bytes are a
//! check on typing mistakes.

use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::bytes::{equal_bytes, random_bytes};

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
pub const SECRET_LENGTH: usize = 23;
const CHECK_LENGTH: usize = 2;

pub type RecoverySecret = Zeroizing<[u8; SECRET_LENGTH]>;

fn checksum(secret: &[u8]) -> [u8; CHECK_LENGTH] {
    let mut hash = Sha256::new();
    hash.update(b"even-vault/v1/recovery-check");
    hash.update(secret);
    let digest = hash.finalize();
    [digest[0], digest[1]]
}

fn encode(bytes: &[u8]) -> String {
    let mut out = String::new();
    let (mut buffer, mut bits) = (0u32, 0u32);
    for byte in bytes {
        buffer = (buffer << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(ALPHABET[((buffer >> bits) & 31) as usize] as char);
        }
        buffer &= (1 << bits) - 1;
    }
    out
}

pub fn new_recovery_secret() -> RecoverySecret {
    Zeroizing::new(random_bytes())
}

/// "ABCD-EFGH-…": what the person prints.
pub fn format_recovery_key(secret: &[u8; SECRET_LENGTH]) -> String {
    let mut bytes = Zeroizing::new(Vec::with_capacity(SECRET_LENGTH + CHECK_LENGTH));
    bytes.extend_from_slice(secret);
    bytes.extend_from_slice(&checksum(secret));
    let text = Zeroizing::new(encode(&bytes));
    text.as_bytes()
        .chunks(4)
        .map(|group| std::str::from_utf8(group).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-")
}

/// Reads a typed recovery key; `None` when it can't be one (wrong length, a typo).
pub fn parse_recovery_key(typed: &str) -> Option<RecoverySecret> {
    let text: Zeroizing<String> = Zeroizing::new(
        typed
            .to_uppercase()
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '-')
            .map(|c| match c {
                'O' => '0',
                'I' | 'L' => '1',
                other => other,
            })
            .collect(),
    );
    if text.chars().count() != 40 {
        return None;
    }
    let mut bytes = Zeroizing::new([0u8; SECRET_LENGTH + CHECK_LENGTH]);
    let (mut buffer, mut bits, mut at) = (0u32, 0u32, 0usize);
    for c in text.chars() {
        let value = ALPHABET.iter().position(|letter| *letter as char == c)? as u32;
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            bytes[at] = ((buffer >> bits) & 255) as u8;
            at += 1;
            buffer &= (1 << bits) - 1;
        }
    }
    let mut secret = Zeroizing::new([0u8; SECRET_LENGTH]);
    secret.copy_from_slice(&bytes[..SECRET_LENGTH]);
    equal_bytes(&checksum(secret.as_slice()), &bytes[SECRET_LENGTH..]).then_some(secret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_back_what_it_wrote_however_it_is_typed() {
        let secret = new_recovery_secret();
        let text = format_recovery_key(&secret);
        assert_eq!(text.len(), 49);
        assert!(text
            .split('-')
            .all(|group| group.len() == 4 && group.bytes().all(|b| ALPHABET.contains(&b))));
        assert_eq!(parse_recovery_key(&text).unwrap(), secret);
        assert_eq!(
            parse_recovery_key(&text.to_lowercase().replace('-', " ")).unwrap(),
            secret
        );
    }

    #[test]
    fn catches_a_typo() {
        let text = format_recovery_key(&[9; SECRET_LENGTH]);
        let swapped = format!("{}{}", if text.starts_with('A') { "B" } else { "A" }, &text[1..]);
        assert!(parse_recovery_key(&swapped).is_none());
        assert!(parse_recovery_key(&text[1..]).is_none());
        assert!(parse_recovery_key("").is_none());
    }
}
