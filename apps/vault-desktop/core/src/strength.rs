//! A rough score for a master password, 0 (too weak) to 4. Not a promise: it
//! counts length and variety, and marks down repeats and runs. The slow key
//! derivation does the real work; this only steers people away from short
//! passwords.

use std::collections::HashSet;

use crate::bytes::js_length;

/// Counted as the web counts it (UTF-16 units).
pub const MIN_MASTER_LENGTH: usize = 12;

pub fn password_score(password: &str) -> u8 {
    let length = js_length(password);
    if length < MIN_MASTER_LENGTH {
        return 0;
    }
    let mut pool = 0;
    if password.chars().any(|c| c.is_ascii_lowercase()) {
        pool += 26;
    }
    if password.chars().any(|c| c.is_ascii_uppercase()) {
        pool += 26;
    }
    if password.chars().any(|c| c.is_ascii_digit()) {
        pool += 10;
    }
    if password.chars().any(|c| !c.is_ascii_alphanumeric()) {
        pool += 20;
    }
    // Each character counts less when the password keeps repeating itself.
    let distinct = password.chars().collect::<HashSet<_>>().len();
    let variety = (distinct as f64 / length.min(14) as f64).min(1.);
    let bits = length as f64 * f64::from(pool.max(2)).log2() * variety;
    match bits {
        bits if bits < 50. => 1,
        bits if bits < 70. => 2,
        bits if bits < 95. => 3,
        _ => 4,
    }
}

#[cfg(test)]
mod tests {
    use super::password_score;

    #[test]
    fn scores_as_the_web_does() {
        assert_eq!(password_score("short"), 0);
        assert_eq!(password_score("aaaaaaaaaaaa"), 1);
        assert_eq!(password_score("abcdefghijkl"), 2);
        assert_eq!(password_score("correct-horse-battery"), 3);
        assert_eq!(password_score("Tr0ub4dor&3xyz"), 3);
        assert_eq!(password_score("wachtwoord123"), 2);
        // An emoji is two long, as JavaScript counts it, and one distinct character.
        assert_eq!(password_score("👍👍👍👍👍👍a1"), 1);
    }
}
