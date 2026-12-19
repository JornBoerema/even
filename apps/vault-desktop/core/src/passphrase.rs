//! A master password a person can remember and type: random words, each drawn
//! evenly from the wordlist. Five words are about 64 bits, six about 77;
//! behind the slow key derivation either is far out of reach of guessing.

use std::sync::OnceLock;

use zeroize::Zeroizing;

use crate::generator::random_below;

/// The EFF large wordlist for passphrases (eff.org/dice, CC BY 3.0 US), without
/// its four hyphenated words: 7772 words, so each word adds about 12.9 bits.
pub fn words() -> &'static [&'static str] {
    static WORDS: OnceLock<Vec<&'static str>> = OnceLock::new();
    WORDS.get_or_init(|| {
        include_str!("wordlist.txt")
            .lines()
            .filter(|word| !word.is_empty())
            .collect()
    })
}

/// `count` words (4 to 12) with hyphens between.
pub fn generate_passphrase(count: usize) -> Zeroizing<String> {
    assert!((4..=12).contains(&count), "Out of range");
    let words = words();
    let mut phrase = Zeroizing::new(String::new());
    for index in 0..count {
        if index > 0 {
            phrase.push('-');
        }
        phrase.push_str(words[random_below(words.len() as u32) as usize]);
    }
    phrase
}

pub fn passphrase_bits(count: usize) -> u32 {
    (count as f64 * (words().len() as f64).log2()).floor() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_words_from_the_list() {
        let list = words();
        assert_eq!(list.len(), 7772);
        assert_eq!(list.iter().collect::<std::collections::HashSet<_>>().len(), 7772);
        let phrase = generate_passphrase(5);
        let drawn: Vec<&str> = phrase.split('-').collect();
        assert_eq!(drawn.len(), 5);
        assert!(drawn.iter().all(|word| list.contains(word)));
        assert_ne!(generate_passphrase(5), phrase);
        assert_eq!(generate_passphrase(6).split('-').count(), 6);
        assert_eq!(passphrase_bits(5), 64);
    }
}
