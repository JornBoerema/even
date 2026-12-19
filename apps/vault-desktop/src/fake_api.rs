//! A stand-in for /api/vault, for the tests only: one person, everything in
//! memory, answering as apps/api/src/vault/routes.ts does (the two doors, the
//! statuses, the proofs, the revisions, the lock). The tests below take the
//! app's own client through a vault's whole life against it, over real HTTP.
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

/// The Even session of the one person here.
pub const EVEN_TOKEN: &str = "even-session-token";
pub const USER: &str = "user-1";
pub const EMAIL: &str = "sam@example.nl";

#[derive(Default)]
struct Account {
    kdf: Value,
    auth_hash: Vec<u8>,
    wrapped_account_key: String,
    wrapped_secret_key: Option<String>,
    recovery_auth_hash: Vec<u8>,
    recovery_wrapped_account_key: String,
    wrapped_recovery_key: String,
    public_key: String,
    wrapped_private_key: String,
    vault_id: String,
    wrapped_vault_key: String,
}

impl Account {
    fn own_lock(&self) -> bool {
        self.kdf["v"] == 2
    }
}

/// Who is asking, as the API's `Actor`.
#[derive(Clone, PartialEq, Eq)]
enum Actor {
    Even,
    /// A vault session, by its token.
    Own(String),
}

#[derive(Default)]
struct State {
    account: Option<Account>,
    /// Whether the Even session proved the master password (the API's half-day grant).
    even_unlocked: bool,
    /// Whether the Even session is still there: signing out ends it.
    even_gone: bool,
    /// An API from before the vault's own lock: no door, and a lock's new parts are dropped unseen.
    older: bool,
    /// The vault sessions: token, and whether it proved the master password.
    sessions: BTreeMap<String, bool>,
    items: BTreeMap<String, Value>,
    shares: BTreeMap<String, Value>,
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

fn wrong() -> Answer {
    (403, json!({ "error": "That isn't right." }))
}

fn moved() -> Answer {
    (
        409,
        json!({ "error": "This vault now opens with the Even inloggen app.", "moved": true }),
    )
}

fn signed_out() -> Answer {
    (401, json!({ "error": "Not signed in." }))
}

/// The password lock in a request, as `passwordLockSchema` reads it: a secret key with `v: 2`, and only then.
fn password_lock(body: &Value) -> Option<(Value, String, String, Option<String>)> {
    let lock = &body["password"];
    let kdf = lock["kdf"].clone();
    let wrapped_secret_key = text(lock, &["wrappedSecretKey"]);
    if !kdf.is_object() || (kdf["v"] == 2) != wrapped_secret_key.is_some() {
        return None;
    }
    Some((
        kdf,
        text(lock, &["authKey"])?,
        text(lock, &["wrappedAccountKey"])?,
        wrapped_secret_key,
    ))
}

impl State {
    fn now(&mut self) -> String {
        self.clock += 1;
        format!("2026-12-19T10:00:{:02}.000Z", self.clock % 60)
    }

