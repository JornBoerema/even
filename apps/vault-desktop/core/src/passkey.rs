//! Passkeys: the app is the authenticator, the browser extension only the way
//! to it. A passkey's private key is made here, sealed with its login, and used
//! here: a site gets a signature, the extension never sees the key.
//!
//! This is WebAuthn's "platform authenticator" in the small: ES256 alone, no
//! attestation, no counter. What the browser itself would check is checked here
//! as well: a page only gets what belongs to its own site.

use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{Signature, SigningKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use url::{Host, Url};
use zeroize::Zeroizing;

use crate::bytes::{from_base64url, random_bytes, to_base64url};
use crate::items::Passkey;

/// What a site asks when it wants a passkey made.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRequest {
    /// The page asking, as the browser says it.
    pub origin: String,
    pub rp_id: String,
    #[serde(default)]
    pub rp_name: String,
    pub user_id: String,
    #[serde(default)]
    pub user_name: String,
    #[serde(default)]
    pub user_display_name: String,
    pub challenge: String,
}

/// What a site asks when someone signs in with a passkey.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetRequest {
    pub origin: String,
    pub rp_id: String,
    pub credential_id: String,
    pub challenge: String,
}

/// The site's answer to a new passkey, in base64url.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub credential_id: String,
    #[serde(rename = "clientDataJSON")]
    pub client_data_json: String,
    pub attestation_object: String,
    pub authenticator_data: String,
    /// The public key as a browser gives it: SubjectPublicKeyInfo.
    pub public_key: String,
}

/// The site's answer to signing in, in base64url.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Signed {
    pub credential_id: String,
    #[serde(rename = "clientDataJSON")]
    pub client_data_json: String,
    pub authenticator_data: String,
    pub signature: String,
    pub user_handle: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasskeyError {
    /// The page may not ask for a passkey of this site.
    OtherSite,
    /// Not a request a browser would make.
    Malformed,
    /// The passkey kept has no key that works.
    Key,
}

/// Pressed a button (UP), the vault was opened with the master password (UV),
/// and the passkey is one that is kept on more than one device (BE, BS).
const FLAGS: u8 = 0x01 | 0x04 | 0x08 | 0x10;
/// The new public key follows.
const WITH_KEY: u8 = 0x40;
/// Says which make of authenticator this is: none in particular.
const AAGUID: [u8; 16] = [0; 16];
/// What comes before the point in a P-256 SubjectPublicKeyInfo.
const SPKI: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce,
    0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// Whether a page may use passkeys of `rp_id`: its own host, or a parent of it
/// that someone can own ("example.co.uk", not "co.uk"). Over https, or on this
/// computer itself.
pub fn may_use(origin: &str, rp_id: &str) -> bool {
    let Ok(url) = Url::parse(origin) else {
        return false;
    };
    // Only an origin, written the one way a browser writes it.
    if url.origin().ascii_serialization() != origin {
        return false;
    }
    let Some(Host::Domain(host)) = url.host() else {
        return false;
    };
    let local = host == "localhost" || host.ends_with(".localhost");
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return false;
    }
    if host == rp_id {
        return true;
    }
    let parent = host.strip_suffix(rp_id).is_some_and(|rest| rest.ends_with('.'));
    parent && rp_id.contains('.') && psl::suffix_str(rp_id).is_some_and(|suffix| suffix != rp_id)
}

fn client_data(kind: &str, challenge: &str, origin: &str) -> Result<Vec<u8>, PasskeyError> {
    // Passed on as it came, so it has to be what it says: bytes in base64url.
    let length = from_base64url(challenge).ok_or(PasskeyError::Malformed)?.len();
    if length == 0 || length > 4096 {
        return Err(PasskeyError::Malformed);
    }
    // In this order, without spaces: sites may compare it as text.
    Ok(format!(
        r#"{{"type":"{kind}","challenge":"{challenge}","origin":{},"crossOrigin":false}}"#,
        serde_json::to_string(origin).map_err(|_| PasskeyError::Malformed)?
    )
    .into_bytes())
}

fn authenticator_data(rp_id: &str, flags: u8) -> Vec<u8> {
    let mut data = Sha256::digest(rp_id.as_bytes()).to_vec();
    data.push(flags);
    // The counter: a passkey on several devices has none to keep.
    data.extend([0; 4]);
    data
}

fn new_key() -> (Zeroizing<[u8; 32]>, SigningKey) {
    loop {
        let secret = Zeroizing::new(random_bytes::<32>());
        // All but one in 2^32 are a valid key.
        if let Ok(key) = SigningKey::from_slice(secret.as_slice()) {
            return (secret, key);
        }
    }
}

