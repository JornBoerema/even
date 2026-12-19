//! A stand-in for /api/vault, for the tests only: one person, everything in
//! memory, answering as apps/api/src/vault/routes.ts does (the statuses, the
//! proofs, the revisions, the lock). The tests below take the app's own
//! client through a vault's whole life against it, over real HTTP.
//!
//! Like the real API it only ever holds what the app sealed: an item it is
//! sent is checked here to be unreadable.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::api::DESKTOP_ORIGIN;

pub const TOKEN: &str = "test-token";
pub const USER: &str = "user-1";

#[derive(Default)]
struct Account {
    kdf: Value,
    auth_hash: Vec<u8>,
    wrapped_account_key: String,
    recovery_auth_hash: Vec<u8>,
    recovery_wrapped_account_key: String,
    wrapped_recovery_key: String,
    public_key: String,
    wrapped_private_key: String,
    vault_id: String,
    wrapped_vault_key: String,
}

#[derive(Default)]
struct State {
    account: Option<Account>,
    /// Whether this session proved the master password (the API's half-day grant).
    unlocked: bool,
    items: BTreeMap<String, Value>,
    /// Counts changes, so every item gets a time of its own.
    clock: u32,
    /// Every request that came in: the method, the path and the body as it was sent.
    seen: Vec<(String, String, String)>,
}

#[derive(Clone)]
pub struct FakeApi {
    pub url: String,
    state: Arc<Mutex<State>>,
}

fn hash_of(auth_key: &str) -> Vec<u8> {
    Sha256::digest(STANDARD.decode(auth_key).unwrap_or_default()).to_vec()
}

fn text(body: &Value, path: &[&str]) -> Option<String> {
    let mut value = body;
    for key in path {
        value = value.get(key)?;
    }
    value.as_str().filter(|text| !text.is_empty()).map(str::to_string)
}

type Answer = (u16, Value);

fn invalid() -> Answer {
    (400, json!({ "error": "Invalid request." }))
}

fn locked() -> Answer {
    (423, json!({ "error": "Your vault is locked.", "locked": true }))
}

fn missing() -> Answer {
    (404, json!({ "error": "Not found." }))
}

impl State {
    fn now(&mut self) -> String {
        self.clock += 1;
        format!("2026-12-19T10:00:{:02}.000Z", self.clock % 60)
    }

    fn unlocked_answer(&self, wrapped_account_key: &str) -> Value {
        let account = self.account.as_ref().expect("an account");
        json!({
            "wrappedAccountKey": wrapped_account_key,
            "wrappedRecoveryKey": account.wrapped_recovery_key,
            "publicKey": account.public_key,
            "wrappedPrivateKey": account.wrapped_private_key,
            "vaults": [{ "id": account.vault_id, "wrappedKey": account.wrapped_vault_key, "keyKind": "account" }],
        })
    }

    /// Whether a change of a lock was proven, as `proven` in routes.ts.
    fn proven(&self, body: &Value) -> bool {
        let Some(account) = &self.account else { return false };
        let Some(auth_key) = text(body, &["proof", "authKey"]) else {
            return false;
        };
        match body["proof"]["by"].as_str() {
            Some("password") => hash_of(&auth_key) == account.auth_hash,
            Some("recovery") => hash_of(&auth_key) == account.recovery_auth_hash,
            _ => false,
        }
    }

