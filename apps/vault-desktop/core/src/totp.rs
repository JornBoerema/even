//! Two-factor codes (TOTP, RFC 6238), worked out on the device from a secret kept in the vault.

use hmac::{Hmac, KeyInit, Mac};
use sha1::Sha1;
use sha2::{Sha256, Sha512};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Algorithm {
    Sha1,
    Sha256,
    Sha512,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TotpConfig {
    pub secret: Zeroizing<Vec<u8>>,
    pub algorithm: Algorithm,
    pub digits: u32,
    pub period: u64,
}

const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

fn from_base32(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    let clean: String = text
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    let clean = clean.trim_end_matches('=');
    if clean.is_empty() {
        return None;
    }
    let mut out = Zeroizing::new(Vec::new());
    let (mut buffer, mut bits) = (0u32, 0u32);
    for c in clean.chars() {
        let value = BASE32.iter().position(|letter| *letter as char == c)? as u32;
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 255) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    (!out.is_empty()).then_some(out)
}

/// A whole number as an address writes it ("6", "30"); `None` for anything else.
fn whole(text: &str) -> Option<u64> {
    let text = text.trim();
    (!text.is_empty() && text.len() <= 9 && text.bytes().all(|b| b.is_ascii_digit())).then(|| text.parse().ok())?
}

/// Reads an otpauth:// address or a bare base32 secret; `None` when it is neither.
pub fn parse_totp(value: &str) -> Option<TotpConfig> {
    let text = value.trim();
    if text.is_empty() {
        return None;
    }
    let is_address = text
        .get(..10)
        .is_some_and(|start| start.eq_ignore_ascii_case("otpauth://"));
    if !is_address {
        return Some(TotpConfig {
            secret: from_base32(text)?,
            algorithm: Algorithm::Sha1,
            digits: 6,
            period: 30,
        });
    }
    let url = url::Url::parse(text).ok()?;
    if !url.host_str()?.eq_ignore_ascii_case("totp") {
        return None;
    }
    let param = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    let secret = from_base32(&param("secret").unwrap_or_default())?;
    let algorithm = match param("algorithm")
        .unwrap_or_else(|| "SHA1".into())
        .to_uppercase()
        .as_str()
    {
        "SHA1" => Algorithm::Sha1,
        "SHA256" => Algorithm::Sha256,
        "SHA512" => Algorithm::Sha512,
        _ => return None,
    };
    let digits = match param("digits") {
        Some(digits) => whole(&digits)?,
        None => 6,
    };
    let period = match param("period") {
        Some(period) => whole(&period)?,
        None => 30,
    };
    if !(6..=8).contains(&digits) || !(5..=300).contains(&period) {
        return None;
    }
    Some(TotpConfig {
        secret,
        algorithm,
        digits: digits as u32,
        period,
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TotpCode {
    pub code: String,
    pub seconds_left: u64,
}

fn mac<M: Mac + KeyInit>(secret: &[u8], message: &[u8]) -> Vec<u8> {
    // HMAC takes a key of any length.
    let mut mac = <M as KeyInit>::new_from_slice(secret).expect("HMAC takes any key length");
    mac.update(message);
    mac.finalize().into_bytes().to_vec()
}

/// The code for a moment in time (milliseconds since 1970), and how long it stays good.
pub fn totp_code(config: &TotpConfig, now_ms: u64) -> TotpCode {
    let seconds = now_ms / 1000;
    let counter = seconds / config.period;
    let message = counter.to_be_bytes();
    let mac = match config.algorithm {
        Algorithm::Sha1 => mac::<Hmac<Sha1>>(&config.secret, &message),
        Algorithm::Sha256 => mac::<Hmac<Sha256>>(&config.secret, &message),
        Algorithm::Sha512 => mac::<Hmac<Sha512>>(&config.secret, &message),
    };
    let offset = (mac[mac.len() - 1] & 15) as usize;
    let binary = (u32::from(mac[offset] & 127) << 24)
        | (u32::from(mac[offset + 1]) << 16)
        | (u32::from(mac[offset + 2]) << 8)
        | u32::from(mac[offset + 3]);
    TotpCode {
        code: format!(
            "{:0width$}",
            binary % 10u32.pow(config.digits),
            width = config.digits as usize
        ),
        seconds_left: config.period - (seconds % config.period),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 6238, appendix B.
    const SECRET: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

    #[test]
    fn matches_the_rfcs_test_values() {
        let config = parse_totp(&format!("otpauth://totp/x?secret={SECRET}&digits=8")).unwrap();
        assert_eq!(totp_code(&config, 59_000).code, "94287082");
        assert_eq!(totp_code(&config, 1_111_111_109_000).code, "07081804");
        assert_eq!(totp_code(&config, 20_000_000_000_000).code, "65353130");
        let sha256 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
        let other = parse_totp(&format!("otpauth://totp/x?secret={sha256}&digits=8&algorithm=SHA256")).unwrap();
        assert_eq!(totp_code(&other, 59_000).code, "46119246");
        let sha512 =
            "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA";
        let other = parse_totp(&format!("otpauth://totp/x?secret={sha512}&digits=8&algorithm=sha512")).unwrap();
        assert_eq!(totp_code(&other, 59_000).code, "90693936");
    }

    #[test]
    fn reads_a_bare_secret_and_counts_down() {
        let config = parse_totp("gezd gnbv gy3t qojq gezd gnbv gy3t qojq").unwrap();
        assert_eq!(
            totp_code(&config, 59_000),
            TotpCode {
                code: "287082".into(),
                seconds_left: 1
            }
        );
        assert!(parse_totp("not a secret!").is_none());
        assert!(parse_totp(&format!("otpauth://hotp/x?secret={SECRET}")).is_none());
        assert!(parse_totp(&format!("otpauth://totp/x?secret={SECRET}&digits=12")).is_none());
        assert!(parse_totp(&format!("otpauth://totp/x?secret={SECRET}&period=1")).is_none());
        assert!(parse_totp(&format!("OTPAUTH://TOTP/x?secret={SECRET}")).is_some());
        assert!(parse_totp("").is_none());
    }
}
