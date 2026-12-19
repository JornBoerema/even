//! The open vault. Keys and opened items live here, in memory, and nowhere
//! else: not on disk, not in the preferences, not in a log. Locking drops this
//! and wipes them; so does quitting the app.
//!
//! The calls to the API block: the free functions here run on the background
//! executor, and what they bring back is taken in on the main thread by the
//! [`Vault`]'s own methods.
//!
//! The vault has its own lock: it opens with the e-mail address of its owner,
//! the master password and the secret key this device keeps (src/link.rs),
//! and no Even session comes into it. An Even session is used twice at most,
//! both times to end up at that lock: to set a vault up ([`setup`]), and to
//! move a vault from before the lock of its own ([`move_in`], [`recover_in`]).

use std::sync::{Arc, Mutex};

use chrono::{Datelike as _, SecondsFormat, Utc};
use even_vault_core::bytes::{to_base64, Key};
use even_vault_core::items::{open_content, seal_group, seal_item, Content, Group, ItemError, Kind, VaultItem};
use even_vault_core::keys;
use even_vault_core::recovery::parse_recovery_key;
use even_vault_core::secret::{format_secret_key, new_secret_key, SecretKey};
use even_vault_core::wire::{
    AccountState, KdfParams, NewVault, Owner, Proof, SaveItem, SealedItem, Setup, SignInStart, SignedIn, Unlocked,
    MAX_ITEM_LENGTH,
};
use serde_json::{json, Value};
use zeroize::Zeroizing;

use crate::api::{self, Client, Method, User};
use crate::i18n::{self, t};
use crate::link::Link;

#[derive(Clone, Debug)]
pub enum Error {
    /// The master password, the secret key or the recovery key was not right.
    WrongKey,
    /// This vault has its own lock already: it opens with its secret key, not through Even.
    Moved,
    /// The API is older than this app: it knows nothing of a vault's own lock yet.
    NotReady,
    /// Another device changed this item first; the newer one is shown now.
    Conflict,
    /// The API wants the master password proven again.
    Locked,
    /// More in an item than it can hold.
    TooLong,
    /// A key that didn't open what it should: the vault's own data is damaged.
    Damaged,
    Api(api::Error),
}

impl From<api::Error> for Error {
    fn from(error: api::Error) -> Self {
        match error.status() {
            Some(423) => Error::Locked,
            _ => Error::Api(error),
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::WrongKey => f.write_str(t("That master password isn't right.", "Dat hoofdwachtwoord klopt niet.")),
            Error::Conflict => f.write_str(t(
                "This item was changed on another device. The newer version is shown; your change was not saved.",
                "Dit item is op een ander apparaat gewijzigd. Je ziet nu de nieuwere versie; jouw wijziging is niet opgeslagen.",
            )),
            Error::Moved => f.write_str(t(
                "This vault has its own lock already. Sign in with your e-mail address, your secret key and your master password.",
                "Deze kluis heeft al een eigen slot. Log in met je e-mailadres, je geheime sleutel en je hoofdwachtwoord.",
            )),
            Error::NotReady => f.write_str(t(
                "Even's servers don't know this version of Even inloggen yet, so nothing was changed. Try again after the next update of Even.",
                "De servers van Even kennen deze versie van Even inloggen nog niet, dus er is niets gewijzigd. Probeer het opnieuw na de volgende update van Even.",
            )),
            Error::Locked => f.write_str(t("Your vault is locked.", "Je kluis is op slot.")),
            Error::TooLong => f.write_str(t("There is too much in this item to save it.", "Er staat te veel in dit item om het op te slaan.")),
            Error::Damaged => f.write_str(t(
                "Your vault's keys couldn't be opened on this device.",
                "De sleutels van je kluis konden op dit apparaat niet worden geopend.",
            )),
            Error::Api(error) => error.fmt(f),
        }
    }
}

/// The vault's routes, and what proves the master password to the API again.
///
/// The API lets a device read the vault for half a day after the master
/// password was proven, then asks again. A vault set never to lock by itself
/// proves it again with the auth key kept here, in memory like the keys; any
/// other locks. A master password changed elsewhere in the meantime is
/// refused, and locks here too.
#[derive(Clone)]
pub struct Remote {
    client: Client,
    proof: Arc<Mutex<Option<Zeroizing<String>>>>,
}