/// At most `max` characters of a name a site gave.
fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

/// Makes a passkey: what to keep with the login, and the answer for the site.
/// Keep it first: a site that has a passkey nobody kept locks someone out.
pub fn create(request: &CreateRequest, now: &str) -> Result<(Passkey, Created), PasskeyError> {
    if !may_use(&request.origin, &request.rp_id) {
        return Err(PasskeyError::OtherSite);
    }
    let handle = from_base64url(&request.user_id).ok_or(PasskeyError::Malformed)?;
    if handle.is_empty() || handle.len() > 64 {
        return Err(PasskeyError::Malformed);
    }
    let client = client_data("webauthn.create", &request.challenge, &request.origin)?;
    let (secret, key) = new_key();
    let id = random_bytes::<16>();
    let point = key.verifying_key().to_sec1_point(false);
    let point = point.as_bytes();

    let mut data = authenticator_data(&request.rp_id, FLAGS | WITH_KEY);
    data.extend(AAGUID);
    data.extend((id.len() as u16).to_be_bytes());
    data.extend(id);
    // The public key as COSE has it: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}.
    data.extend([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]);
    data.extend(&point[1..33]);
    data.extend([0x22, 0x58, 0x20]);
    data.extend(&point[33..65]);

    // {"fmt": "none", "attStmt": {}, "authData": data} in CBOR.
    let mut attestation = vec![0xa3, 0x63];
    attestation.extend(b"fmt");
    attestation.push(0x64);
    attestation.extend(b"none");
    attestation.push(0x67);
    attestation.extend(b"attStmt");
    attestation.extend([0xa0, 0x68]);
    attestation.extend(b"authData");
    // 148 bytes: one byte says how many.
    attestation.extend([0x58, data.len() as u8]);
    attestation.extend(&data);

    let mut passkey = Passkey::default();
    passkey.credential_id = to_base64url(&id);
    passkey.rp_id = request.rp_id.clone();
    passkey.user_handle = to_base64url(&handle);
    passkey.user_name = clip(&request.user_name, 200);
    passkey.user_display_name = clip(&request.user_display_name, 200);
    passkey.private_key = to_base64url(secret.as_slice());
    passkey.created_at = now.to_string();
    let created = Created {
        credential_id: passkey.credential_id.clone(),
        client_data_json: to_base64url(&client),
        attestation_object: to_base64url(&attestation),
        authenticator_data: to_base64url(&data),
        public_key: to_base64url(&[SPKI.as_slice(), point].concat()),
    };
    Ok((passkey, created))
}

/// Signs in with a passkey: proof for this page, this once.
pub fn sign(passkey: &Passkey, request: &GetRequest) -> Result<Signed, PasskeyError> {
    if request.rp_id != passkey.rp_id || !may_use(&request.origin, &passkey.rp_id) {
        return Err(PasskeyError::OtherSite);
    }
    if request.credential_id != passkey.credential_id {
        return Err(PasskeyError::Malformed);
    }
    let client = client_data("webauthn.get", &request.challenge, &request.origin)?;
    let secret = Zeroizing::new(from_base64url(&passkey.private_key).ok_or(PasskeyError::Key)?);
    let key = SigningKey::from_slice(&secret).map_err(|_| PasskeyError::Key)?;
    let data = authenticator_data(&passkey.rp_id, FLAGS);
    let signature: Signature = key.sign(&[data.as_slice(), &Sha256::digest(&client)].concat());
    Ok(Signed {
        credential_id: passkey.credential_id.clone(),
        client_data_json: to_base64url(&client),
        authenticator_data: to_base64url(&data),
        signature: to_base64url(signature.to_der().as_bytes()),
        user_handle: passkey.user_handle.clone(),
    })
}

#[cfg(test)]
mod tests {
    use p256::ecdsa::signature::Verifier as _;
    use p256::ecdsa::VerifyingKey;

    use super::*;

    fn wanted(origin: &str, rp_id: &str) -> CreateRequest {
        CreateRequest {
            origin: origin.into(),
            rp_id: rp_id.into(),
            rp_name: "Example".into(),
            user_id: "dXNlci0x".into(),
            user_name: "sam@example.nl".into(),
            user_display_name: "Sam".into(),
            challenge: "Y2hhbGxlbmdl".into(),
        }
    }

    fn asked(passkey: &Passkey, origin: &str) -> GetRequest {
        GetRequest {
            origin: origin.into(),
            rp_id: passkey.rp_id.clone(),
            credential_id: passkey.credential_id.clone(),
            challenge: "YW5vdGhlcg".into(),
        }
    }

