//! The keys of a vault account, and how they hang together:
//!
//! ```text
//!   master password ──Argon2id──▶ master key ──HKDF──▶ wrap key  (opens the account key)
//!                                                  └──▶ auth key  (proves the password to the API)
//!   recovery key ─────────────────────────HKDF──▶ wrap key and auth key of its own
//!   account key (random)  opens: the private key, each vault's key, the recovery key
//!   vault key (random)    opens: the items in that vault
//! ```
//!
//! The API stores the sealed keys and a hash of each auth key. It never sees
//! the master password, the recovery key, the master key or anything they
//! open. The auth key is a separate branch of the master key: knowing it (or
//! its hash) does not help to open the account key.
//!
//! The key pair (X25519) is for sharing vaults later: a vault's key can then
//! be sealed to a member's public key. Until then nothing depends on it.

use argon2::{Algorithm, Argon2, Params, Version};
use hkdf::Hkdf;
use sha2::Sha256;
use unicode_normalization::UnicodeNormalization as _;
use zeroize::Zeroizing;

use crate::bytes::{from_base64, random_bytes, to_base64, Key};
use crate::recovery::{format_recovery_key, new_recovery_secret, SECRET_LENGTH};
use crate::seal::{open, open_key, seal, SealError, KEY_LENGTH};
use crate::wire::{KdfParams, PasswordLock, RecoveryLock};

/// 64 MiB and 3 passes: well above OWASP's minimum (19 MiB, 2 passes).
pub const KDF_M: u32 = 65536;
pub const KDF_T: u32 = 3;
pub const KDF_P: u32 = 1;

/// What a client accepts from the API, so a tampered answer can't weaken or stall the derivation.
pub fn valid_kdf(kdf: &KdfParams) -> bool {
    kdf.alg == "argon2id"
        && (19456..=1_048_576).contains(&kdf.m)
        && (2..=16).contains(&kdf.t)
        && (1..=4).contains(&kdf.p)
        && kdf.salt.len() == 24
        && kdf.salt.ends_with("==")
        && kdf.salt[..22]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
        && from_base64(&kdf.salt).is_some_and(|salt| salt.len() == 16)
}

fn branch(key: &[u8], purpose: &str) -> Key {
    let mut out = Zeroizing::new([0u8; KEY_LENGTH]);
    Hkdf::<Sha256>::new(None, key)
        .expand(format!("even-vault/v1/{purpose}").as_bytes(), out.as_mut_slice())
        .expect("32 bytes is a valid HKDF length");
    out
}

pub struct DerivedKeys {
    pub wrap_key: Key,
    pub auth_key: Key,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnsupportedKdf;

impl std::fmt::Display for UnsupportedKdf {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Unsupported key derivation")
    }
}

impl std::error::Error for UnsupportedKdf {}