    fn answer(&mut self, method: &str, path: &str, body: Value) -> Answer {
        let path = path.strip_prefix("/api/vault").unwrap_or(path);
        let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
        match (method, parts.as_slice()) {
            ("GET", ["account"]) => match &self.account {
                Some(account) => (
                    200,
                    json!({ "exists": true, "unlocked": self.unlocked, "kdf": account.kdf }),
                ),
                None => (200, json!({ "exists": false })),
            },
            ("POST", ["account"]) => {
                if self.account.is_some() {
                    return (409, json!({ "error": "You already have a vault." }));
                }
                let field = |path: &[&str]| text(&body, path);
                let (
                    Some(auth_key),
                    Some(wrapped_account_key),
                    Some(recovery_auth_key),
                    Some(recovery_wrapped_account_key),
                    Some(wrapped_recovery_key),
                    Some(public_key),
                    Some(wrapped_private_key),
                    Some(vault_id),
                    Some(wrapped_vault_key),
                ) = (
                    field(&["password", "authKey"]),
                    field(&["password", "wrappedAccountKey"]),
                    field(&["recovery", "authKey"]),
                    field(&["recovery", "wrappedAccountKey"]),
                    field(&["recovery", "wrappedRecoveryKey"]),
                    field(&["publicKey"]),
                    field(&["wrappedPrivateKey"]),
                    field(&["vault", "id"]),
                    field(&["vault", "wrappedKey"]),
                )
                else {
                    return invalid();
                };
                if !body["password"]["kdf"].is_object() {
                    return invalid();
                }
                self.account = Some(Account {
                    kdf: body["password"]["kdf"].clone(),
                    auth_hash: hash_of(&auth_key),
                    wrapped_account_key: wrapped_account_key.clone(),
                    recovery_auth_hash: hash_of(&recovery_auth_key),
                    recovery_wrapped_account_key,
                    wrapped_recovery_key,
                    public_key,
                    wrapped_private_key,
                    vault_id,
                    wrapped_vault_key,
                });
                self.unlocked = true;
                (201, self.unlocked_answer(&wrapped_account_key))
            }
            ("POST", ["unlock"]) | ("POST", ["recover"]) => {
                let Some(auth_key) = text(&body, &["authKey"]) else {
                    return invalid();
                };
                let Some(account) = &self.account else { return missing() };
                let by_recovery = parts[0] == "recover";
                let (expected, wrapped) = if by_recovery {
                    (
                        &account.recovery_auth_hash,
                        account.recovery_wrapped_account_key.clone(),
                    )
                } else {
                    (&account.auth_hash, account.wrapped_account_key.clone())
                };
                if hash_of(&auth_key) != *expected {
                    return (403, json!({ "error": "That isn't right." }));
                }
                self.unlocked = true;
                (200, self.unlocked_answer(&wrapped))
            }
            ("POST", ["lock"]) => {
                self.unlocked = false;
                (200, json!({ "ok": true }))
            }
            _ if !self.unlocked => locked(),
            ("PUT", ["password"]) => {
                let (Some(auth_key), Some(wrapped)) = (
                    text(&body, &["password", "authKey"]),
                    text(&body, &["password", "wrappedAccountKey"]),
                ) else {
                    return invalid();
                };
                if !self.proven(&body) {
                    return (403, json!({ "error": "That isn't right." }));
                }
                let account = self.account.as_mut().expect("an account");
                account.kdf = body["password"]["kdf"].clone();
                account.auth_hash = hash_of(&auth_key);
                account.wrapped_account_key = wrapped;
                (200, json!({ "ok": true }))
            }
            ("PUT", ["recovery"]) => {
                let (Some(auth_key), Some(wrapped), Some(wrapped_recovery_key)) = (
                    text(&body, &["recovery", "authKey"]),
                    text(&body, &["recovery", "wrappedAccountKey"]),
                    text(&body, &["recovery", "wrappedRecoveryKey"]),
                ) else {
                    return invalid();
                };
                if !self.proven(&body) {
                    return (403, json!({ "error": "That isn't right." }));
                }
                let account = self.account.as_mut().expect("an account");
                account.recovery_auth_hash = hash_of(&auth_key);
                account.recovery_wrapped_account_key = wrapped;
                account.wrapped_recovery_key = wrapped_recovery_key;
                (200, json!({ "ok": true }))
            }
            ("GET", ["items"]) => (200, json!({ "items": self.items.values().collect::<Vec<_>>() })),
            ("PUT", ["items", id]) => {
                let (Some(vault_id), Some(revision), Some(data)) = (
                    text(&body, &["vaultId"]),
                    body["revision"].as_u64(),
                    text(&body, &["data"]),
                ) else {
                    return invalid();
                };
                if uuid::Uuid::parse_str(id).is_err() || revision == 0 {
                    return invalid();
                }
                if self.account.as_ref().map(|account| account.vault_id.as_str()) != Some(vault_id.as_str()) {
                    return missing();
                }
                let now = self.now();
                if revision == 1 {
                    if self.items.contains_key(*id) {
                        return (409, json!({ "error": "Changed elsewhere." }));
                    }
                    let item = json!({
                        "id": id, "vaultId": vault_id, "revision": 1, "data": data,
                        "createdAt": now, "updatedAt": now, "deletedAt": null,
                    });
                    self.items.insert(id.to_string(), item.clone());
                    return (201, json!({ "item": item }));
                }
                let Some(item) = self.items.get_mut(*id) else {
                    return missing();
                };
                if item["revision"].as_u64() != Some(revision - 1) {
                    return (409, json!({ "error": "Changed elsewhere.", "item": item }));
                }
                item["revision"] = json!(revision);
                item["data"] = json!(data);
                item["updatedAt"] = json!(now);
                (200, json!({ "item": item }))
            }
            ("POST", ["items", id, change @ ("trash" | "restore")]) => {
                let now = self.now();
                let Some(item) = self.items.get_mut(*id) else {
                    return missing();
                };
                item["deletedAt"] = if *change == "trash" { json!(now) } else { Value::Null };
                (200, json!({ "ok": true }))
            }
            ("DELETE", ["items", id]) => {
                // For good only from the bin.
                if self.items.get(*id).is_some_and(|item| !item["deletedAt"].is_null()) {
                    self.items.remove(*id);
                    (200, json!({ "ok": true }))
                } else {
                    missing()
                }
            }
            _ => missing(),
        }
    }
}

