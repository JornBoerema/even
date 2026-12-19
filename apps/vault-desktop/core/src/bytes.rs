//! Small helpers for the bytes that keys and ciphertext are made of.

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use zeroize::Zeroizing;

/// A key: 32 bytes, wiped when dropped.
pub type Key = Zeroizing<[u8; 32]>;

/// Bytes from the system's random source.
pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    // Without randomness nothing here is safe to make: stop rather than go on.
    getrandom::fill(&mut out).expect("the system's random source failed");
    out
}

pub fn to_base64(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

/// Standard base64 with its padding, nothing else: no spaces, no line breaks.
pub fn from_base64(text: &str) -> Option<Vec<u8>> {
    STANDARD.decode(text).ok()
}

/// Base64 as web addresses and passkeys have it: no padding.
pub fn to_base64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn from_base64url(text: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).ok()
}

/// A key from its base64; `None` when it isn't 32 bytes.
pub fn key_from_base64(text: &str) -> Option<Key> {
    let bytes = Zeroizing::new(from_base64(text)?);
    let key: [u8; 32] = bytes.as_slice().try_into().ok()?;
    Some(Zeroizing::new(key))
}

/// Compares without stopping at the first difference, so timing tells nothing.
pub fn equal_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// A string's length as JavaScript counts it (UTF-16 units): what the web's
/// limits and the API's `z.string().max(n)` measure.
pub fn js_length(text: &str) -> usize {
    text.encode_utf16().count()
}