impl Remote {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            proof: Arc::new(Mutex::new(None)),
        }
    }

    /// The API as this device asks it, for a request the tests make by hand.
    #[cfg(test)]
    pub fn client(&self) -> &Client {
        &self.client
    }

    /// Keeps the proof of a master password just typed (`Some`), or drops what was kept.
    pub fn keep_proof(&self, auth_key: Option<String>) {
        if let Ok(mut proof) = self.proof.lock() {
            *proof = auth_key.map(Zeroizing::new);
        }
    }

    fn reopen(&self) -> bool {
        let Some(proof) = self.proof.lock().ok().and_then(|proof| proof.clone()) else {
            return false;
        };
        self.client
            .send(
                Method::Post,
                "/api/vault/unlock",
                Some(json!({ "authKey": proof.as_str() })),
            )
            .is_ok()
    }

    fn send(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, api::Error> {
        self.client.send(method, &format!("/api/vault{path}"), body)
    }

    /// A request of the open vault, asked once more when the API wanted the master password proven again.
    pub(crate) fn ask(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, api::Error> {
        match self.send(method, path, body.clone()) {
            Err(error) if error.status() == Some(423) && self.reopen() => self.send(method, path, body),
            answer => answer,
        }
    }
}

/// An item of the vault, opened.
#[derive(Clone, Debug)]
pub struct Entry {
    pub id: String,
    pub vault_id: String,
    pub revision: u32,
    /// `None` when it could not be opened: a damaged item, or one sealed some other way.
    pub item: Option<VaultItem>,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

/// A group of items, opened: a vault in the sidebar.
#[derive(Clone, Debug)]
pub struct GroupEntry {
    pub id: String,
    vault_id: String,
    revision: u32,
    pub title: String,
    /// In the bin: its items are in no group, until it is put back.
    deleted: bool,
}

/// An item or a group, as the API's sealed value turned out to be.
enum Opening {
    Entry(Box<Entry>),
    Group(GroupEntry),
}

pub struct Vault {
    user_id: String,
    kdf: KdfParams,
    account_key: Key,
    /// The half of the lock this device keeps; `None` only for a vault that still opens through Even.
    secret_key: Option<SecretKey>,
    wrapped_recovery_key: String,
    vault_keys: Vec<(String, Key)>,
    pub entries: Vec<Entry>,
    groups: Vec<GroupEntry>,
}

/// What a change of a lock needs off the main thread: the account key travels
/// in a copy that is wiped when the change is done.
pub struct LockKeys {
    user_id: String,
    kdf: KdfParams,
    account_key: Key,
    secret_key: Option<SecretKey>,
}

/// A vault that opened through its own lock, and what this device keeps to open it again.
pub struct Opened {
    pub remote: Remote,
    pub owner: Owner,
    token: String,
    secret_key: SecretKey,
    pub vault: Vault,
}

impl Opened {
    /// What makes this device one of the vault's own (src/link.rs).
    pub fn link(&self) -> Link {
        Link {
            email: self.owner.email.clone(),
            user_id: self.owner.id.clone(),
            secret_key: format_secret_key(&self.secret_key).to_string(),
            token: self.token.clone(),
        }
    }
}

/// A saved item on its way to the API: sealed already.
pub struct Pending {
    id: String,
    body: SaveItem,
}

/// Whether this person has a vault, and how their master key is derived.
pub fn account(remote: &Remote) -> Result<AccountState, Error> {
    Ok(api::parse(remote.send(Method::Get, "/account", None)?)?)
}

pub(crate) fn value(body: &impl serde::Serialize) -> Result<Option<Value>, Error> {
    serde_json::to_value(body)
        .map(Some)
        .map_err(|_| Error::Api(api::Error::Unexpected))
}

/// A refusal to a proof: wrong (403), or made for a door this vault no longer has (409).
fn wrong_key(error: api::Error) -> Error {
    match &error {
        api::Error::Refused { status: 403, .. } => Error::WrongKey,
        api::Error::Refused { status: 409, body, .. } if body["moved"] == true => Error::Moved,
        _ => error.into(),
    }
}

fn fetch(remote: &Remote) -> Result<Vec<SealedItem>, Error> {
    #[derive(serde::Deserialize)]
    struct Items {
        items: Vec<SealedItem>,
    }
    let items: Items = api::parse(remote.ask(Method::Get, "/items", None)?)?;
    Ok(items.items)
}

/// Takes what the API hands over once a lock is proven, and opens it with the account key.
fn enter(
    remote: &Remote,
    user_id: &str,
    kdf: KdfParams,
    account_key: Key,
    secret_key: Option<SecretKey>,
    unlocked: Unlocked,
) -> Result<Vault, Error> {
    let mut vault_keys = Vec::new();
    for vault in &unlocked.vaults {
        if vault.key_kind == "account" {
            let key = keys::open_vault_key(user_id, &vault.id, &account_key, &vault.wrapped_key)
                .map_err(|_| Error::Damaged)?;
            vault_keys.push((vault.id.clone(), key));
        }
    }
    let mut vault = Vault {
        user_id: user_id.to_string(),
        kdf,
        account_key,
        secret_key,
        wrapped_recovery_key: unlocked.wrapped_recovery_key,
        vault_keys,
        entries: Vec::new(),
        groups: Vec::new(),
    };
    vault.replace_all(fetch(remote)?);
    Ok(vault)
}

// ─── The vault's own lock ────────────────────────────────────────────────────

fn tidy(email: &str) -> String {
    email.trim().to_lowercase()
}

/// How the master key of this address's vault is derived. An address without
/// a vault gets an answer that looks the same; the proof then fails.
fn start(door: &Client, email: &str) -> Result<KdfParams, Error> {
    let start: SignInStart = api::parse(door.send(
        Method::Post,
        "/api/vault/sign-in/start",
        Some(json!({ "email": email })),
    )?)?;
    // Only a lock with a secret key is ever proven this way: anything else is not the API's answer.
    if !start.kdf.own_lock() || !keys::valid_kdf(&start.kdf) {
        return Err(Error::Damaged);
    }
    Ok(start.kdf)
}

/// Whether the API knows a vault's own lock. Asked before a lock is made or
/// replaced: an API from before it would take the new lock in, drop the parts it
/// does not know (the secret key, and that the lock needs one) and keep a lock
/// that nothing opens any more. An older API has no door, so it asks who is there.
fn ready(door: &Client, email: &str) -> Result<(), Error> {
    match start(door, &tidy(email)) {
        Ok(_) => Ok(()),
        Err(Error::Damaged) => Err(Error::NotReady),
        Err(Error::Api(api::Error::SignedOut)) => Err(Error::NotReady),
        Err(Error::Api(error)) if matches!(error.status(), Some(403..=405)) => Err(Error::NotReady),
        Err(error) => Err(error),
    }
}

/// Proves the lock at the door: the answer is a vault session for this device.
fn prove(door: &Client, email: &str, auth_key: &str) -> Result<SignedIn, Error> {
    Ok(api::parse(
        door.send(
            Method::Post,
            "/api/vault/sign-in",
            Some(json!({ "email": email, "authKey": auth_key })),
        )
        .map_err(wrong_key)?,
    )?)
}

/// Through the door with an account key that is open already.
fn come_in(
    door: &Client,
    signed: SignedIn,
    kdf: KdfParams,
    account_key: Key,
    secret_key: SecretKey,
    proof: Option<String>,
) -> Result<Opened, Error> {
    let remote = Remote::new(door.with_token(&signed.token));
    let vault = enter(
        &remote,
        &signed.user.id,
        kdf,
        account_key,
        Some(secret_key.clone()),
        signed.unlocked,
    )?;
    remote.keep_proof(proof);
    Ok(Opened {
        remote,
        owner: signed.user,
        token: signed.token,
        secret_key,
        vault,
    })
}

/// Signs a device in that has no vault session: the e-mail address, the
/// secret key and the master password. The slow step: about a second.
pub fn sign_in(
    door: &Client,
    email: &str,
    secret_key: &SecretKey,
    password: &str,
    keep_proof: bool,
) -> Result<Opened, Error> {
    let email = tidy(email);
    let kdf = start(door, &email)?;
    let derived = keys::derive_from_password(password, &kdf, Some(secret_key)).map_err(|_| Error::Damaged)?;
    let auth_key = to_base64(derived.auth_key.as_slice());
    let signed = prove(door, &email, &auth_key)?;
    let account_key = keys::open_account_key(&signed.user.id, &derived.wrap_key, &signed.unlocked.wrapped_account_key)
        .map_err(|_| Error::WrongKey)?;
    come_in(
        door,
        signed,
        kdf,
        account_key,
        secret_key.clone(),
        keep_proof.then_some(auth_key),
    )
}

/// Opens the vault on a device that is one of its own: the master password.
/// A device whose vault session ran out signs in again with the same
/// password and the secret key it keeps, unseen.
pub fn unlock(door: &Client, link: &Link, password: &str, keep_proof: bool) -> Result<Opened, Error> {
    let secret_key = link.secret().ok_or(Error::Damaged)?;
    let again = || sign_in(door, &link.email, &secret_key, password, keep_proof);
    if link.token.is_empty() {
        return again();
    }
    let remote = Remote::new(door.with_token(&link.token));
    let kdf = match account(&remote) {
        Ok(AccountState { kdf: Some(kdf), .. }) if kdf.own_lock() => kdf,
        Ok(_) | Err(Error::Api(api::Error::SignedOut)) => return again(),
        Err(error) => return Err(error),
    };
    let derived = keys::derive_from_password(password, &kdf, Some(&secret_key)).map_err(|_| Error::Damaged)?;
    let auth_key = to_base64(derived.auth_key.as_slice());
    let unlocked: Unlocked = match remote.send(Method::Post, "/unlock", Some(json!({ "authKey": auth_key }))) {
        Ok(answer) => api::parse(answer)?,
        Err(api::Error::SignedOut) => return again(),
        Err(error) => return Err(wrong_key(error)),
    };
    let account_key = keys::open_account_key(&link.user_id, &derived.wrap_key, &unlocked.wrapped_account_key)
        .map_err(|_| Error::WrongKey)?;
    let vault = enter(
        &remote,
        &link.user_id,
        kdf,
        account_key,
        Some(secret_key.clone()),
        unlocked,
    )?;
    remote.keep_proof(keep_proof.then_some(auth_key));
    Ok(Opened {
        remote,
        owner: Owner {
            id: link.user_id.clone(),
            email: link.email.clone(),
        },
        token: link.token.clone(),
        secret_key,
        vault,
    })
}

/// Forgot the master password, or lost the secret key: the e-mail address and
/// the recovery key open the vault. A new master password goes on it, the
/// secret key comes back out of the vault, and the recovery key is replaced.
/// Answers the new recovery key.
pub fn recover(
    door: &Client,
    email: &str,
    recovery_key: &str,
    new_password: &str,
    keep_proof: bool,
) -> Result<(Opened, Zeroizing<String>), Error> {
    let email = tidy(email);
    let secret = parse_recovery_key(recovery_key).ok_or(Error::WrongKey)?;
    let derived = keys::derive_from_recovery(&secret);
    let proof = Proof {
        by: "recovery",
        auth_key: to_base64(derived.auth_key.as_slice()),
    };
    let mut signed: SignedIn = api::parse(
        door.send(
            Method::Post,
            "/api/vault/sign-in/recover",
            Some(json!({ "email": email, "authKey": proof.auth_key })),
        )
        .map_err(wrong_key)?,
    )?;
    let user_id = signed.user.id.clone();
    let account_key =
        keys::open_account_key_by_recovery(&user_id, &derived.wrap_key, &signed.unlocked.wrapped_account_key)
            .map_err(|_| Error::WrongKey)?;
    let wrapped_secret_key = signed.unlocked.wrapped_secret_key.clone().ok_or(Error::Damaged)?;
    let secret_key = keys::open_secret_key(&user_id, &account_key, &wrapped_secret_key).map_err(|_| Error::Damaged)?;
    let remote = Remote::new(door.with_token(&signed.token));
    let password =
        keys::change_password(&user_id, new_password, &account_key, Some(&secret_key)).map_err(|_| Error::Damaged)?;
    remote
        .send(
            Method::Put,
            "/password",
            value(&json!({ "proof": proof, "password": password }))?,
        )
        .map_err(wrong_key)?;
    // Only now, with the new master password in place: if this fails the old recovery key still works.
    let renewed = keys::renew_recovery_key(&user_id, &account_key);
    remote
        .send(
            Method::Put,
            "/recovery",
            value(&json!({ "proof": proof, "recovery": renewed.lock }))?,
        )
        .map_err(wrong_key)?;
    signed.unlocked.wrapped_recovery_key = renewed.lock.wrapped_recovery_key.clone();
    let opened = come_in(
        door,
        signed,
        password.kdf.clone(),
        account_key,
        secret_key,
        keep_proof.then(|| password.auth_key.clone()),
    )?;
    Ok((opened, renewed.recovery_key))
}

/// This device leaves the vault: its vault session ends at the API. The app
/// forgets its link either way.
pub fn sign_out(remote: &Remote) {
    remote.keep_proof(None);
    let _ = remote.send(Method::Post, "/sign-out", None);
}

// ─── With an Even session: towards the vault's own lock ──────────────────────

/// Sets a vault up for who is signed in to Even, with its own lock from the
/// start. Answers it open, with the recovery key to show once.
///
/// `keep` gets the new secret key before the API hears of the lock, so the
/// key survives the app stopping halfway.
pub fn setup(
    even: &Remote,
    door: &Client,
    user: &User,
    password: &str,
    keep_proof: bool,
    keep: impl Fn(&SecretKey),
) -> Result<(Opened, Zeroizing<String>), Error> {
    ready(door, &user.email)?;
    let secret_key = new_secret_key();
    let account = keys::create_account(&user.id, password, Some(&secret_key)).map_err(|_| Error::Damaged)?;
    let vault_id = uuid::Uuid::new_v4().to_string();
    let vault = keys::create_vault_key(&user.id, &vault_id, &account.account_key);
    let body = Setup {
        password: account.password.clone(),
        recovery: account.recovery.clone(),
        public_key: account.public_key.clone(),
        wrapped_private_key: account.wrapped_private_key.clone(),
        vault: NewVault {
            id: vault_id,
            wrapped_key: vault.wrapped_key,
        },
    };
    keep(&secret_key);
    even.send(Method::Post, "/account", value(&body)?)?;
    let signed = prove(door, &tidy(&user.email), &account.password.auth_key)?;
    let opened = come_in(
        door,
        signed,
        account.password.kdf.clone(),
        account.account_key.clone(),
        secret_key,
        keep_proof.then(|| account.password.auth_key.clone()),
    )?;
    // The Even session did its one job.
    let _ = even.client.sign_out();
    Ok((opened, account.recovery_key.clone()))
}

/// Moves a vault that opened through Even to its own lock: the master
/// password opens it one last time that way, a secret key is made, and the
/// lock is replaced by one that needs both. The master password stays the same.
pub fn move_in(
    even: &Remote,
    door: &Client,
    user: &User,
    kdf: &KdfParams,
    password: &str,
    keep_proof: bool,
    keep: impl Fn(&SecretKey),
) -> Result<Opened, Error> {
    if kdf.own_lock() {
        return Err(Error::Moved);
    }
    ready(door, &user.email)?;
    let derived = keys::derive_from_password(password, kdf, None).map_err(|_| Error::Damaged)?;
    let proof = Proof {
        by: "password",
        auth_key: to_base64(derived.auth_key.as_slice()),
    };
    let unlocked: Unlocked = api::parse(
        even.send(Method::Post, "/unlock", Some(json!({ "authKey": proof.auth_key })))
            .map_err(wrong_key)?,
    )?;
    let account_key = keys::open_account_key(&user.id, &derived.wrap_key, &unlocked.wrapped_account_key)
        .map_err(|_| Error::WrongKey)?;
    let secret_key = new_secret_key();
    let lock =
        keys::change_password(&user.id, password, &account_key, Some(&secret_key)).map_err(|_| Error::Damaged)?;
    keep(&secret_key);
    even.send(
        Method::Put,
        "/password",
        value(&json!({ "proof": proof, "password": lock }))?,
    )
    .map_err(wrong_key)?;
    let signed = prove(door, &tidy(&user.email), &lock.auth_key)?;
    let opened = come_in(
        door,
        signed,
        lock.kdf.clone(),
        account_key,
        secret_key,
        keep_proof.then(|| lock.auth_key.clone()),
    )?;
    let _ = even.client.sign_out();
    Ok(opened)
}

/// Deletes a vault from before the lock of its own, with everything in it, for
/// who would rather start again than move it (or lost both ways into it). A
/// new vault is set up next, with [`setup`]. Nothing brings the old one back.
pub fn start_over(even: &Remote, door: &Client, user: &User) -> Result<(), Error> {
    // An API from before the own lock could delete nothing, and could set nothing up after.
    ready(door, &user.email)?;
    even.send(Method::Delete, "/account", None).map_err(wrong_key)?;
    Ok(())
}

/// The same move for who forgot the master password: the recovery key opens
/// the vault through Even one last time, and a new master password goes on it
/// together with a secret key. Answers the new recovery key.
pub fn recover_in(
    even: &Remote,
    door: &Client,
    user: &User,
    recovery_key: &str,
    new_password: &str,
    keep_proof: bool,
    keep: impl Fn(&SecretKey),
) -> Result<(Opened, Zeroizing<String>), Error> {
    ready(door, &user.email)?;
    let secret = parse_recovery_key(recovery_key).ok_or(Error::WrongKey)?;
    let derived = keys::derive_from_recovery(&secret);
    let proof = Proof {
        by: "recovery",
        auth_key: to_base64(derived.auth_key.as_slice()),
    };
    let unlocked: Unlocked = api::parse(
        even.send(Method::Post, "/recover", Some(json!({ "authKey": proof.auth_key })))
            .map_err(wrong_key)?,
    )?;
    let account_key = keys::open_account_key_by_recovery(&user.id, &derived.wrap_key, &unlocked.wrapped_account_key)
        .map_err(|_| Error::WrongKey)?;
    let secret_key = new_secret_key();
    let lock =
        keys::change_password(&user.id, new_password, &account_key, Some(&secret_key)).map_err(|_| Error::Damaged)?;
    keep(&secret_key);
    even.send(
        Method::Put,
        "/password",
        value(&json!({ "proof": proof, "password": lock }))?,
    )
    .map_err(wrong_key)?;
    let signed = prove(door, &tidy(&user.email), &lock.auth_key)?;
    let mut opened = come_in(
        door,
        signed,
        lock.kdf.clone(),
        account_key.clone(),
        secret_key,
        keep_proof.then(|| lock.auth_key.clone()),
    )?;
    // The old recovery key is replaced last, through the vault's own lock: if this fails it still works.
    let renewed = keys::renew_recovery_key(&user.id, &account_key);
    opened
        .remote
        .send(
            Method::Put,
            "/recovery",
            value(&json!({ "proof": proof, "recovery": renewed.lock }))?,
        )
        .map_err(wrong_key)?;
    opened.vault.recovery_renewed(renewed.lock.wrapped_recovery_key.clone());
    let _ = even.client.sign_out();
    Ok((opened, renewed.recovery_key))
}

/// Tells the API to forget that this device proved the master password. If
/// this doesn't arrive, the API's own time limit does it.
pub fn lock(remote: &Remote) {
    remote.keep_proof(None);
    let _ = remote.send(Method::Post, "/lock", None);
}

/// Reads the items again: when the window comes back, and after another device's change.
pub fn items(remote: &Remote) -> Result<Vec<SealedItem>, Error> {
    fetch(remote)
}

/// Sends a sealed item. On a conflict the newer one comes back with the error.
// The error carries the API's whole answer; it is made once per failed save, not in a loop.
#[allow(clippy::result_large_err)]
pub fn save(remote: &Remote, pending: &Pending) -> Result<SealedItem, (Error, Option<SealedItem>)> {
    #[derive(serde::Deserialize)]
    struct Saved {
        item: SealedItem,
    }
    let body = value(&pending.body).map_err(|error| (error, None))?;
    match remote.ask(Method::Put, &format!("/items/{}", pending.id), body) {
        Ok(answer) => api::parse::<Saved>(answer)
            .map(|saved| saved.item)
            .map_err(|error| (error.into(), None)),
        Err(api::Error::Refused { status: 409, body, .. }) if body.get("item").is_some() => {
            Err((Error::Conflict, serde_json::from_value(body["item"].clone()).ok()))
        }
        Err(error) => Err((error.into(), None)),
    }
}

pub fn trash(remote: &Remote, id: &str) -> Result<(), Error> {
    remote.ask(Method::Post, &format!("/items/{id}/trash"), None)?;
    Ok(())
}

pub fn restore(remote: &Remote, id: &str) -> Result<(), Error> {
    remote.ask(Method::Post, &format!("/items/{id}/restore"), None)?;
    Ok(())
}

/// For good; only from the bin.
pub fn remove(remote: &Remote, id: &str) -> Result<(), Error> {
    remote.ask(Method::Delete, &format!("/items/{id}"), None)?;
    Ok(())
}

fn proof_by_password(keys: &LockKeys, password: &str) -> Result<Proof, Error> {
    let derived =
        keys::derive_from_password(password, &keys.kdf, keys.secret_key.as_ref()).map_err(|_| Error::Damaged)?;
    Ok(Proof {
        by: "password",
        auth_key: to_base64(derived.auth_key.as_slice()),
    })
}

/// A new master password. Answers how the new master key is derived, for [`Vault::password_changed`].
pub fn change_password(
    remote: &Remote,
    keys: &LockKeys,
    current: &str,
    next: &str,
    keep_proof: bool,
) -> Result<KdfParams, Error> {
    let proof = proof_by_password(keys, current)?;
    let password = keys::change_password(&keys.user_id, next, &keys.account_key, keys.secret_key.as_ref())
        .map_err(|_| Error::Damaged)?;
    remote
        .send(
            Method::Put,
            "/password",
            value(&json!({ "proof": proof, "password": password }))?,
        )
        .map_err(wrong_key)?;
    remote.keep_proof(keep_proof.then(|| password.auth_key.clone()));
    Ok(password.kdf)
}

/// A new recovery key; the old one stops working. Answers the key to show and
/// its sealed copy, for [`Vault::recovery_renewed`].
pub fn renew_recovery_key(
    remote: &Remote,
    keys: &LockKeys,
    password: &str,
) -> Result<(Zeroizing<String>, String), Error> {
    let proof = proof_by_password(keys, password)?;
    let renewed = keys::renew_recovery_key(&keys.user_id, &keys.account_key);
    remote
        .send(
            Method::Put,
            "/recovery",
            value(&json!({ "proof": proof, "recovery": renewed.lock }))?,
        )
        .map_err(wrong_key)?;
    Ok((renewed.recovery_key, renewed.lock.wrapped_recovery_key))
}

impl Vault {
    pub(crate) fn key(&self, vault_id: &str) -> Option<&Key> {
        self.vault_keys
            .iter()
            .find(|(id, _)| id == vault_id)
            .map(|(_, key)| key)
    }

    fn open(&self, sealed: SealedItem) -> Opening {
        let content = self
            .key(&sealed.vault_id)
            .and_then(|key| open_content(key, &sealed.vault_id, &sealed.id, sealed.revision, &sealed.data).ok());
        // An item that can't be opened is shown as such, never dropped silently.
        let item = match content {
            Some(Content::Group(group)) => {
                return Opening::Group(GroupEntry {
                    id: sealed.id,
                    vault_id: sealed.vault_id,
                    revision: sealed.revision,
                    title: group.title,
                    deleted: sealed.deleted_at.is_some(),
                })
            }
            Some(Content::Item(item)) => Some(*item),
            None => None,
        };
        Opening::Entry(Box::new(Entry {
            id: sealed.id,
            vault_id: sealed.vault_id,
            revision: sealed.revision,
            item,
            updated_at: sealed.updated_at,
            deleted_at: sealed.deleted_at,
        }))
    }

    /// Everything the API has, in the place of what was here.
    pub fn replace_all(&mut self, items: Vec<SealedItem>) {
        let opened: Vec<Opening> = items.into_iter().map(|sealed| self.open(sealed)).collect();
        self.entries.clear();
        self.groups.clear();
        for opening in opened {
            match opening {
                Opening::Entry(entry) => self.entries.push(*entry),
                Opening::Group(group) => self.groups.push(group),
            }
        }
    }

    /// One item as the API has it now: saved here, or the newer copy after a conflict.
    pub fn accept(&mut self, sealed: SealedItem) -> String {
        let id = sealed.id.clone();
        let opening = self.open(sealed);
        self.forget(&id);
        match opening {
            Opening::Entry(entry) => self.entries.push(*entry),
            Opening::Group(group) => self.groups.push(group),
        }
        id
    }

    /// The groups, by name.
    pub fn groups(&self) -> Vec<&GroupEntry> {
        let mut groups: Vec<&GroupEntry> = self.groups.iter().filter(|group| !group.deleted).collect();
        groups.sort_by_cached_key(|group| (group.title.to_lowercase(), group.id.clone()));
        groups
    }

    pub fn group(&self, id: &str) -> Option<&GroupEntry> {
        self.groups.iter().find(|group| group.id == id && !group.deleted)
    }

    pub fn entry(&self, id: &str) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    /// Seals a new item (no `entry`) or a change to one, ready to send.
    pub fn prepare(&self, entry: Option<&Entry>, item: &VaultItem) -> Result<Pending, Error> {
        self.seal(
            entry.map(|entry| (&entry.id, &entry.vault_id, entry.revision)),
            |key, vault_id, id, revision| seal_item(key, vault_id, id, revision, item),
        )
    }

    /// The same for a group: a new one (no `id`), or another name for one.
    pub fn prepare_group(&self, id: Option<&str>, title: &str) -> Result<Pending, Error> {
        let kept = match id {
            Some(id) => Some(self.group(id).ok_or(Error::Conflict)?),
            None => None,
        };
        let group = Group {
            title: title.trim().to_string(),
        };
        self.seal(
            kept.map(|kept| (&kept.id, &kept.vault_id, kept.revision)),
            |key, vault_id, id, revision| seal_group(key, vault_id, id, revision, &group),
        )
    }

    /// `kept`: the id, the place and the revision of what is changed.
    fn seal(
        &self,
        kept: Option<(&String, &String, u32)>,
        seal: impl Fn(&Key, &str, &str, u32) -> Result<String, ItemError>,
    ) -> Result<Pending, Error> {
        let (id, vault_id, revision) = match kept {
            Some((id, vault_id, revision)) => (id.clone(), vault_id.clone(), revision + 1),
            None => (
                uuid::Uuid::new_v4().to_string(),
                self.vault_keys.first().map(|(id, _)| id.clone()).ok_or(Error::Locked)?,
                1,
            ),
        };
        let key = self.key(&vault_id).ok_or(Error::Locked)?;
        let data = seal(key, &vault_id, &id, revision).map_err(|error| match error {
            ItemError::Shape => Error::TooLong,
            ItemError::Seal => Error::Damaged,
        })?;
        if data.len() > MAX_ITEM_LENGTH {
            return Err(Error::TooLong);
        }
        Ok(Pending {
            id,
            body: SaveItem {
                vault_id,
                revision,
                data,
            },
        })
    }

    pub fn set_deleted(&mut self, id: &str, deleted: bool) {
        if let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) {
            entry.deleted_at = deleted.then(now_iso);
        }
        if let Some(group) = self.groups.iter_mut().find(|group| group.id == id) {
            group.deleted = deleted;
        }
    }

    pub fn forget(&mut self, id: &str) {
        self.entries.retain(|entry| entry.id != id);
        self.groups.retain(|group| group.id != id);
    }

    /// The recovery key of the open vault, to show again.
    pub fn recovery_key(&self) -> Result<Zeroizing<String>, Error> {
        keys::read_recovery_key(&self.user_id, &self.account_key, &self.wrapped_recovery_key)
            .map_err(|_| Error::Damaged)
    }

    /// The secret key as the person reads it, for the emergency sheet and the next device.
    pub fn secret_key(&self) -> Option<Zeroizing<String>> {
        self.secret_key.as_ref().map(|secret_key| format_secret_key(secret_key))
    }

    pub fn lock_keys(&self) -> LockKeys {
        LockKeys {
            user_id: self.user_id.clone(),
            kdf: self.kdf.clone(),
            account_key: self.account_key.clone(),
            secret_key: self.secret_key.clone(),
        }
    }

    pub fn password_changed(&mut self, kdf: KdfParams) {
        self.kdf = kdf;
    }

    pub fn recovery_renewed(&mut self, wrapped_recovery_key: String) {
        self.wrapped_recovery_key = wrapped_recovery_key;
    }

    #[cfg(debug_assertions)]
    pub fn kdf(&self) -> &KdfParams {
        &self.kdf
    }

    /// A vault with made-up items and keys that open nothing else: for a look
    /// at the screens without an account (`EVEN_DEMO`, scripts/shot.sh).
    #[cfg(debug_assertions)]
    pub fn demo() -> Vault {
        use even_vault_core::bytes::{random_bytes, to_base64url};
        use even_vault_core::items::{Api, Card, Database, Field, FieldKind, Login, Note, Passkey, Password, SignIn};
        let key = || -> Key { Zeroizing::new(random_bytes::<32>()) };
        let kdf = KdfParams {
            alg: "argon2id".into(),
            m: 65536,
            t: 3,
            p: 1,
            salt: to_base64(&random_bytes::<16>()),
            v: Some(2),
        };
        let login = |title: &str, username: &str, url: &str, totp: &str, favorite: bool| {
            let mut login = Login::default();
            login.title = title.into();
            login.username = username.into();
            login.password = "correct-horse-battery-staple".into();
            login.urls = vec![url.into()];
            login.totp = totp.into();
            login.favorite = favorite;
            VaultItem::Login(login)
        };
        let sign_in = |provider: &str, account: &str| SignIn {
            provider: provider.into(),
            account: account.into(),
        };
        let mut github = login(
            "GitHub",
            "demo@example.com",
            "https://github.com/login",
            "JBSWY3DPEHPK3PXP",
            true,
        );
        if let VaultItem::Login(login) = &mut github {
            // A made-up key, the same every time: packages/vault-core/test/browser.app.test.ts checks what it signs.
            let mut passkey = Passkey::default();
            passkey.credential_id = "ZGVtby1wYXNza2V5LTAxMg".into();
            passkey.rp_id = "github.com".into();
            passkey.user_handle = "ZGVtbw".into();
            passkey.user_name = "demo@example.com".into();
            passkey.private_key = to_base64url(&[7; 32]);
            passkey.created_at = "2026-12-17T10:00:00.000Z".into();
            login.passkeys = vec![passkey];
            login.sign_ins = vec![sign_in("google", "demo@example.com")];
            let field = |label: &str, value: &str, kind: FieldKind| Field {
                label: label.into(),
                value: value.into(),
                hidden: kind == FieldKind::Password,
                kind: kind.key().into(),
            };
            login.fields = vec![
                field("Herstelcode", "a1b2c-3d4e5", FieldKind::Password),
                field("Verloopt", "2027-03-01", FieldKind::Date),
            ];
        }
        let mut vercel = login("Vercel", "", "vercel.com", "", false);
        if let VaultItem::Login(login) = &mut vercel {
            login.password.clear();
            login.sign_ins = vec![sign_in("github", "")];
        }
        let mut note = Note::default();
        note.title = "Wifi thuis".into();
        note.notes = "Netwerk: Boerderij\nWachtwoord staat op de router.".into();
        let mut card = Card::default();
        card.title = "Zakelijke kaart".into();
        card.holder = "D. Emo".into();
        card.number = "4111 1111 1111 1234".into();
        card.expiry = "08/29".into();
        card.code = "123".into();
        card.pin = "0000".into();
        let mut router = Password::default();
        router.title = "Router".into();
        router.password = "correct-horse-battery-staple".into();
        router.url = "http://192.168.1.1".into();
        let mut api = Api::default();
        api.title = "Weer-API".into();
        api.username = "client-1".into();
        api.key = "demo-key-0000".into();
        api.url = "https://api.example.com/v1".into();
        api.expires = "2027-06-30".into();
        let mut database = Database::default();
        database.title = "Webshop".into();
        database.engine = "PostgreSQL".into();
        database.server = "db.example.com".into();
        database.port = "5432".into();
        database.database = "shop".into();
        database.username = "demo".into();
        database.password = "correct-horse-battery-staple".into();
        let mut binned = Note::default();
        binned.title = "Oude notitie".into();
        let items = vec![
            (github, "demo-work", false),
            (
                login("Moneybird", "demo@example.com", "https://moneybird.com", "", false),
                "demo-work",
                false,
            ),
            (vercel, "", false),
            (VaultItem::Note(note), "demo-home", false),
            (VaultItem::Card(card), "demo-work", false),
            (VaultItem::Password(router), "demo-home", false),
            (VaultItem::Api(api), "demo-work", false),
            (VaultItem::Database(database), "demo-work", false),
            (VaultItem::Note(binned), "", true),
        ];
        let entries = items
            .into_iter()
            .enumerate()
            .map(|(index, (mut item, group, deleted))| {
                item.set_group(group);
                Entry {
                    id: format!("demo-{index}"),
                    vault_id: "demo".into(),
                    revision: 1,
                    item: Some(item),
                    updated_at: "2026-12-17T10:00:00.000Z".into(),
                    deleted_at: deleted.then(|| "2026-12-18T10:00:00.000Z".into()),
                }
            })
            .collect();
        let groups = [("demo-work", "Werk"), ("demo-home", "Gezin")]
            .map(|(id, title)| GroupEntry {
                id: id.into(),
                vault_id: "demo".into(),
                revision: 1,
                title: title.into(),
                deleted: false,
            })
            .to_vec();
        Vault {
            user_id: "demo".into(),
            kdf,
            account_key: key(),
            secret_key: Some(new_secret_key()),
            wrapped_recovery_key: String::new(),
            vault_keys: vec![("demo".into(), key())],
            entries,
            groups,
        }
    }
}

// ─── Locking by itself ──────────────────────────────────────────────────────

const AUTO_LOCK_PREF: &str = "auto-lock";
/// Never: the vault stays open until it is locked or the app quits.
pub const NEVER: u32 = 0;
/// After how many minutes without use the vault locks.
pub const AUTO_LOCK_CHOICES: [u32; 5] = [5, 15, 60, 240, NEVER];

pub fn auto_lock_minutes() -> u32 {
    crate::prefs::get(AUTO_LOCK_PREF)
        .and_then(|stored| stored.parse().ok())
        .filter(|minutes| AUTO_LOCK_CHOICES.contains(minutes))
        .unwrap_or(15)
}

/// Keeps the choice. Chosen with the vault open, the proof of the master
/// password isn't at hand: "Never" then holds for as long as the API's half
/// day, and fully from the next unlock. Any other choice drops a kept proof.
pub fn set_auto_lock_minutes(remote: &Remote, minutes: u32) {
    crate::prefs::set(AUTO_LOCK_PREF, &minutes.to_string());
    if minutes != NEVER {
        remote.keep_proof(None);
    }
}

/// Whether a master password just typed may be proven again later by itself.
pub fn keeps_proof() -> bool {
    auto_lock_minutes() == NEVER
}

/// "5 minutes", "1 hour", "Never".
pub fn auto_lock_label(minutes: u32) -> String {
    match minutes {
        NEVER => t("Never", "Nooit").to_string(),
        60 => t("1 hour", "1 uur").to_string(),
        minutes if minutes < 60 => t(format!("{minutes} minutes"), format!("{minutes} minuten")),
        minutes => t(format!("{} hours", minutes / 60), format!("{} uur", minutes / 60)),
    }
}

/// Now, as JavaScript's `toISOString` writes it.
pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// The day of a moment the API gave, in this computer's time zone: "17 December 2026".
pub fn day_of(iso: &str) -> Option<String> {
    let moment = chrono::DateTime::parse_from_rfc3339(iso)
        .ok()?
        .with_timezone(&chrono::Local);
    Some(i18n::long_date(moment.day(), moment.month(), moment.year()))
}

/// A day as it is typed, day first ("19-12-2026", "19/12/2026"), or as a field keeps it ("2026-12-19").
pub fn typed_date(text: &str) -> Option<chrono::NaiveDate> {
    let parts: Vec<&str> = text.trim().split(['-', '/', '.', ' ']).collect();
    let [first, month, last] = parts[..] else { return None };
    let (day, year) = if first.len() == 4 { (last, first) } else { (first, last) };
    if year.len() != 4 {
        return None;
    }
    chrono::NaiveDate::from_ymd_opt(year.parse().ok()?, month.parse().ok()?, day.parse().ok()?)
}

/// The day a date field keeps, as it is typed and copied: "19-12-2026". Anything else stays as it is.
pub fn short_date(value: &str) -> String {
    typed_date(value).map_or_else(|| value.to_string(), |date| date.format("%d-%m-%Y").to_string())
}

/// The month of a moment the API gave, in this computer's time zone: "December 2026".
pub fn month_of(iso: &str) -> Option<String> {
    let moment = chrono::DateTime::parse_from_rfc3339(iso)
        .ok()?
        .with_timezone(&chrono::Local);
    Some(i18n::month_of_year(moment.month(), moment.year()))
}

// ─── What the list shows ────────────────────────────────────────────────────

/// How the list is ordered, and what its groups are.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sort {
    /// Last changed first, a group per month.
    Recent,
    /// By title, a group per first letter.
    Name,
}

