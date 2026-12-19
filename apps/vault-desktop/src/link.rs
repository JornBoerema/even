//! What makes this device one of the vault's own: whose vault it is, the
//! secret key, and the token of this device's vault session. Kept in a file
//! only this user can read, so the app opens at the master password.
//!
//! None of it opens the vault. The secret key is half of what does; the other
//! half is the master password, which is never kept anywhere. The token only
//! tells the API which device is asking.

use std::io::Write as _;
use std::path::PathBuf;

use even_vault_core::secret::{parse_secret_key, SecretKey};
use serde::{Deserialize, Serialize};
use zeroize::Zeroize as _;

use crate::prefs::data_dir;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub email: String,
    pub user_id: String,
    /// As the person reads it: "ABCD-EFGH-…".
    pub secret_key: String,
    /// Empty when the device has the secret key but no vault session (yet).
    #[serde(default)]
    pub token: String,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.secret_key.zeroize();
        self.token.zeroize();
    }
}

impl Link {
    pub fn secret(&self) -> Option<SecretKey> {
        parse_secret_key(&self.secret_key)
    }
}

fn file(name: &str) -> Option<PathBuf> {
    Some(data_dir()?.join(name))
}

fn read(name: &str) -> Option<Link> {
    let link: Link = serde_json::from_slice(&std::fs::read(file(name)?).ok()?).ok()?;
    (link.secret().is_some() && !link.email.is_empty()).then_some(link)
}

/// Writes beside the file and moves it in place, so a crash halfway leaves the old one whole.
fn write(name: &str, link: &Link) -> std::io::Result<()> {
    let path = file(name).ok_or_else(|| std::io::Error::other("no data folder"))?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let beside = path.with_extension("new");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut text = serde_json::to_vec(link).map_err(std::io::Error::other)?;
    let written = options.open(&beside).and_then(|mut file| {
        file.write_all(&text)?;
        file.sync_all()
    });
    text.zeroize();
    written?;
    std::fs::rename(&beside, &path)
}

/// The link of this device, if it has one.
pub fn stored() -> Option<Link> {
    read("device.json")
}

/// Keeps the link, and drops what was waiting for it.
pub fn store(link: &Link) {
    match write("device.json", link) {
        Ok(()) => forget_pending(),
        Err(error) => eprintln!("Could not keep this device's link to the vault: {error}"),
    }
}

/// This device is no longer one of the vault's own.
pub fn forget() {
    for name in ["device.json", "pending.json"] {
        if let Some(path) = file(name) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// A secret key this device just made, kept before the API is told about the
/// lock it belongs to: if the app stops between the two, the key is not lost.
/// Signing in with it works once the lock took, and fails harmlessly if it
/// never did.
pub fn keep_pending(email: &str, user_id: &str, secret_key: &str) {
    let link = Link {
        email: email.to_string(),
        user_id: user_id.to_string(),
        secret_key: secret_key.to_string(),
        token: String::new(),
    };
    if let Err(error) = write("pending.json", &link) {
        eprintln!("Could not keep the new secret key: {error}");
    }
}

pub fn pending() -> Option<Link> {
    read("pending.json")
}

fn forget_pending() {
    if let Some(path) = file("pending.json") {
        let _ = std::fs::remove_file(path);
    }
}

/// An Even session token an earlier version of this app kept on disk. Taken
/// once and removed: Even sessions are no longer kept.
pub fn take_legacy_token() -> Option<String> {
    let path = file("session")?;
    let token = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    let token = token.trim().to_string();
    (!token.is_empty()).then_some(token)
}