fn handle(stream: TcpStream, state: &Mutex<State>) -> Option<()> {
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut request = line.split_whitespace();
    let (method, path) = (request.next()?.to_string(), request.next()?.to_string());
    let mut headers = BTreeMap::new();
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).ok()?;
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        let (name, value) = header.split_once(':')?;
        headers.insert(name.trim().to_lowercase(), value.trim().to_string());
    }
    let length: usize = headers
        .get("content-length")
        .and_then(|length| length.parse().ok())
        .unwrap_or(0);
    let mut raw = vec![0u8; length];
    reader.read_exact(&mut raw).ok()?;
    let raw = String::from_utf8(raw).ok()?;
    let body: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);

    let (status, answer) = if headers.get("authorization").map(String::as_str) != Some(&format!("Bearer {TOKEN}")) {
        (401, json!({ "error": "Not signed in." }))
    } else if method != "GET" && headers.get("origin").map(String::as_str) != Some(DESKTOP_ORIGIN) {
        // requireTrustedOrigin: a change from an unknown origin is refused.
        (403, json!({ "error": "Untrusted origin." }))
    } else {
        let mut state = state.lock().ok()?;
        state.seen.push((method.clone(), path.clone(), raw));
        state.answer(&method, &path, body)
    };
    let answer = answer.to_string();
    let mut stream = stream;
    write!(
        stream,
        "HTTP/1.1 {status} Answer\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
        answer.len()
    )
    .ok()
}