/// The slow step, on purpose: every guess at a password costs this much.
/// Takes about a second and 64 MiB: never on the thread that draws.
pub fn derive_from_password(password: &str, kdf: &KdfParams) -> Result<DerivedKeys, UnsupportedKdf> {
    if !valid_kdf(kdf) {
        return Err(UnsupportedKdf);
    }
    let salt = from_base64(&kdf.salt).ok_or(UnsupportedKdf)?;
    let normalized: Zeroizing<String> = Zeroizing::new(password.nfkc().collect());
    let params = Params::new(kdf.m, kdf.t, kdf.p, Some(KEY_LENGTH)).map_err(|_| UnsupportedKdf)?;
    let mut master_key = Zeroizing::new([0u8; KEY_LENGTH]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(normalized.as_bytes(), &salt, master_key.as_mut_slice())
        .map_err(|_| UnsupportedKdf)?;
    Ok(DerivedKeys {
        wrap_key: branch(master_key.as_slice(), "password-wrap"),
        auth_key: branch(master_key.as_slice(), "password-auth"),
    })
}

/// The recovery key is random already, so it needs no slow step.
pub fn derive_from_recovery(secret: &[u8; SECRET_LENGTH]) -> DerivedKeys {
    DerivedKeys {
        wrap_key: branch(secret, "recovery-wrap"),
        auth_key: branch(secret, "recovery-auth"),
    }
}

/// Where each sealed key belongs; part of what is checked when it is opened.
mod context {
    pub fn account_key_by_password(user_id: &str) -> String {
        format!("account-key/password/{user_id}")
    }
    pub fn account_key_by_recovery(user_id: &str) -> String {
        format!("account-key/recovery/{user_id}")
    }
    pub fn private_key(user_id: &str) -> String {
        format!("private-key/{user_id}")
    }
    pub fn recovery_key(user_id: &str) -> String {
        format!("recovery-key/{user_id}")
    }
    pub fn vault_key(user_id: &str, vault_id: &str) -> String {
        format!("vault-key/{user_id}/{vault_id}")
    }
}

pub struct NewAccount {
    pub password: PasswordLock,
    pub recovery: RecoveryLock,
    pub public_key: String,
    pub wrapped_private_key: String,
    /// For the person, once: "ABCD-EFGH-…". Never sent anywhere.
    pub recovery_key: Zeroizing<String>,
    /// Stays on the device, in memory.
    pub account_key: Key,
}

fn password_lock(user_id: &str, password: &str, account_key: &Key) -> Result<PasswordLock, UnsupportedKdf> {
    let kdf = KdfParams {
        alg: "argon2id".into(),
        m: KDF_M,
        t: KDF_T,
        p: KDF_P,
        salt: to_base64(&random_bytes::<16>()),
    };
    let keys = derive_from_password(password, &kdf)?;
    Ok(PasswordLock {
        auth_key: to_base64(keys.auth_key.as_slice()),
        wrapped_account_key: seal(
            &keys.wrap_key,
            account_key.as_slice(),
            &context::account_key_by_password(user_id),
        ),
        kdf,
    })
}

pub struct NewRecovery {
    pub lock: RecoveryLock,
    pub recovery_key: Zeroizing<String>,
}

fn recovery_lock(user_id: &str, account_key: &Key) -> NewRecovery {
    let secret = new_recovery_secret();
    let keys = derive_from_recovery(&secret);
    NewRecovery {
        lock: RecoveryLock {
            auth_key: to_base64(keys.auth_key.as_slice()),
            wrapped_account_key: seal(
                &keys.wrap_key,
                account_key.as_slice(),
                &context::account_key_by_recovery(user_id),
            ),
            wrapped_recovery_key: seal(account_key, secret.as_slice(), &context::recovery_key(user_id)),
        },
        recovery_key: Zeroizing::new(format_recovery_key(&secret)),
    }
}

/// Sets a vault account up: new keys, sealed under a new master password and a new recovery key.
pub fn create_account(user_id: &str, password: &str) -> Result<NewAccount, UnsupportedKdf> {
    let account_key: Key = Zeroizing::new(random_bytes());
    let private_key: Key = Zeroizing::new(random_bytes());
    let recovery = recovery_lock(user_id, &account_key);
    Ok(NewAccount {
        password: password_lock(user_id, password, &account_key)?,
        recovery: recovery.lock,
        public_key: to_base64(&public_key_of(&private_key)),
        wrapped_private_key: seal(&account_key, private_key.as_slice(), &context::private_key(user_id)),
        recovery_key: recovery.recovery_key,
        account_key,
    })
}

/// The public half of an X25519 key pair.
pub fn public_key_of(private_key: &[u8; 32]) -> [u8; 32] {
    x25519_dalek::x25519(*private_key, x25519_dalek::X25519_BASEPOINT_BYTES)
}

/// Opens the account key with keys derived from the master password. `SealError` on a wrong password.
pub fn open_account_key(user_id: &str, wrap_key: &Key, wrapped_account_key: &str) -> Result<Key, SealError> {
    open_key(
        wrap_key,
        wrapped_account_key,
        &context::account_key_by_password(user_id),
    )
}

/// The same, with the recovery key.
pub fn open_account_key_by_recovery(
    user_id: &str,
    wrap_key: &Key,
    wrapped_account_key: &str,
) -> Result<Key, SealError> {
    open_key(
        wrap_key,
        wrapped_account_key,
        &context::account_key_by_recovery(user_id),
    )
}

/// A new master password over the same account key: the vaults and items stay as they are.
pub fn change_password(user_id: &str, new_password: &str, account_key: &Key) -> Result<PasswordLock, UnsupportedKdf> {
    password_lock(user_id, new_password, account_key)
}

/// A new recovery key; the old one stops working once the API has this.
pub fn renew_recovery_key(user_id: &str, account_key: &Key) -> NewRecovery {
    recovery_lock(user_id, account_key)
}

/// Shows the recovery key of an unlocked vault again.
pub fn read_recovery_key(
    user_id: &str,
    account_key: &Key,
    wrapped_recovery_key: &str,
) -> Result<Zeroizing<String>, SealError> {
    let secret = open(account_key, wrapped_recovery_key, &context::recovery_key(user_id))?;
    let secret: [u8; SECRET_LENGTH] = secret.as_slice().try_into().map_err(|_| SealError)?;
    let secret = Zeroizing::new(secret);
    Ok(Zeroizing::new(format_recovery_key(&secret)))
}

/// Opens the private key of the account's key pair.
pub fn open_private_key(user_id: &str, account_key: &Key, wrapped_private_key: &str) -> Result<Key, SealError> {
    open_key(account_key, wrapped_private_key, &context::private_key(user_id))
}

pub struct NewVaultKey {
    pub vault_key: Key,
    pub wrapped_key: String,
}

/// A key for a new vault, sealed for its owner.
pub fn create_vault_key(user_id: &str, vault_id: &str, account_key: &Key) -> NewVaultKey {
    let vault_key: Key = Zeroizing::new(random_bytes());
    let wrapped_key = seal(
        account_key,
        vault_key.as_slice(),
        &context::vault_key(user_id, vault_id),
    );
    NewVaultKey { vault_key, wrapped_key }
}

pub fn open_vault_key(user_id: &str, vault_id: &str, account_key: &Key, wrapped_key: &str) -> Result<Key, SealError> {
    open_key(account_key, wrapped_key, &context::vault_key(user_id, vault_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bytes::key_from_base64;
    use crate::recovery::parse_recovery_key;

    /// The smallest derivation the app accepts, so the tests stay quick.
    fn quick() -> KdfParams {
        KdfParams {
            alg: "argon2id".into(),
            m: 19456,
            t: 2,
            p: 1,
            salt: to_base64(&[7u8; 16]),
        }
    }

    #[test]
    fn opens_with_the_master_password_and_not_with_another() {
        let account = create_account("user-1", "correct horse battery").unwrap();
        let good = derive_from_password("correct horse battery", &account.password.kdf).unwrap();
        assert_eq!(to_base64(good.auth_key.as_slice()), account.password.auth_key);
        assert_eq!(
            open_account_key("user-1", &good.wrap_key, &account.password.wrapped_account_key).unwrap(),
            account.account_key
        );
        let bad = derive_from_password("correct horse batterx", &account.password.kdf).unwrap();
        assert_ne!(to_base64(bad.auth_key.as_slice()), account.password.auth_key);
        assert!(open_account_key("user-1", &bad.wrap_key, &account.password.wrapped_account_key).is_err());
        // Another person's sealed key can't be put in this one's place.
        assert!(open_account_key("user-2", &good.wrap_key, &account.password.wrapped_account_key).is_err());
        // The auth key is kept apart from the key that opens the vault.
        let auth = key_from_base64(&account.password.auth_key).unwrap();
        assert!(open_account_key("user-1", &auth, &account.password.wrapped_account_key).is_err());
    }

    #[test]
    fn opens_with_the_recovery_key() {
        let account = create_account("user-1", "correct horse battery").unwrap();
        let secret = parse_recovery_key(&account.recovery_key).unwrap();
        let keys = derive_from_recovery(&secret);
        assert_eq!(to_base64(keys.auth_key.as_slice()), account.recovery.auth_key);
        assert_eq!(
            open_account_key_by_recovery("user-1", &keys.wrap_key, &account.recovery.wrapped_account_key).unwrap(),
            account.account_key
        );
        assert_eq!(
            read_recovery_key("user-1", &account.account_key, &account.recovery.wrapped_recovery_key).unwrap(),
            account.recovery_key
        );
        let renewed = renew_recovery_key("user-1", &account.account_key);
        assert_ne!(renewed.recovery_key, account.recovery_key);
        assert!(open_account_key_by_recovery("user-1", &keys.wrap_key, &renewed.lock.wrapped_account_key).is_err());
    }

    #[test]
    fn changes_the_master_password_without_touching_the_account_key() {
        let account = create_account("user-1", "old password here").unwrap();
        let lock = change_password("user-1", "new password here", &account.account_key).unwrap();
        assert_ne!(lock.kdf.salt, account.password.kdf.salt);
        let keys = derive_from_password("new password here", &lock.kdf).unwrap();
        assert_eq!(
            open_account_key("user-1", &keys.wrap_key, &lock.wrapped_account_key).unwrap(),
            account.account_key
        );
        let old = derive_from_password("old password here", &lock.kdf).unwrap();
        assert!(open_account_key("user-1", &old.wrap_key, &lock.wrapped_account_key).is_err());
    }

    #[test]
    fn sends_nothing_that_holds_the_password_or_the_account_key_in_the_clear() {
        let account = create_account("user-1", "correct horse battery").unwrap();
        let wire = format!(
            "{}{}{}{}",
            serde_json::to_string(&account.password).unwrap(),
            serde_json::to_string(&account.recovery).unwrap(),
            account.public_key,
            account.wrapped_private_key
        );
        assert!(!wire.contains("correct horse"));
        assert!(!wire.contains(&to_base64(account.account_key.as_slice())));
        assert!(!wire.contains(account.recovery_key.as_str()));
    }

    #[test]
    fn the_same_password_written_two_ways_is_one_password() {
        // "é" as one character and as "e" with a combining accent; a ligature and its letters.
        let one = derive_from_password("caf\u{e9} \u{fb01}n", &quick()).unwrap();
        let other = derive_from_password("cafe\u{301} fin", &quick()).unwrap();
        assert_eq!(one.auth_key, other.auth_key);
    }

    #[test]
    fn refuses_weakened_or_absurd_derivation_settings() {
        let with = |change: fn(&mut KdfParams)| {
            let mut kdf = quick();
            change(&mut kdf);
            valid_kdf(&kdf)
        };
        assert!(valid_kdf(&quick()));
        assert!(!with(|kdf| kdf.m = 8));
        assert!(!with(|kdf| kdf.t = 1));
        assert!(!with(|kdf| kdf.m = 1 << 30));
        assert!(!with(|kdf| kdf.salt = String::new()));
        assert!(!with(|kdf| kdf.alg = "pbkdf2".into()));
        assert!(derive_from_password("x", &KdfParams { m: 8, ..quick() }).is_err());
    }

    #[test]
    fn seals_a_vault_key_for_its_owner() {
        let account_key: Key = Zeroizing::new([7; 32]);
        let made = create_vault_key("user-1", "vault-1", &account_key);
        assert_eq!(
            open_vault_key("user-1", "vault-1", &account_key, &made.wrapped_key).unwrap(),
            made.vault_key
        );
        assert!(open_vault_key("user-1", "vault-2", &account_key, &made.wrapped_key).is_err());
    }
}