const SORT: &str = "sort";

pub fn sort() -> Sort {
    match crate::prefs::get(SORT).as_deref() {
        Some("name") => Sort::Name,
        _ => Sort::Recent,
    }
}

pub fn set_sort(sort: Sort) {
    match sort {
        Sort::Recent => crate::prefs::remove(SORT),
        Sort::Name => crate::prefs::set(SORT, "name"),
    }
}

/// The group an entry is listed under, for the chosen order.
pub fn group_of(entry: &Entry, sort: Sort) -> String {
    match sort {
        Sort::Recent => month_of(&entry.updated_at).unwrap_or_default().to_uppercase(),
        Sort::Name => entry
            .item
            .as_ref()
            .and_then(|item| item.title().trim().chars().next())
            .map(|letter| {
                if letter.is_alphabetic() {
                    letter.to_uppercase().to_string()
                } else {
                    "#".to_string()
                }
            })
            .unwrap_or_default(),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum View {
    All,
    Favorites,
    Kind(Kind),
    /// The items of one group, by its id.
    Group(String),
    Bin,
}

/// The entries a view shows. An item that can't be opened shows under "All items", so it is never out of sight.
pub fn in_view(entry: &Entry, view: &View) -> bool {
    if *view == View::Bin {
        return entry.deleted_at.is_some();
    }
    if entry.deleted_at.is_some() {
        return false;
    }
    match view {
        View::All => true,
        View::Favorites => entry.item.as_ref().is_some_and(VaultItem::favorite),
        View::Kind(kind) => entry.item.as_ref().is_some_and(|item| item.kind() == *kind),
        View::Group(id) => entry.item.as_ref().is_some_and(|item| item.group() == id),
        View::Bin => false,
    }
}

/// A web address to open, or `None`: only http(s), so a stored "javascript:" does nothing.
pub fn link_of(value: &str) -> Option<url::Url> {
    let text = value.trim();
    if text.is_empty() {
        return None;
    }
    let has_scheme = text.split_once(':').is_some_and(|(scheme, _)| {
        let mut chars = scheme.chars();
        chars.next().is_some_and(|c| c.is_ascii_alphabetic())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
    });
    let url = url::Url::parse(&if has_scheme {
        text.to_string()
    } else {
        format!("https://{text}")
    })
    .ok()?;
    matches!(url.scheme(), "https" | "http").then_some(url)
}

pub fn host_of(value: &str) -> String {
    match link_of(value).and_then(|url| url.host_str().map(str::to_string)) {
        Some(host) => host.strip_prefix("www.").unwrap_or(&host).to_string(),
        None => value.to_string(),
    }
}

/// The line under an item's title in the list.
pub fn subtitle(item: &VaultItem) -> String {
    match item {
        VaultItem::Login(login) if !login.username.is_empty() => login.username.clone(),
        VaultItem::Login(login) if !login.sign_ins.is_empty() => {
            let sign_in = &login.sign_ins[0];
            if sign_in.account.is_empty() {
                let name = sign_in.name();
                t(format!("Sign in with {name}"), format!("Inloggen met {name}"))
            } else {
                sign_in.account.clone()
            }
        }
        VaultItem::Login(login) => host_of(login.urls.first().map(String::as_str).unwrap_or_default()),
        VaultItem::Card(card) if !card.number.is_empty() => {
            let digits: Vec<char> = card.number.chars().filter(|c| !c.is_whitespace()).collect();
            let last: String = digits[digits.len().saturating_sub(4)..].iter().collect();
            format!("•••• {last}")
        }
        VaultItem::Card(card) => card.holder.clone(),
        VaultItem::Password(password) => host_of(&password.url),
        VaultItem::Api(api) if !api.username.is_empty() => api.username.clone(),
        VaultItem::Api(api) => host_of(&api.url),
        VaultItem::Database(database) => [&database.database, &database.server]
            .into_iter()
            .filter(|part| !part.is_empty())
            .cloned()
            .collect::<Vec<_>>()
            .join(" · "),
        VaultItem::Note(note) => note.notes.lines().next().unwrap_or_default().to_string(),
    }
}

/// Whether an item answers a search: every word in its title, user name, web addresses, services signed in with, cardholder, server
/// or own fields. Of a hidden field only the name counts.
pub fn matches(item: Option<&VaultItem>, query: &str) -> bool {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return true;
    }
    let Some(item) = item else { return false };
    let mut text = item.title().to_lowercase();
    match item {
        VaultItem::Login(login) => {
            for part in std::iter::once(&login.username).chain(&login.urls) {
                text.push('\n');
                text.push_str(&part.to_lowercase());
            }
            for sign_in in &login.sign_ins {
                text.push_str(&format!("\n{}\n{}", sign_in.name(), sign_in.account).to_lowercase());
            }
        }
        VaultItem::Card(card) => {
            text.push('\n');
            text.push_str(&card.holder.to_lowercase());
        }
        VaultItem::Password(password) => {
            text.push('\n');
            text.push_str(&password.url.to_lowercase());
        }
        VaultItem::Api(api) => text.push_str(&format!("\n{}\n{}", api.username, api.url).to_lowercase()),
        VaultItem::Database(item) => {
            for part in [&item.engine, &item.server, &item.database, &item.username] {
                text.push('\n');
                text.push_str(&part.to_lowercase());
            }
        }
        VaultItem::Note(_) => {}
    }
    for field in item.fields() {
        text.push('\n');
        text.push_str(&field.label.to_lowercase());
        if !field.hidden {
            text.push('\n');
            text.push_str(&field.value.to_lowercase());
        }
    }
    query.split_whitespace().all(|word| text.contains(word))
}

#[cfg(test)]
mod tests {
    use super::*;
    use even_vault_core::items::{Card, Database, Login, Note};

    fn login(title: &str, username: &str, url: &str) -> VaultItem {
        let mut login = Login::default();
        login.title = title.into();
        login.username = username.into();
        login.urls = vec![url.into()];
        VaultItem::Login(login)
    }

    fn entry(item: Option<VaultItem>, deleted: bool) -> Entry {
        Entry {
            id: "id".into(),
            vault_id: "vault".into(),
            revision: 1,
            item,
            updated_at: "2026-12-17T10:00:00.000Z".into(),
            deleted_at: deleted.then(|| "2026-12-18T10:00:00.000Z".into()),
        }
    }

    #[test]
    fn only_opens_web_addresses() {
        assert_eq!(link_of("example.com").unwrap().as_str(), "https://example.com/");
        assert_eq!(
            link_of("http://localhost:3000/x").unwrap().as_str(),
            "http://localhost:3000/x"
        );
        assert!(link_of("javascript:alert(1)").is_none());
        assert!(link_of("file:///etc/passwd").is_none());
        assert!(link_of("").is_none());
        assert_eq!(host_of("https://www.github.com/login"), "github.com");
        assert_eq!(host_of("not a site"), "not a site");
    }

    #[test]
    fn says_what_is_under_a_title() {
        assert_eq!(subtitle(&login("GitHub", "sam", "github.com")), "sam");
        assert_eq!(
            subtitle(&login("GitHub", "", "https://www.github.com/login")),
            "github.com"
        );
        let mut card = Card::default();
        card.number = "4111 1111 1111 1234".into();
        assert_eq!(subtitle(&VaultItem::Card(card)), "•••• 1234");
        let mut database = Database::default();
        database.server = "db.example.nl".into();
        database.password = "hidden".into();
        let mut named = database.clone();
        named.database = "shop".into();
        assert_eq!(subtitle(&VaultItem::Database(database)), "db.example.nl");
        let named = VaultItem::Database(named);
        assert_eq!(subtitle(&named), "shop · db.example.nl");
        assert!(matches(Some(&named), "shop example") && !matches(Some(&named), "hidden"));
        let mut note = Note::default();
        note.notes = "first\nsecond".into();
        assert_eq!(subtitle(&VaultItem::Note(note)), "first");
    }

    #[test]
    fn finds_items_by_every_word() {
        let mut through = login("Vercel", "", "vercel.com");
        if let VaultItem::Login(login) = &mut through {
            let mut sign_in = even_vault_core::items::SignIn::default();
            sign_in.provider = "github".into();
            login.sign_ins = vec![sign_in];
        }
        assert!(matches(Some(&through), "vercel github"));
        assert!(subtitle(&through).ends_with("GitHub"));
        let item = login("GitHub", "sam@example.nl", "https://github.com");
        assert!(matches(Some(&item), ""));
        assert!(matches(Some(&item), "git SAM"));
        assert!(!matches(Some(&item), "git gitlab"));
        assert!(!matches(None, "git"));
        assert!(matches(None, " "));
    }

    #[test]
    fn puts_entries_in_their_views() {
        let mut favorite = login("a", "", "");
        favorite.set_favorite(true);
        assert!(in_view(&entry(Some(favorite.clone()), false), &View::Favorites));
        assert!(in_view(&entry(Some(favorite.clone()), false), &View::Kind(Kind::Login)));
        assert!(!in_view(&entry(Some(favorite.clone()), false), &View::Kind(Kind::Card)));
        assert!(!in_view(&entry(Some(favorite.clone()), true), &View::All));
        favorite.set_group("work");
        assert!(in_view(
            &entry(Some(favorite.clone()), false),
            &View::Group("work".into())
        ));
        assert!(!in_view(
            &entry(Some(favorite.clone()), false),
            &View::Group("home".into())
        ));
        assert!(!in_view(
            &entry(Some(favorite.clone()), true),
            &View::Group("work".into())
        ));
        assert!(in_view(&entry(Some(favorite), true), &View::Bin));
        // One that can't be opened is never out of sight.
        assert!(in_view(&entry(None, false), &View::All));
        assert!(!in_view(&entry(None, false), &View::Favorites));
    }

    /// What the API would hand back for a save.
    fn stored(pending: Pending, deleted: bool) -> SealedItem {
        SealedItem {
            id: pending.id,
            vault_id: pending.body.vault_id,
            revision: pending.body.revision,
            data: pending.body.data,
            created_at: now_iso(),
            updated_at: now_iso(),
            deleted_at: deleted.then(now_iso),
        }
    }

    #[test]
    fn groups_are_made_renamed_and_taken_away_beside_the_items() {
        let mut vault = Vault::demo();
        let before = (vault.entries.len(), vault.groups().len());
        let id = vault.accept(stored(vault.prepare_group(None, " Boerderij ").unwrap(), false));
        assert_eq!(vault.group(&id).unwrap().title, "Boerderij");
        assert_eq!((vault.entries.len(), vault.groups().len()), (before.0, before.1 + 1));
        // Another name, the same group: its items stay in it.
        let renamed = vault.prepare_group(Some(&id), "Aardappels").unwrap();
        assert_eq!(renamed.body.revision, 2);
        assert_eq!(vault.accept(stored(renamed, false)), id);
        assert_eq!(vault.groups()[0].title, "Aardappels");
        vault.set_deleted(&id, true);
        assert!(vault.group(&id).is_none());
        assert!(matches!(vault.prepare_group(Some(&id), "x"), Err(Error::Conflict)));
        vault.set_deleted(&id, false);
        assert!(vault.group(&id).is_some());
        // Read again from the API: groups and items are told apart once more.
        let group = stored(vault.prepare_group(Some(&id), "Tuin").unwrap(), false);
        let item = stored(vault.prepare(None, &login("a", "", "")).unwrap(), false);
        vault.replace_all(vec![group, item]);
        assert_eq!((vault.entries.len(), vault.groups().len()), (1, 1));
    }

    #[test]
    fn writes_times_as_the_web_does() {
        let now = now_iso();
        assert_eq!(now.len(), 24);
        assert!(now.ends_with('Z'));
        assert!(day_of("2026-12-17T12:00:00.000Z").unwrap().contains("2026"));
        assert!(day_of("yesterday").is_none());
    }

    #[test]
    fn reads_a_date_day_first_and_only_a_real_one() {
        for typed in ["19-12-2026", "19/12/2026", " 19.12.2026 ", "2026-12-19"] {
            assert_eq!(typed_date(typed).unwrap().to_string(), "2026-12-19");
        }
        for wrong in ["", "31-02-2026", "12-2026", "19-12-26", "tomorrow"] {
            assert!(typed_date(wrong).is_none(), "{wrong}");
        }
        assert_eq!(short_date("2026-03-01"), "01-03-2026");
        assert_eq!(short_date("spring"), "spring");
    }

    #[test]
    fn finds_an_item_by_its_own_fields_but_not_by_a_hidden_value() {
        use even_vault_core::items::Field;
        let field = |label: &str, value: &str, hidden| Field {
            label: label.into(),
            value: value.into(),
            hidden,
            kind: String::new(),
        };
        let mut item = login("GitHub", "", "");
        item.set_fields(vec![field("Klantnummer", "8841", false), field("Code", "geheim", true)]);
        assert!(matches(Some(&item), "klantnummer 8841"));
        assert!(matches(Some(&item), "code"));
        assert!(!matches(Some(&item), "geheim"));
    }
}