    #[test]
    fn a_page_only_uses_passkeys_of_its_own_site() {
        for (origin, rp_id) in [
            ("https://example.com", "example.com"),
            ("https://login.example.com", "example.com"),
            ("https://login.example.com", "login.example.com"),
            ("https://example.com:8443", "example.com"),
            ("https://shop.example.co.uk", "example.co.uk"),
            ("https://sam.github.io", "sam.github.io"),
            ("http://localhost:5173", "localhost"),
        ] {
            assert!(may_use(origin, rp_id), "{origin} {rp_id}");
        }
        for (origin, rp_id) in [
            ("https://example.com", "login.example.com"),
            ("https://example.com", "other.com"),
            ("https://notexample.com", "example.com"),
            ("https://example.com.evil.net", "example.com"),
            // Nobody's to own: every site under it would share.
            ("https://example.com", "com"),
            ("https://shop.example.co.uk", "co.uk"),
            ("https://sam.github.io", "github.io"),
            ("http://example.com", "example.com"),
            ("http://localhost.evil.net", "evil.net"),
            ("https://127.0.0.1", "127.0.0.1"),
            ("https://example.com", ""),
            ("https://example.com", ".com"),
            ("https://example.com/", "example.com"),
            ("https://example.com/login", "example.com"),
            ("https://sam@example.com", "example.com"),
            ("null", "example.com"),
            ("file:///tmp/a.html", ""),
        ] {
            assert!(!may_use(origin, rp_id), "{origin} {rp_id}");
        }
    }

    #[test]
    fn a_passkey_signs_what_its_public_key_checks() {
        let (passkey, created) = create(&wanted("https://login.example.com", "example.com"), "now").unwrap();
        let spki = from_base64url(&created.public_key).unwrap();
        let public = VerifyingKey::from_sec1_bytes(&spki[SPKI.len()..]).unwrap();
        let signed = sign(&passkey, &asked(&passkey, "https://example.com")).unwrap();
        let client = from_base64url(&signed.client_data_json).unwrap();
        assert_eq!(
            client,
            br#"{"type":"webauthn.get","challenge":"YW5vdGhlcg","origin":"https://example.com","crossOrigin":false}"#
        );
        let data = from_base64url(&signed.authenticator_data).unwrap();
        assert_eq!(data.len(), 37);
        assert_eq!(data[..32], Sha256::digest(b"example.com")[..]);
        assert_eq!(data[32], 0x1d);
        let message = [data.as_slice(), &Sha256::digest(&client)].concat();
        let signature = Signature::from_der(&from_base64url(&signed.signature).unwrap()).unwrap();
        assert!(public.verify(&message, &signature).is_ok());
        assert_eq!(signed.user_handle, "dXNlci0x");
    }

    #[test]
    fn the_site_gets_the_public_key_and_not_the_private_one() {
        let (passkey, created) = create(&wanted("https://example.com", "example.com"), "now").unwrap();
        let data = from_base64url(&created.authenticator_data).unwrap();
        assert_eq!(data.len(), 37 + 16 + 2 + 16 + 77);
        assert_eq!(data[32], 0x5d);
        assert_eq!(to_base64url(&data[55..71]), passkey.credential_id);
        let attestation = from_base64url(&created.attestation_object).unwrap();
        assert_eq!(attestation[attestation.len() - data.len()..], data[..]);
        assert_eq!(attestation[attestation.len() - data.len() - 1] as usize, data.len());
        assert!(!serde_json::to_string(&created).unwrap().contains(&passkey.private_key));
    }

    #[test]
    fn refuses_another_site_and_what_is_no_request() {
        let (passkey, _) = create(&wanted("https://example.com", "example.com"), "now").unwrap();
        let no = |request: &GetRequest| sign(&passkey, request).unwrap_err();
        assert_eq!(no(&asked(&passkey, "https://evil.net")), PasskeyError::OtherSite);
        let mut other = asked(&passkey, "https://evil.net");
        other.rp_id = "evil.net".into();
        assert_eq!(no(&other), PasskeyError::OtherSite);
        let mut quoted = asked(&passkey, "https://example.com");
        quoted.challenge = r#"a","origin":"https://evil.net"#.into();
        assert_eq!(no(&quoted), PasskeyError::Malformed);
        let mut nameless = wanted("https://example.com", "example.com");
        nameless.user_id = String::new();
        assert_eq!(create(&nameless, "now").unwrap_err(), PasskeyError::Malformed);
        let mut empty = passkey.clone();
        empty.private_key = String::new();
        assert_eq!(
            sign(&empty, &asked(&passkey, "https://example.com")).unwrap_err(),
            PasskeyError::Key
        );
    }
}