impl FakeApi {
    /// Starts listening on a port of its own; the thread ends with the test run.
    pub fn start() -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("a port");
        let url = format!("http://{}", listener.local_addr().expect("an address"));
        let state = Arc::new(Mutex::new(State::default()));
        let shared = state.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                handle(stream, &shared);
            }
        });
        Self { url, state }
    }

    /// Everything the app ever sent, as one text.
    pub fn everything_sent(&self) -> String {
        let state = self.state.lock().expect("the state");
        state
            .seen
            .iter()
            .map(|(_, _, body)| body.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Every change the app asked for, for the web's own validators to judge
    /// (packages/vault-core/test/rust.test.ts): what this stand-in lets through,
    /// the real API must too.
    pub fn requests(&self) -> Value {
        let state = self.state.lock().expect("the state");
        state
            .seen
            .iter()
            .filter(|(method, _, body)| method != "GET" && !body.is_empty())
            .map(|(method, path, body)| {
                json!({ "method": method, "path": path, "body": serde_json::from_str::<Value>(body).unwrap_or(Value::Null) })
            })
            .collect()
    }

    /// Ends the API's grant, as half a day going by does.
    pub fn expire_unlock(&self) {
        self.state.lock().expect("the state").unlocked = false;
    }
}

#[cfg(test)]
mod tests {
    use even_vault_core::items::{Login, VaultItem};

    use super::{FakeApi, TOKEN, USER};
    use crate::api::{self, Client};
    use crate::vault::{self, Error, Remote, Vault};

    const PASSWORD: &str = "correct horse battery staple";
    const NEXT_PASSWORD: &str = "a whole new master password";
    const SECRET: &str = "hunter2-is-not-a-password";

    fn remote(api: &FakeApi) -> Remote {
        Remote::new(Client::at(&api.url, TOKEN))
    }

    fn login(title: &str, password: &str) -> VaultItem {
        let mut login = Login::default();
        login.title = title.into();
        login.username = "someone@example.com".into();
        login.password = password.into();
        VaultItem::Login(login)
    }

    /// Seals and sends an item, and takes in what the API answers.
    fn save(remote: &Remote, vault: &mut Vault, id: Option<&str>, item: &VaultItem) -> Result<String, Error> {
        let entry = id.and_then(|id| vault.entry(id).cloned());
        let pending = vault.prepare(entry.as_ref(), item)?;
        match vault::save(remote, &pending) {
            Ok(sealed) => Ok(vault.accept(sealed)),
            Err((error, newer)) => {
                if let Some(newer) = newer {
                    vault.accept(newer);
                }
                Err(error)
            }
        }
    }

    fn title_of(vault: &Vault, id: &str) -> String {
        vault
            .entry(id)
            .and_then(|entry| entry.item.as_ref())
            .map(|item| item.title().to_string())
            .unwrap_or_default()
    }

    fn unlock(remote: &Remote, password: &str) -> Result<Vault, Error> {
        let kdf = vault::account(remote).expect("the account").kdf.expect("a vault");
        vault::unlock(remote, USER, &kdf, password, false)
    }

    #[test]
    fn takes_a_vault_through_its_whole_life() {
        let api = FakeApi::start();
        let here = remote(&api);

        // No vault yet; then one, open, with a recovery key to keep.
        assert!(!vault::account(&here).unwrap().exists);
        let (mut vault, recovery_key) = vault::setup(&here, USER, PASSWORD, false).unwrap();
        assert!(vault.entries.is_empty());
        assert_eq!(recovery_key.len(), 49);
        assert_eq!(*vault.recovery_key().unwrap(), *recovery_key);

        // An item is saved, and read back by another device with the master password.
        let id = save(&here, &mut vault, None, &login("GitHub", SECRET)).unwrap();
        let there = remote(&api);
        assert!(matches!(
            unlock(&there, "not the master password"),
            Err(Error::WrongKey)
        ));
        let mut other = unlock(&there, PASSWORD).unwrap();
        assert_eq!(other.entries.len(), 1);
        assert_eq!(title_of(&other, &id), "GitHub");
        assert_eq!(*other.recovery_key().unwrap(), *recovery_key);

        // Two devices change the same item: the first wins, the second is told and shown the newer one.
        save(&here, &mut vault, Some(&id), &login("GitHub (work)", SECRET)).unwrap();
        assert!(matches!(
            save(&there, &mut other, Some(&id), &login("GitHub (mine)", SECRET)),
            Err(Error::Conflict)
        ));
        assert_eq!(title_of(&other, &id), "GitHub (work)");
        assert_eq!(other.entry(&id).unwrap().revision, 2);
        // From the newer one, its change goes through.
        save(&there, &mut other, Some(&id), &login("GitHub (both)", SECRET)).unwrap();
        vault.replace_all(vault::items(&here).unwrap());
        assert_eq!(title_of(&vault, &id), "GitHub (both)");

        // The bin: out of it again, and for good only from it.
        assert!(vault::remove(&here, &id).is_err());
        vault::trash(&here, &id).unwrap();
        vault.replace_all(vault::items(&here).unwrap());
        assert!(vault.entry(&id).unwrap().deleted_at.is_some());
        vault::restore(&here, &id).unwrap();
        let second = save(&here, &mut vault, None, &login("Old", SECRET)).unwrap();
        vault::trash(&here, &second).unwrap();
        vault::remove(&here, &second).unwrap();
        vault.replace_all(vault::items(&here).unwrap());
        assert_eq!(vault.entries.len(), 1);
        assert!(vault.entry(&id).unwrap().deleted_at.is_none());

        // A new master password: the old one stops opening the vault.
        let keys = vault.lock_keys();
        assert!(matches!(
            vault::change_password(&here, &keys, "wrong", NEXT_PASSWORD, false),
            Err(Error::WrongKey)
        ));
        let kdf = vault::change_password(&here, &keys, PASSWORD, NEXT_PASSWORD, false).unwrap();
        vault.password_changed(kdf);
        assert!(matches!(unlock(&there, PASSWORD), Err(Error::WrongKey)));
        assert_eq!(unlock(&there, NEXT_PASSWORD).unwrap().entries.len(), 1);

        // A new recovery key: the old one stops working.
        let keys = vault.lock_keys();
        let (renewed, wrapped) = vault::renew_recovery_key(&here, &keys, NEXT_PASSWORD).unwrap();
        vault.recovery_renewed(wrapped);
        assert_ne!(*renewed, *recovery_key);
        assert_eq!(*vault.recovery_key().unwrap(), *renewed);

        // Forgot the master password: the recovery key opens the vault and puts a new password on it.
        vault::lock(&here);
        let forgetful = remote(&api);
        assert!(matches!(
            vault::recover(&forgetful, USER, &recovery_key, "yet another master password", false),
            Err(Error::WrongKey)
        ));
        assert!(matches!(
            vault::recover(
                &forgetful,
                USER,
                "not a recovery key",
                "yet another master password",
                false
            ),
            Err(Error::WrongKey)
        ));
        let (recovered, newest) =
            vault::recover(&forgetful, USER, &renewed, "yet another master password", false).unwrap();
        assert_eq!(title_of(&recovered, &id), "GitHub (both)");
        assert_ne!(*newest, *renewed);
        assert_eq!(*recovered.recovery_key().unwrap(), *newest);
        assert!(matches!(unlock(&there, NEXT_PASSWORD), Err(Error::WrongKey)));
        assert_eq!(unlock(&there, "yet another master password").unwrap().entries.len(), 1);

        // Nothing readable ever left this device: not a password, a title, a user name or a key.
        let sent = api.everything_sent();
        for secret in [
            PASSWORD,
            NEXT_PASSWORD,
            "yet another master password",
            SECRET,
            "GitHub",
            "someone@example.com",
            recovery_key.as_str(),
            renewed.as_str(),
            newest.as_str(),
        ] {
            assert!(!sent.contains(secret), "{secret:?} was sent to the API");
        }
        assert!(sent.contains("wrappedAccountKey"));

        // `VAULT_FIXTURE=write cargo test` keeps what was sent, for the web's validators to check.
        if std::env::var("VAULT_FIXTURE").as_deref() == Ok("write") {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/core/tests/fixtures/requests.json");
            std::fs::write(path, serde_json::to_string_pretty(&api.requests()).unwrap() + "\n").unwrap();
        }
    }

    #[test]
    fn asks_for_the_master_password_again_when_the_grant_ran_out() {
        let api = FakeApi::start();
        let here = remote(&api);
        let (_vault, _key) = vault::setup(&here, USER, PASSWORD, false).unwrap();

        // Set to lock by itself: nothing is kept, so the API's limit locks here too.
        api.expire_unlock();
        assert!(matches!(vault::items(&here), Err(Error::Locked)));

        // Set never to lock: the proof kept in memory opens it again, unseen.
        let kdf = vault::account(&here).unwrap().kdf.unwrap();
        let _vault = vault::unlock(&here, USER, &kdf, PASSWORD, true).unwrap();
        api.expire_unlock();
        assert!(vault::items(&here).unwrap().is_empty());

        // Locking drops that proof.
        vault::lock(&here);
        assert!(matches!(vault::items(&here), Err(Error::Locked)));
    }

    #[test]
    fn says_when_the_session_is_gone() {
        let api = FakeApi::start();
        let stranger = Remote::new(Client::at(&api.url, "someone else's token"));
        assert!(matches!(
            vault::account(&stranger),
            Err(Error::Api(api::Error::SignedOut))
        ));
    }
}
