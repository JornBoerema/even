//! New passwords, from the system's random source, every character equally likely.

use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GeneratorOptions {
    pub length: usize,
    pub lower: bool,
    pub upper: bool,
    pub digits: bool,
    pub symbols: bool,
    /// Leaves out characters that look alike: 0 O o, 1 l I.
    pub no_lookalikes: bool,
}

impl Default for GeneratorOptions {
    fn default() -> Self {
        Self {
            length: 24,
            lower: true,
            upper: true,
            digits: true,
            symbols: true,
            no_lookalikes: false,
        }
    }
}

const LOWER: &str = "abcdefghijklmnopqrstuvwxyz";
const UPPER: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS: &str = "0123456789";
const SYMBOLS: &str = "!@#$%^&*-_=+?.,:;";
const LOOKALIKES: &str = "0Oo1lI";

/// A whole number below `max`, without the bias a plain remainder would give.
pub fn random_below(max: u32) -> u32 {
    assert!(max >= 1, "Out of range");
    let limit = (0x1_0000_0000u64 / u64::from(max)) * u64::from(max);
    loop {
        let word = u64::from(getrandom::u32().expect("the system's random source failed"));
        if word < limit {
            return (word % u64::from(max)) as u32;
        }
    }
}

fn sets(options: &GeneratorOptions) -> Vec<Vec<char>> {
    [
        (options.lower, LOWER),
        (options.upper, UPPER),
        (options.digits, DIGITS),
        (options.symbols, SYMBOLS),
    ]
    .into_iter()
    .filter(|(chosen, _)| *chosen)
    .map(|(_, set)| {
        set.chars()
            .filter(|c| !options.no_lookalikes || !LOOKALIKES.contains(*c))
            .collect()
    })
    .collect()
}

/// `None` when no kind of character is chosen.
pub fn generate_password(options: &GeneratorOptions) -> Option<Zeroizing<String>> {
    let sets = sets(options);
    if sets.is_empty() {
        return None;
    }
    let length = options.length.max(sets.len()).clamp(4, 128);
    let all: Vec<char> = sets.iter().flatten().copied().collect();
    // Drawn again until every chosen kind is in it: no position is special, so nothing is given away.
    loop {
        let mut password = Zeroizing::new(String::with_capacity(length));
        for _ in 0..length {
            password.push(all[random_below(all.len() as u32) as usize]);
        }
        if sets.iter().all(|set| password.chars().any(|c| set.contains(&c))) {
            return Some(password);
        }
    }
}

/// Rough strength of a generated password, in bits.
pub fn generator_bits(options: &GeneratorOptions) -> u32 {
    let size: usize = sets(options).iter().map(Vec::len).sum();
    if size == 0 {
        return 0;
    }
    (options.length as f64 * (size as f64).log2()).floor() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_passwords_of_the_asked_length_with_every_chosen_kind() {
        for _ in 0..200 {
            let password = generate_password(&GeneratorOptions {
                length: 8,
                ..Default::default()
            })
            .unwrap();
            assert_eq!(password.chars().count(), 8);
            assert!(password.chars().any(|c| c.is_ascii_lowercase()));
            assert!(password.chars().any(|c| c.is_ascii_uppercase()));
            assert!(password.chars().any(|c| c.is_ascii_digit()));
            assert!(password.chars().any(|c| !c.is_ascii_alphanumeric()));
        }
    }

    #[test]
    fn keeps_to_the_chosen_kinds() {
        let digits = generate_password(&GeneratorOptions {
            lower: false,
            upper: false,
            symbols: false,
            ..Default::default()
        })
        .unwrap();
        assert!(digits.len() == 24 && digits.chars().all(|c| c.is_ascii_digit()));
        let clear = generate_password(&GeneratorOptions {
            length: 128,
            no_lookalikes: true,
            ..Default::default()
        })
        .unwrap();
        assert!(!clear.chars().any(|c| LOOKALIKES.contains(c)));
        let none = GeneratorOptions {
            lower: false,
            upper: false,
            digits: false,
            symbols: false,
            ..Default::default()
        };
        assert!(generate_password(&none).is_none());
        assert_eq!(
            generate_password(&GeneratorOptions {
                length: 500,
                ..Default::default()
            })
            .unwrap()
            .len(),
            128
        );
    }

    #[test]
    fn draws_evenly() {
        let mut counts = [0i32; 7];
        for _ in 0..70_000 {
            counts[random_below(7) as usize] += 1;
        }
        assert!(counts.iter().all(|count| (count - 10_000).abs() < 600));
        assert!(generator_bits(&GeneratorOptions::default()) > 128);
    }
}
