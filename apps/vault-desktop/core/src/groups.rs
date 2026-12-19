//! Keys a person reads, prints and types: Crockford base32 (no I, L, O or U)
//! in groups of four, "ABCD-EFGH-…". Shared by the recovery key and the
//! secret key.

use zeroize::Zeroizing;

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// Bytes as groups of four characters. The length must come out in whole
/// characters (a multiple of 5 bytes).
pub fn to_groups(bytes: &[u8]) -> String {
    let mut text = Zeroizing::new(String::new());
    let (mut buffer, mut bits) = (0u32, 0u32);
    for byte in bytes {
        buffer = (buffer << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            text.push(ALPHABET[((buffer >> bits) & 31) as usize] as char);
        }
        buffer &= (1 << bits) - 1;
    }
    text.as_bytes()
        .chunks(4)
        .map(|group| std::str::from_utf8(group).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-")
}

/// Reads what was typed, however it was typed; `None` when it can't be `N` bytes.
pub fn from_groups<const N: usize>(typed: &str) -> Option<Zeroizing<[u8; N]>> {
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
    if text.chars().count() * 5 != N * 8 {
        return None;
    }
    let mut bytes = Zeroizing::new([0u8; N]);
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
    Some(bytes)
}

/// How many characters of a key were typed so far, not counting what is between them.
pub fn typed_length(typed: &str) -> usize {
    typed.chars().filter(|c| !c.is_whitespace() && *c != '-').count()
}