    fn unlocked_answer(&self, wrapped_account_key: &str) -> Value {
        let account = self.account.as_ref().expect("an account");
        let mut answer = json!({
            "wrappedAccountKey": wrapped_account_key,
            "wrappedRecoveryKey": account.wrapped_recovery_key,
            "publicKey": account.public_key,
            "wrappedPrivateKey": account.wrapped_private_key,
            "vaults": [{ "id": account.vault_id, "wrappedKey": account.wrapped_vault_key, "keyKind": "account" }],
        });
        if let Some(wrapped_secret_key) = &account.wrapped_secret_key {
            answer["wrappedSecretKey"] = json!(wrapped_secret_key);
        }
        answer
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

    fn is_unlocked(&self, actor: &Actor) -> bool {
        match actor {
            Actor::Even => self.even_unlocked,
            Actor::Own(token) => self.sessions.get(token).copied().unwrap_or(false),
        }
    }

    fn set_unlocked(&mut self, actor: &Actor, unlocked: bool) {
        match actor {
            Actor::Even => self.even_unlocked = unlocked,
            Actor::Own(token) => {
                self.sessions.insert(token.clone(), unlocked);
            }
        }
    }

    /// The routes that need no session: signing in to the vault's own lock.
    fn door(&mut self, parts: &[&str], body: &Value) -> Option<Answer> {
        let own = self.account.as_ref().filter(|account| account.own_lock());
        let known = |email: &str| email == EMAIL;
        Some(match parts {
            ["sign-in", "start"] => {
                let Some(email) = text(body, &["email"]) else {
                    return Some(invalid());
                };
                match own.filter(|_| known(&email)) {
                    Some(account) => (200, json!({ "kdf": account.kdf })),
                    // Shaped like a real answer, whoever asks.
                    None => (
                        200,
                        json!({ "kdf": { "alg": "argon2id", "m": 65536, "t": 3, "p": 1, "salt": "AAAAAAAAAAAAAAAAAAAAAA==", "v": 2 } }),
                    ),
                }
            }
            ["sign-in"] | ["sign-in", "recover"] => {
                let (Some(email), Some(auth_key)) = (text(body, &["email"]), text(body, &["authKey"])) else {
                    return Some(invalid());
                };
                let Some(account) = own.filter(|_| known(&email)) else {
                    return Some(wrong());
                };
                let (expected, wrapped) = if parts.len() == 2 {
                    (
                        &account.recovery_auth_hash,
                        account.recovery_wrapped_account_key.clone(),
                    )
                } else {
                    (&account.auth_hash, account.wrapped_account_key.clone())
                };
                if hash_of(&auth_key) != *expected {
                    return Some(wrong());
                }
                let token = format!("evv_{}", uuid::Uuid::new_v4().simple());
                self.sessions.insert(token.clone(), true);
                let mut answer = self.unlocked_answer(&wrapped);
                answer["token"] = json!(token);
                answer["user"] = json!({ "id": USER, "email": EMAIL });
                (200, answer)
            }
            _ => return None,
        })
    }

    fn answer(&mut self, method: &str, parts: &[&str], actor: &Actor, body: Value) -> Answer {
        match (method, parts) {
            ("GET", ["account"]) => match &self.account {
                Some(account) => (
                    200,
                    json!({ "exists": true, "unlocked": self.is_unlocked(actor), "kdf": account.kdf }),
                ),
                None => (200, json!({ "exists": false })),
            },
            ("POST", ["account"]) => {
                if self.account.is_some() || *actor != Actor::Even {
                    return (409, json!({ "error": "You already have a vault." }));
                }
                let field = |path: &[&str]| text(&body, path);
                let (
                    Some((kdf, auth_key, wrapped_account_key, wrapped_secret_key)),
                    Some(recovery_auth_key),
                    Some(recovery_wrapped_account_key),
                    Some(wrapped_recovery_key),
                    Some(public_key),
                    Some(wrapped_private_key),
                    Some(vault_id),
                    Some(wrapped_vault_key),
                ) = (
                    password_lock(&body),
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
                let own = kdf["v"] == 2;
                self.account = Some(Account {
                    kdf,
                    auth_hash: hash_of(&auth_key),
                    wrapped_account_key: wrapped_account_key.clone(),
                    wrapped_secret_key,
                    recovery_auth_hash: hash_of(&recovery_auth_key),
                    recovery_wrapped_account_key,
                    wrapped_recovery_key,
                    public_key,
                    wrapped_private_key,
                    vault_id,
                    wrapped_vault_key,
                });
                // A vault with its own lock opens through that, not through this Even session.
                self.even_unlocked = !own;
                (201, self.unlocked_answer(&wrapped_account_key))
            }
            ("POST", ["unlock"]) | ("POST", ["recover"]) => {
                let Some(auth_key) = text(&body, &["authKey"]) else {
                    return invalid();
                };
                let Some(account) = &self.account else { return missing() };
                if *actor == Actor::Even && account.own_lock() {
                    return moved();
                }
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
                    return wrong();
                }
                self.set_unlocked(actor, true);
                (200, self.unlocked_answer(&wrapped))
            }
            // Starting over: only an Even session, and only a vault that still opens through Even.
            ("DELETE", ["account"]) => {
                if *actor != Actor::Even {
                    return invalid();
                }
                match &self.account {
                    None => return missing(),
                    Some(account) if account.own_lock() => return moved(),
                    Some(_) => {}
                }
                self.account = None;
                self.items.clear();
                self.sessions.clear();
                self.even_unlocked = false;
                (200, json!({ "ok": true }))
            }
            ("POST", ["lock"]) => {
                self.set_unlocked(actor, false);
                (200, json!({ "ok": true }))
            }
            ("POST", ["sign-out"]) => {
                if let Actor::Own(token) = actor {
                    self.sessions.remove(token);
                }
                (200, json!({ "ok": true }))
            }
            _ if !self.is_unlocked(actor) => locked(),
            ("PUT", ["password"]) => {
                let Some((kdf, auth_key, wrapped, wrapped_secret_key)) = password_lock(&body) else {
                    return invalid();
                };
                if !self.proven(&body) {
                    return wrong();
                }
                let own = kdf["v"] == 2;
                let account = self.account.as_mut().expect("an account");
                // The way back is closed.
                if account.own_lock() && !own {
                    return invalid();
                }
                account.kdf = kdf;
                account.auth_hash = hash_of(&auth_key);
                account.wrapped_account_key = wrapped;
                account.wrapped_secret_key = wrapped_secret_key;
                // Every other device proves the new lock; with an own lock no Even session opens anything.
                if own || *actor != Actor::Even {
                    self.even_unlocked = false;
                }
                for (token, unlocked) in self.sessions.iter_mut() {
                    if *actor != Actor::Own(token.clone()) {
                        *unlocked = false;
                    }
                }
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
                    return wrong();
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
            ("GET", ["shares"]) => (200, json!({ "shares": self.shares.values().collect::<Vec<_>>() })),
            ("POST", ["shares"]) => {
                let (Some(id), Some(vault_id), Some(about), Some(_), Some(_)) = (
                    text(&body, &["id"]),
                    text(&body, &["vaultId"]),
                    text(&body, &["about"]),
                    text(&body, &["data"]),
                    text(&body, &["authKey"]),
                ) else {
                    return invalid();
                };
                let share = json!({
                    "id": id, "vaultId": vault_id, "about": about, "once": body["once"], "opens": 0,
                    "openedAt": null, "createdAt": self.now(), "expiresAt": "2126-12-20T10:00:00.000Z",
                });
                self.shares.insert(id, share.clone());
                (201, json!({ "share": share }))
            }
            ("DELETE", ["shares", id]) => match self.shares.remove(*id) {
                Some(_) => (200, json!({ "ok": true })),
                None => missing(),
            },
            _ => missing(),
        }
    }

    /// One request: the trusted origin first, then the door or who is asking.
    fn handle(&mut self, method: &str, path: &str, bearer: Option<&str>, origin: Option<&str>, raw: String) -> Answer {
        if method != "GET" && origin != Some(DESKTOP_ORIGIN) {
            // requireTrustedOrigin: a change from an unknown origin is refused.
            return (403, json!({ "error": "Untrusted origin." }));
        }
        let body: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        self.seen.push((method.to_string(), path.to_string(), raw));
        // Better Auth's own route: the Even session ends.
        if (method, path) == ("POST", "/api/auth/sign-out") {
            if bearer == Some(EVEN_TOKEN) {
                self.even_gone = true;
                self.even_unlocked = false;
            }
            return (200, json!({ "success": true }));
        }
        let Some(path) = path.strip_prefix("/api/vault/") else {
            return missing();
        };
        let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
        if method == "POST" && !self.older {
            if let Some(answer) = self.door(&parts, &body) {
                return answer;
            }
        }
        let actor = match bearer {
            Some(token) if self.sessions.contains_key(token) => Actor::Own(token.to_string()),
            Some(EVEN_TOKEN) if !self.even_gone => Actor::Even,
            _ => return signed_out(),
        };
        self.answer(method, &parts, &actor, body)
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
    let bearer = headers
        .get("authorization")
        .and_then(|value| value.strip_prefix("Bearer "));
    let (status, answer) =
        state
            .lock()
            .ok()?
            .handle(&method, &path, bearer, headers.get("origin").map(String::as_str), raw);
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

    /// Ends every grant, as half a day going by does.
    pub fn expire_unlock(&self) {
        let mut state = self.state.lock().expect("the state");
        state.even_unlocked = false;
        state.sessions.values_mut().for_each(|unlocked| *unlocked = false);
    }

    /// Ends every vault session, as a device left unused for months finds.
    pub fn expire_sessions(&self) {
        self.state.lock().expect("the state").sessions.clear();
    }

    /// Every request that came in, as "METHOD path".
    pub fn asked(&self) -> Vec<String> {
        let state = self.state.lock().expect("the state");
        state
            .seen
            .iter()
            .map(|(method, path, _)| format!("{method} {path}"))
            .collect()
    }

    /// Makes this the API from before the vault's own lock, as a release behind the app is.
    pub fn be_older(&self) {
        self.state.lock().expect("the state").older = true;
    }

    /// Signs in to Even once more, after the app ended its own session there.
    pub fn another_even_session(&self) {
        self.state.lock().expect("the state").even_gone = false;
    }

    /// Whether the Even session was ended.
    pub fn even_session_ended(&self) -> bool {
        self.state.lock().expect("the state").even_gone
    }

    /// A vault from before the lock of its own, as the Even app made them.
    pub fn with_older_vault(
        &self,
        account: &even_vault_core::keys::NewAccount,
        vault_id: &str,
        wrapped_vault_key: &str,
    ) {
        let mut state = self.state.lock().expect("the state");
        state.account = Some(Account {
            kdf: serde_json::to_value(&account.password.kdf).expect("a kdf"),
            auth_hash: hash_of(&account.password.auth_key),
            wrapped_account_key: account.password.wrapped_account_key.clone(),
            wrapped_secret_key: None,
            recovery_auth_hash: hash_of(&account.recovery.auth_key),
            recovery_wrapped_account_key: account.recovery.wrapped_account_key.clone(),
            wrapped_recovery_key: account.recovery.wrapped_recovery_key.clone(),
            public_key: account.public_key.clone(),
            wrapped_private_key: account.wrapped_private_key.clone(),
            vault_id: vault_id.to_string(),
            wrapped_vault_key: wrapped_vault_key.to_string(),
        });
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use even_vault_core::bytes::{to_base64, to_base64url};
    use even_vault_core::items::{Login, VaultItem};
    use even_vault_core::keys;
    use even_vault_core::recovery::parse_recovery_key;
    use even_vault_core::secret::{format_secret_key, new_secret_key, parse_secret_key, SecretKey};
    use even_vault_core::share::{read_share_link, Along};

    use super::{FakeApi, EMAIL, EVEN_TOKEN, USER};
    use crate::api::{self, Client, User};
    use crate::link::Link;
    use crate::share::{self, Choices};
    use crate::vault::{self, Error, Opened, Remote, Vault};

    const PASSWORD: &str = "correct horse battery staple";
    const NEXT_PASSWORD: &str = "a whole new master password";
    const LAST_PASSWORD: &str = "yet another master password";
    const SECRET: &str = "hunter2-is-not-a-password";

    /// Nobody yet: the door of the vault's own lock.
    fn door(api: &FakeApi) -> Client {
        Client::at(&api.url, "")
    }

    /// Signed in to Even, as after the browser.
    fn even(api: &FakeApi) -> Remote {
        Remote::new(Client::at(&api.url, EVEN_TOKEN))
    }

    fn user() -> User {
        User {
            id: USER.into(),
            email: EMAIL.into(),
        }
    }

    /// A new vault with its own lock, and the secret key that was kept before the API heard of it.
    fn set_up(api: &FakeApi) -> (Opened, zeroize::Zeroizing<String>, SecretKey) {
        let kept = RefCell::new(None);
        let (opened, recovery_key) = vault::setup(&even(api), &door(api), &user(), PASSWORD, false, |secret_key| {
            *kept.borrow_mut() = Some(secret_key.clone())
        })
        .unwrap();
        (
            opened,
            recovery_key,
            kept.into_inner().expect("the secret key was kept"),
        )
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

    #[test]
    fn takes_a_vault_through_its_whole_life() {
        let api = FakeApi::start();
        let door = door(&api);

        // No vault yet; then one with its own lock, open, with a secret key and a recovery key to keep.
        assert!(!vault::account(&even(&api)).unwrap().exists);
        let (first, recovery_key, secret_key) = set_up(&api);
        let Opened {
            remote: here,
            mut vault,
            ..
        } = first;
        assert!(vault.entries.is_empty());
        assert_eq!(recovery_key.len(), 49);
        assert_eq!(*vault.recovery_key().unwrap(), *recovery_key);
        assert_eq!(*vault.secret_key().unwrap(), *format_secret_key(&secret_key));
        assert!(vault.kdf().own_lock());
        // The Even session did its one job and is gone; it would open nothing anyway.
        assert!(api.even_session_ended());

        // An item is saved, and read back on a new device: e-mail address, secret key and master password.
        let id = save(&here, &mut vault, None, &login("GitHub", SECRET)).unwrap();
        assert!(matches!(
            vault::sign_in(&door, EMAIL, &secret_key, "not the master password", false),
            Err(Error::WrongKey)
        ));
        // The right master password without the right secret key gets nowhere, nor does another address.
        assert!(matches!(
            vault::sign_in(&door, EMAIL, &new_secret_key(), PASSWORD, false),
            Err(Error::WrongKey)
        ));
        assert!(matches!(
            vault::sign_in(&door, "someone@else.example", &secret_key, PASSWORD, false),
            Err(Error::WrongKey)
        ));
        // However the address is typed.
        let second = vault::sign_in(&door, "  Sam@Example.NL ", &secret_key, PASSWORD, false).unwrap();
        let link = second.link();
        assert_eq!((link.email.as_str(), link.user_id.as_str()), (EMAIL, USER));
        assert_eq!(parse_secret_key(&link.secret_key).unwrap(), secret_key);
        let Opened {
            remote: there,
            vault: mut other,
            ..
        } = second;
        assert_eq!(other.entries.len(), 1);
        assert_eq!(title_of(&other, &id), "GitHub");
        assert_eq!(*other.recovery_key().unwrap(), *recovery_key);

        // That device locks, and opens again with the master password alone.
        vault::lock(&there);
        assert!(matches!(vault::items(&there), Err(Error::Locked)));
        assert!(matches!(
            vault::unlock(&door, &link, "wrong", false),
            Err(Error::WrongKey)
        ));
        let again = vault::unlock(&door, &link, PASSWORD, false).unwrap();
        assert_eq!(again.link().token, link.token);
        assert_eq!(again.vault.entries.len(), 1);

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
        let binned = save(&here, &mut vault, None, &login("Old", SECRET)).unwrap();
        vault::trash(&here, &binned).unwrap();
        vault::remove(&here, &binned).unwrap();
        vault.replace_all(vault::items(&here).unwrap());
        assert_eq!(vault.entries.len(), 1);
        assert!(vault.entry(&id).unwrap().deleted_at.is_none());

        // A new master password: the old one stops opening the vault, the secret key stays.
        let keys = vault.lock_keys();
        assert!(matches!(
            vault::change_password(&here, &keys, "wrong", NEXT_PASSWORD, false),
            Err(Error::WrongKey)
        ));
        let kdf = vault::change_password(&here, &keys, PASSWORD, NEXT_PASSWORD, false).unwrap();
        assert!(kdf.own_lock());
        vault.password_changed(kdf);
        // The other device has to prove the new one.
        assert!(matches!(vault::items(&there), Err(Error::Locked)));
        assert!(matches!(
            vault::unlock(&door, &link, PASSWORD, false),
            Err(Error::WrongKey)
        ));
        assert_eq!(
            vault::unlock(&door, &link, NEXT_PASSWORD, false)
                .unwrap()
                .vault
                .entries
                .len(),
            1
        );
        assert!(matches!(
            vault::sign_in(&door, EMAIL, &secret_key, PASSWORD, false),
            Err(Error::WrongKey)
        ));

        // A new recovery key: the old one stops working.
        let keys = vault.lock_keys();
        let (renewed, wrapped) = vault::renew_recovery_key(&here, &keys, NEXT_PASSWORD).unwrap();
        vault.recovery_renewed(wrapped);
        assert_ne!(*renewed, *recovery_key);
        assert_eq!(*vault.recovery_key().unwrap(), *renewed);

        // Forgot the master password, on a device that has nothing: the e-mail address and the recovery
        // key open the vault, put a new password on it and bring the secret key back.
        assert!(matches!(
            vault::recover(&door, EMAIL, &recovery_key, LAST_PASSWORD, false),
            Err(Error::WrongKey)
        ));
        assert!(matches!(
            vault::recover(&door, EMAIL, "not a recovery key", LAST_PASSWORD, false),
            Err(Error::WrongKey)
        ));
        assert!(matches!(
            vault::recover(&door, "someone@else.example", &renewed, LAST_PASSWORD, false),
            Err(Error::WrongKey)
        ));
        let (recovered, newest) = vault::recover(&door, EMAIL, &renewed, LAST_PASSWORD, false).unwrap();
        assert_eq!(parse_secret_key(&recovered.link().secret_key).unwrap(), secret_key);
        assert_eq!(title_of(&recovered.vault, &id), "GitHub (both)");
        assert_ne!(*newest, *renewed);
        assert_eq!(*recovered.vault.recovery_key().unwrap(), *newest);
        assert!(matches!(
            vault::unlock(&door, &link, NEXT_PASSWORD, false),
            Err(Error::WrongKey)
        ));
        assert_eq!(
            vault::unlock(&door, &link, LAST_PASSWORD, false)
                .unwrap()
                .vault
                .entries
                .len(),
            1
        );

        // A device that signs out is forgotten by the API; with its secret key it can sign in again.
        vault::sign_out(&there);
        assert!(matches!(vault::items(&there), Err(Error::Api(api::Error::SignedOut))));
        let Opened {
            remote: sharer,
            vault: shared,
            ..
        } = vault::sign_in(&door, EMAIL, &secret_key, LAST_PASSWORD, false).unwrap();
        assert_eq!(shared.entries.len(), 1);
        let id = shared.entries[0].id.clone();

        // A login shared by a link: whoever has the link opens the copy, the API can't.
        let entry = shared.entry(&id).unwrap().clone();
        let mut with_code = Login::default();
        with_code.title = "GitHub".into();
        with_code.password = SECRET.into();
        with_code.totp = "JBSWY3DPEHPK3PXP".into();
        let choices = Choices {
            hours: 24,
            once: true,
            along: Along::default(),
        };
        let (pending, url) = shared
            .prepare_share(&entry, &VaultItem::Login(with_code), &choices, "https://example.nl")
            .unwrap();
        let made = share::send(&sharer, &pending).unwrap();
        let (share_id, secret) = read_share_link(&url).unwrap();
        assert_eq!(made.id, share_id);
        let links = share::list(&sharer).unwrap();
        assert_eq!(shared.shares_of(&id, links.clone()).len(), 1);
        assert!(shared.shares_of("another item", links).is_empty());
        share::stop(&sharer, &share_id).unwrap();
        // Stopped already, here or elsewhere: no error.
        share::stop(&sharer, &share_id).unwrap();
        assert!(share::list(&sharer).unwrap().is_empty());
        let url_secret = to_base64url(secret.as_slice());

        // Nothing readable ever left this device: not a password, a title, a user name or a key.
        let sent = api.everything_sent();
        let secret_key_text = format_secret_key(&secret_key);
        for secret in [
            PASSWORD,
            NEXT_PASSWORD,
            LAST_PASSWORD,
            SECRET,
            "GitHub",
            "someone@example.com",
            recovery_key.as_str(),
            renewed.as_str(),
            newest.as_str(),
            secret_key_text.as_str(),
            &to_base64(secret_key.as_slice()),
            url_secret.as_str(),
            &to_base64(secret.as_slice()),
        ] {
            assert!(!sent.contains(secret), "{secret:?} was sent to the API");
        }
        assert!(sent.contains("wrappedAccountKey") && sent.contains("wrappedSecretKey"));

        // `VAULT_FIXTURE=write cargo test` keeps what was sent, for the web's validators to check.
        if std::env::var("VAULT_FIXTURE").as_deref() == Ok("write") {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/core/tests/fixtures/requests.json");
            std::fs::write(path, serde_json::to_string_pretty(&api.requests()).unwrap() + "\n").unwrap();
        }
    }

    /// A vault as the Even app made it: opened by an Even session and the master password alone.
    fn older_vault(api: &FakeApi) -> zeroize::Zeroizing<String> {
        let account = keys::create_account(USER, PASSWORD, None).unwrap();
        let vault_id = uuid::Uuid::new_v4().to_string();
        let vault_key = keys::create_vault_key(USER, &vault_id, &account.account_key);
        api.with_older_vault(&account, &vault_id, &vault_key.wrapped_key);
        account.recovery_key.clone()
    }

    #[test]
    fn moves_an_older_vault_to_its_own_lock() {
        let api = FakeApi::start();
        let door = door(&api);
        let recovery_key = older_vault(&api);
        let kdf = vault::account(&even(&api)).unwrap().kdf.unwrap();
        assert!(!kdf.own_lock());

        // Nobody signs in to it at the door yet, whatever they hold.
        assert!(matches!(
            vault::sign_in(&door, EMAIL, &new_secret_key(), PASSWORD, false),
            Err(Error::WrongKey)
        ));
        assert!(matches!(
            vault::recover(&door, EMAIL, &recovery_key, NEXT_PASSWORD, false),
            Err(Error::WrongKey)
        ));

        // A wrong master password moves nothing.
        assert!(matches!(
            vault::move_in(&even(&api), &door, &user(), &kdf, "wrong", false, |_| {}),
            Err(Error::WrongKey)
        ));
        assert!(!vault::account(&even(&api)).unwrap().kdf.unwrap().own_lock());

        // The right one does: the secret key is kept first, and the vault opens through its own lock.
        let kept = RefCell::new(None);
        let moved = vault::move_in(&even(&api), &door, &user(), &kdf, PASSWORD, false, |secret_key| {
            *kept.borrow_mut() = Some(secret_key.clone())
        })
        .unwrap();
        let secret_key = kept.into_inner().unwrap();
        assert_eq!(parse_secret_key(&moved.link().secret_key).unwrap(), secret_key);
        assert!(moved.vault.kdf().own_lock());
        // The recovery key is the one the person kept already.
        assert_eq!(*moved.vault.recovery_key().unwrap(), *recovery_key);
        assert!(api.even_session_ended());
        let mut vault = moved.vault;
        let id = save(&moved.remote, &mut vault, None, &login("GitHub", SECRET)).unwrap();

        // A new device signs in at the door; the same master password as before.
        let there = vault::sign_in(&door, EMAIL, &secret_key, PASSWORD, false).unwrap();
        assert_eq!(title_of(&there.vault, &id), "GitHub");
    }

    /// An older API would keep the new lock without its secret key, and nothing would open
    /// the vault again: the app has to stop before it sends one.
    #[test]
    fn changes_nothing_when_the_api_is_from_before_the_own_lock() {
        let api = FakeApi::start();
        api.be_older();
        let door = door(&api);
        let kept = RefCell::new(false);
        let keep = |_: &SecretKey| *kept.borrow_mut() = true;

        // No vault yet: none is made.
        assert!(matches!(
            vault::setup(&even(&api), &door, &user(), PASSWORD, false, keep),
            Err(Error::NotReady)
        ));
        assert!(vault::account(&even(&api)).unwrap().kdf.is_none());

        // An older vault: its lock stays as it was, with the right master password and with the recovery key.
        let recovery_key = older_vault(&api);
        let kdf = vault::account(&even(&api)).unwrap().kdf.unwrap();
        assert!(matches!(
            vault::move_in(&even(&api), &door, &user(), &kdf, PASSWORD, false, keep),
            Err(Error::NotReady)
        ));
        assert!(matches!(
            vault::recover_in(&even(&api), &door, &user(), &recovery_key, NEXT_PASSWORD, false, keep),
            Err(Error::NotReady)
        ));
        assert!(matches!(
            vault::start_over(&even(&api), &door, &user()),
            Err(Error::NotReady)
        ));
        assert!(!vault::account(&even(&api)).unwrap().kdf.unwrap().own_lock());
        assert!(!*kept.borrow());
        assert!(!api.even_session_ended());
        // Only questions went out: who the vault is of, and whether the API has a door.
        let asked = api.asked();
        assert!(asked
            .iter()
            .all(|request| { request == "GET /api/vault/account" || request == "POST /api/vault/sign-in/start" }));
    }

    #[test]
    fn starts_over_from_an_older_vault() {
        let api = FakeApi::start();
        let door = door(&api);
        let old_recovery_key = older_vault(&api);

        // No password and no key asked: the Even session says whose vault it is.
        vault::start_over(&even(&api), &door, &user()).unwrap();
        assert!(vault::account(&even(&api)).unwrap().kdf.is_none());
        // There is nothing to delete a second time.
        assert_eq!(
            api::Error::status(&match vault::start_over(&even(&api), &door, &user()) {
                Err(Error::Api(error)) => error,
                other => panic!("expected a refusal, got {:?}", other.err()),
            }),
            Some(404)
        );

        // A new vault in its place: its own lock, a new recovery key, nothing in it.
        let (opened, recovery_key, secret_key) = set_up(&api);
        assert!(opened.vault.kdf().own_lock());
        assert_ne!(*recovery_key, *old_recovery_key);
        assert!(vault::items(&opened.remote).unwrap().is_empty());
        assert!(vault::sign_in(&door, EMAIL, &secret_key, PASSWORD, false).is_ok());
        // The old recovery key opens nothing of it.
        assert!(matches!(
            vault::recover(&door, EMAIL, &old_recovery_key, NEXT_PASSWORD, false),
            Err(Error::WrongKey)
        ));

        // And this one is not Even's to delete any more.
        api.another_even_session();
        assert!(matches!(
            vault::start_over(&even(&api), &door, &user()),
            Err(Error::Moved)
        ));
        assert!(vault::account(&even(&api)).unwrap().kdf.unwrap().own_lock());
        assert!(vault::sign_in(&door, EMAIL, &secret_key, PASSWORD, false).is_ok());
    }

    #[test]
    fn an_even_session_opens_nothing_of_a_vault_with_its_own_lock() {
        let api = FakeApi::start();
        let door = door(&api);
        let recovery_key = older_vault(&api);
        let kdf = vault::account(&even(&api)).unwrap().kdf.unwrap();
        let moved = vault::move_in(&even(&api), &door, &user(), &kdf, PASSWORD, false, |_| {}).unwrap();
        // Another Even session, as the web app or the browser extension holds: still signed in.
        api.another_even_session();
        let other = even(&api);
        // It sees the vault is there, and that is all.
        assert!(vault::account(&other).unwrap().kdf.unwrap().own_lock());
        assert!(matches!(vault::items(&other), Err(Error::Locked)));
        // The old proof of the master password is refused as moved, and so is the app's own way in.
        assert!(matches!(
            vault::move_in(&other, &door, &user(), &kdf, PASSWORD, false, |_| {}),
            Err(Error::Moved)
        ));
        let now = vault::account(&other).unwrap().kdf.unwrap();
        assert!(matches!(
            vault::move_in(&other, &door, &user(), &now, PASSWORD, false, |_| {}),
            Err(Error::Moved)
        ));
        // Nor can a lock without a secret key be put back, even with proof of the recovery key.
        let proof = keys::derive_from_recovery(&parse_recovery_key(&recovery_key).unwrap());
        let back = serde_json::json!({
            "proof": { "by": "recovery", "authKey": to_base64(proof.auth_key.as_slice()) },
            "password": keys::create_account(USER, PASSWORD, None).unwrap().password,
        });
        let refused = moved
            .remote
            .client()
            .send(api::Method::Put, "/api/vault/password", Some(back));
        assert_eq!(refused.unwrap_err().status(), Some(400));
        assert!(vault::account(&other).unwrap().kdf.unwrap().own_lock());
    }

    #[test]
    fn recovers_an_older_vault_into_its_own_lock() {
        let api = FakeApi::start();
        let door = door(&api);
        let recovery_key = older_vault(&api);
        assert!(matches!(
            vault::recover_in(
                &even(&api),
                &door,
                &user(),
                "not a recovery key",
                NEXT_PASSWORD,
                false,
                |_| {}
            ),
            Err(Error::WrongKey)
        ));
        let (opened, newest) =
            vault::recover_in(&even(&api), &door, &user(), &recovery_key, NEXT_PASSWORD, false, |_| {}).unwrap();
        assert_ne!(*newest, *recovery_key);
        assert_eq!(*opened.vault.recovery_key().unwrap(), *newest);
        let secret_key = parse_secret_key(&opened.link().secret_key).unwrap();
        // The new master password and the secret key open it; the old recovery key is done.
        assert!(vault::sign_in(&door, EMAIL, &secret_key, NEXT_PASSWORD, false).is_ok());
        assert!(matches!(
            vault::sign_in(&door, EMAIL, &secret_key, PASSWORD, false),
            Err(Error::WrongKey)
        ));
        assert!(matches!(
            vault::recover(&door, EMAIL, &recovery_key, LAST_PASSWORD, false),
            Err(Error::WrongKey)
        ));
        assert!(vault::recover(&door, EMAIL, &newest, LAST_PASSWORD, false).is_ok());
    }

    #[test]
    fn asks_for_the_master_password_again_when_the_grant_ran_out() {
        let api = FakeApi::start();
        let door = door(&api);
        let (opened, _, _) = set_up(&api);
        let link = opened.link();
        let here = opened.remote;

        // Set to lock by itself: nothing is kept, so the API's limit locks here too.
        api.expire_unlock();
        assert!(matches!(vault::items(&here), Err(Error::Locked)));

        // Set never to lock: the proof kept in memory opens it again, unseen.
        let here = vault::unlock(&door, &link, PASSWORD, true).unwrap().remote;
        api.expire_unlock();
        assert!(vault::items(&here).unwrap().is_empty());

        // Locking drops that proof.
        vault::lock(&here);
        assert!(matches!(vault::items(&here), Err(Error::Locked)));
    }

    #[test]
    fn a_device_whose_session_ran_out_signs_in_again_with_the_master_password() {
        let api = FakeApi::start();
        let door = door(&api);
        let (opened, _, _) = set_up(&api);
        let link = opened.link();
        api.expire_sessions();
        assert!(matches!(
            vault::items(&opened.remote),
            Err(Error::Api(api::Error::SignedOut))
        ));
        // A wrong password is a wrong password, not a reason to ask for the secret key again.
        assert!(matches!(
            vault::unlock(&door, &link, "wrong", false),
            Err(Error::WrongKey)
        ));
        let again = vault::unlock(&door, &link, PASSWORD, false).unwrap();
        assert_ne!(again.link().token, link.token);
        assert_eq!(again.link().secret_key, link.secret_key);
        assert!(vault::items(&again.remote).unwrap().is_empty());
        // The same for a device that has the secret key and never had a session.
        let mut fresh: Link = link.clone();
        fresh.token = String::new();
        assert!(vault::unlock(&door, &fresh, PASSWORD, false).is_ok());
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
