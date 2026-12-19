//! What goes between a device and the API. Sealed values and auth keys only:
//! there is no field here for a password, a title or a web address, and none
//! may be added.

use serde::{Deserialize, Serialize};

/// How the master key is derived from the master password.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KdfParams {
    pub alg: String,
    /// Memory in KiB.
    pub m: u32,
    /// Passes.
    pub t: u32,
    /// Lanes.
    pub p: u32,
    /// Base64, 16 bytes.
    pub salt: String,
    /// `Some(2)`: a vault with its own lock, whose master key is mixed with the secret key. Absent: the master password alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v: Option<u8>,
}

impl KdfParams {
    /// Whether this vault opens with its own lock: e-mail address, master password and secret key.
    pub fn own_lock(&self) -> bool {
        self.v == Some(2)
    }
}

/// What the API keeps for the master password. All of it is replaced when the password changes.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordLock {
    pub kdf: KdfParams,
    /// Base64. The API stores only a hash of it.
    pub auth_key: String,
    pub wrapped_account_key: String,
    /// Only with an own lock: the secret key, sealed with the account key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped_secret_key: Option<String>,
}

/// What the API keeps for the recovery key.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryLock {
    pub auth_key: String,
    pub wrapped_account_key: String,
    /// The recovery key itself, sealed with the account key: an unlocked vault can show it again.
    pub wrapped_recovery_key: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewVault {
    pub id: String,
    pub wrapped_key: String,
}

/// Setting a vault up: `POST /account`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub password: PasswordLock,
    pub recovery: RecoveryLock,
    pub public_key: String,
    pub wrapped_private_key: String,
    pub vault: NewVault,
}

/// Proof for changing a lock: the auth key of the master password or of the recovery key.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proof {
    /// "password" or "recovery".
    pub by: &'static str,
    pub auth_key: String,
}

/// `GET /account`: whether this person has a vault, and how their master key is derived.
#[derive(Clone, Debug, Deserialize)]
pub struct AccountState {
    pub exists: bool,
    #[serde(default)]
    pub unlocked: bool,
    #[serde(default)]
    pub kdf: Option<KdfParams>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedVault {
    pub id: String,
    pub wrapped_key: String,
    pub key_kind: String,
}

/// What the API hands over once a lock is proven.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unlocked {
    pub wrapped_account_key: String,
    pub wrapped_recovery_key: String,
    /// Only for a vault with its own lock.
    #[serde(default)]
    pub wrapped_secret_key: Option<String>,
    pub public_key: String,
    pub wrapped_private_key: String,
    pub vaults: Vec<WrappedVault>,
}

/// `POST /sign-in/start`: how the master key of an e-mail address's vault is derived.
#[derive(Clone, Debug, Deserialize)]
pub struct SignInStart {
    pub kdf: KdfParams,
}

/// Whose vault a device signed in to.
#[derive(Clone, Debug, Deserialize)]
pub struct Owner {
    pub id: String,
    pub email: String,
}

/// `POST /sign-in` and `/sign-in/recover`: a token for this device, and what a proven lock hands over.
#[derive(Clone, Debug, Deserialize)]
pub struct SignedIn {
    pub token: String,
    pub user: Owner,
    #[serde(flatten)]
    pub unlocked: Unlocked,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedItem {
    pub id: String,
    pub vault_id: String,
    pub revision: u32,
    pub data: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

/// Saving an item: `PUT /items/:id`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveItem {
    pub vault_id: String,
    /// 1 for a new item, else one more than the revision this change was made on.
    pub revision: u32,
    pub data: String,
}

/// A login shared by a link (src/share.rs): `POST /shares`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShare {
    pub id: String,
    pub vault_id: String,
    /// Proves that someone has the whole link.
    pub auth_key: String,
    /// The copy, sealed under the link's key.
    pub data: String,
    /// Which item it is a copy of, sealed under the vault's key.
    pub about: String,
    pub hours: u32,
    pub once: bool,
}

/// `GET /shares`: a link as who made it sees it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedLink {
    pub id: String,
    pub vault_id: String,
    pub about: String,
    pub once: bool,
    pub opened_at: Option<String>,
    pub expires_at: String,
}

/// An item with everything a person can put in it stays well under this.
pub const MAX_ITEM_LENGTH: usize = 400_000;
