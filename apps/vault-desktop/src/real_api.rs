//! The app's own client against the real API (apps/api) and a real database,
//! where the other tests use the stand-in (src/fake_api.rs). Run by
//! `scripts/api-test.sh`, which starts both for the run and signs three people
//! in to Even: one without a vault, and two who get a vault from before the
//! lock of its own.

use even_vault_core::bytes::to_base64;
use even_vault_core::items::{Login, VaultItem};
use even_vault_core::keys;
use even_vault_core::recovery::parse_recovery_key;
use even_vault_core::secret::{new_secret_key, parse_secret_key, SecretKey};
use even_vault_core::share::{derive_from_share, new_share_secret, open_share, read_share_link, Along};
use even_vault_core::wire::{KdfParams, NewVault, Setup};
use serde_json::{json, Value};

use crate::api::{self, Client, Method};
use crate::share::{self, Choices};
use crate::vault::{self, Error, Opened, Remote, Vault};

const PASSWORD: &str = "correct horse battery staple";
const NEXT_PASSWORD: &str = "a whole new master password";
const LAST_PASSWORD: &str = "yet another master password";

fn login(title: &str) -> VaultItem {
    let mut login = Login::default();
    login.title = title.into();
    login.username = "someone@example.com".into();
    login.password = "hunter2-is-not-a-password".into();
    VaultItem::Login(login)
}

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

fn kdf_for(door: &Client, email: &str) -> KdfParams {
    let answer = door
        .send(
            Method::Post,
            "/api/vault/sign-in/start",
            Some(json!({ "email": email })),
        )
        .unwrap();
    serde_json::from_value(answer["kdf"].clone()).unwrap()
}

#[test]
#[ignore = "needs the real API and a database: sh scripts/api-test.sh"]
fn real_api_takes_a_new_vault_through_its_whole_life() {
    let base = std::env::var("EVEN_TEST_API").expect("EVEN_TEST_API");
    let door = Client::at(&base, "");
    let even = Remote::new(Client::at(&base, "test-even-session-new"));
    let user = even.client().session().unwrap();
    assert_eq!(user.email, "sam@example.nl");
    assert!(!vault::account(&even).unwrap().exists);

    // An address without a vault gets an answer shaped like any other, the same every time.
    let made_up = kdf_for(&door, &user.email);
    assert!(made_up.own_lock() && keys::valid_kdf(&made_up));
    assert_eq!(kdf_for(&door, &user.email), made_up);
    assert_ne!(kdf_for(&door, "nobody@example.nl").salt, made_up.salt);
    assert!(matches!(
        vault::sign_in(&door, &user.email, &new_secret_key(), PASSWORD, false),
        Err(Error::WrongKey)
    ));

    // A vault with its own lock; the Even session that said whose it is, is ended.
    let (first, recovery_key) = vault::setup(&even, &door, &user, PASSWORD, false, |_| {}).unwrap();
    let secret_key = parse_secret_key(&first.link().secret_key).unwrap();
    assert!(matches!(vault::account(&even), Err(Error::Api(api::Error::SignedOut))));
    assert_ne!(kdf_for(&door, &user.email).salt, made_up.salt);
    let Opened {
        remote: here,
        mut vault,
        ..
    } = first;
    assert!(vault.kdf().own_lock());
    assert_eq!(*vault.recovery_key().unwrap(), *recovery_key);

    // A new device: the address however it is typed, the secret key and the master password.
    let id = save(&here, &mut vault, None, &login("GitHub")).unwrap();
    assert!(matches!(
        vault::sign_in(&door, &user.email, &secret_key, "not the master password", false),
        Err(Error::WrongKey)
    ));
    assert!(matches!(
        vault::sign_in(&door, &user.email, &new_secret_key(), PASSWORD, false),
        Err(Error::WrongKey)
    ));
    let second = vault::sign_in(&door, " Sam@Example.NL ", &secret_key, PASSWORD, false).unwrap();
    let link = second.link();
    assert_eq!(link.email, "sam@example.nl");
    assert_eq!(link.user_id, user.id);
    let Opened {
        remote: there,
        vault: mut other,
        ..
    } = second;
    assert_eq!(title_of(&other, &id), "GitHub");

    // Locked, and open again with the master password alone, on the same vault session.
    vault::lock(&there);
    assert!(matches!(vault::items(&there), Err(Error::Locked)));
    assert!(matches!(
        vault::unlock(&door, &link, "wrong", false),
        Err(Error::WrongKey)
    ));
    let again = vault::unlock(&door, &link, PASSWORD, false).unwrap();
    assert_eq!(again.link().token, link.token);

    // Two devices and one item; the bin.
    save(&here, &mut vault, Some(&id), &login("GitHub (work)")).unwrap();
    assert!(matches!(
        save(&there, &mut other, Some(&id), &login("GitHub (mine)")),
        Err(Error::Conflict)
    ));
    assert_eq!(title_of(&other, &id), "GitHub (work)");
    assert!(vault::remove(&here, &id).is_err());
    vault::trash(&here, &id).unwrap();
    vault::restore(&here, &id).unwrap();

    // A new master password: the other device has to prove it.
    let keys = vault.lock_keys();
    assert!(matches!(
        vault::change_password(&here, &keys, "wrong", NEXT_PASSWORD, false),
        Err(Error::WrongKey)
    ));
    vault.password_changed(vault::change_password(&here, &keys, PASSWORD, NEXT_PASSWORD, false).unwrap());
    assert!(vault::items(&here).is_ok());
    assert!(matches!(vault::items(&there), Err(Error::Locked)));
    assert!(matches!(
        vault::unlock(&door, &link, PASSWORD, false),
        Err(Error::WrongKey)
    ));
    assert!(vault::unlock(&door, &link, NEXT_PASSWORD, false).is_ok());

    // A new recovery key, then the vault recovered with it on a device that has nothing.
    let (renewed, wrapped) = vault::renew_recovery_key(&here, &vault.lock_keys(), NEXT_PASSWORD).unwrap();
    vault.recovery_renewed(wrapped);
    assert!(matches!(
        vault::recover(&door, &user.email, &recovery_key, LAST_PASSWORD, false),
        Err(Error::WrongKey)
    ));
    let (recovered, newest) = vault::recover(&door, &user.email, &renewed, LAST_PASSWORD, false).unwrap();
    assert_eq!(parse_secret_key(&recovered.link().secret_key).unwrap(), secret_key);
    assert_eq!(title_of(&recovered.vault, &id), "GitHub (work)");
    assert_eq!(*recovered.vault.recovery_key().unwrap(), *newest);
    assert!(vault::unlock(&door, &link, LAST_PASSWORD, false).is_ok());

    share_links(&base, &door, &user.email, &secret_key);

    // A device that signs out is forgotten; with the secret key it comes back.
    vault::sign_out(&there);
    assert!(matches!(vault::items(&there), Err(Error::Api(api::Error::SignedOut))));
    assert!(vault::unlock(&door, &link, LAST_PASSWORD, false).is_ok());
}

/// What the page at /share asks, as whoever has the link.
fn open_link(door: &Client, url: &str) -> Result<VaultItem, api::Error> {
    let (id, secret) = read_share_link(url).unwrap();
    let keys = derive_from_share(&secret);
    let answer = door.send(
        Method::Post,
        &format!("/api/share/{id}/open"),
        Some(json!({ "authKey": to_base64(keys.auth_key.as_slice()) })),
    )?;
    Ok(open_share(&keys.key, &id, answer["data"].as_str().unwrap()).unwrap())
}

/// Logins shared by a link: opened once, as often as wanted, with the wrong proof, stopped and locked.
fn share_links(base: &str, door: &Client, email: &str, secret_key: &SecretKey) {
    let gone = |result: Result<VaultItem, api::Error>| assert_eq!(result.unwrap_err().status(), Some(404));
    let Opened { remote, vault, .. } = vault::sign_in(door, email, secret_key, LAST_PASSWORD, false).unwrap();
    let entry = vault.entries.iter().find(|entry| entry.deleted_at.is_none()).unwrap();
    let Some(VaultItem::Login(login)) = &entry.item else {
        panic!("a login")
    };
    let make = |once: bool| {
        let choices = Choices {
            hours: 1,
            once,
            along: Along::default(),
        };
        let (pending, url) = vault
            .prepare_share(entry, login, &choices, "https://example.nl")
            .unwrap();
        share::send(&remote, &pending).unwrap();
        url
    };

    let once = make(true);
    let (id, _) = read_share_link(&once).unwrap();
    // Someone who saw the id but not the secret gets nothing, and uses nothing up.
    let proof = derive_from_share(&new_share_secret());
    assert!(door
        .send(
            Method::Post,
            &format!("/api/share/{id}/open"),
            Some(json!({ "authKey": to_base64(proof.auth_key.as_slice()) })),
        )
        .is_err());
    let opened = open_link(door, &once).unwrap();
    assert_eq!(opened.title(), login.title);
    gone(open_link(door, &once));

    let often = make(false);
    assert!(open_link(door, &often).is_ok() && open_link(door, &often).is_ok());
    let links = vault.shares_of(&entry.id, share::list(&remote).unwrap());
    assert_eq!(links.len(), 2);
    let (often_id, _) = read_share_link(&often).unwrap();
    share::stop(&remote, &often_id).unwrap();
    gone(open_link(door, &often));

    // Of many who open a link at the same moment, one gets it.
    let raced = make(true);
    let winners: usize = std::thread::scope(|scope| {
        let tries: Vec<_> = (0..8)
            .map(|_| scope.spawn(|| usize::from(open_link(&Client::at(base, ""), &raced).is_ok())))
            .collect();
        tries.into_iter().map(|open| open.join().unwrap()).sum()
    });
    assert_eq!(winners, 1);

    // Making, seeing and stopping links takes an open vault.
    vault::lock(&remote);
    assert!(matches!(share::list(&remote), Err(Error::Locked)));
    assert!(matches!(share::stop(&remote, &id), Err(Error::Locked)));
}

/// A vault as the Even app made it: the master password alone, opened by an Even session.
fn older_vault(web: &Remote, user: &api::User) -> keys::NewAccount {
    let account = keys::create_account(&user.id, PASSWORD, None).unwrap();
    let vault_id = uuid::Uuid::new_v4().to_string();
    let vault_key = keys::create_vault_key(&user.id, &vault_id, &account.account_key);
    let body = Setup {
        password: account.password.clone(),
        recovery: account.recovery.clone(),
        public_key: account.public_key.clone(),
        wrapped_private_key: account.wrapped_private_key.clone(),
        vault: NewVault {
            id: vault_id,
            wrapped_key: vault_key.wrapped_key,
        },
    };
    web.client()
        .send(
            Method::Post,
            "/api/vault/account",
            Some(serde_json::to_value(&body).unwrap()),
        )
        .unwrap();
    account
}

#[test]
#[ignore = "needs the real API and a database: sh scripts/api-test.sh"]
fn real_api_starts_over_from_an_older_vault() {
    let base = std::env::var("EVEN_TEST_API").expect("EVEN_TEST_API");
    let door = Client::at(&base, "");
    let web = Remote::new(Client::at(&base, "test-even-session-over-1"));
    let app = Remote::new(Client::at(&base, "test-even-session-over-2"));
    let user = web.client().session().unwrap();
    let old = older_vault(&web, &user);
    assert!(vault::account(&web).unwrap().unlocked);

    // The app deletes it through its own Even session, with nothing proven.
    vault::start_over(&app, &door, &user).unwrap();
    for even in [&web, &app] {
        let state = vault::account(even).unwrap();
        assert!(!state.exists && !state.unlocked);
    }
    let again = app.client().send(Method::Delete, "/api/vault/account", None);
    assert_eq!(again.unwrap_err().status(), Some(404));

    // A new vault in its place, with its own lock and nothing in it.
    let kept = std::cell::RefCell::new(None);
    let (opened, recovery_key) = vault::setup(&app, &door, &user, NEXT_PASSWORD, false, |secret_key| {
        *kept.borrow_mut() = Some(secret_key.clone())
    })
    .unwrap();
    let secret_key = kept.into_inner().unwrap();
    assert!(opened.vault.kdf().own_lock());
    assert!(vault::items(&opened.remote).unwrap().is_empty());
    assert_ne!(*recovery_key, *old.recovery_key);
    assert!(vault::sign_in(&door, &user.email, &secret_key, NEXT_PASSWORD, false).is_ok());
    // What opened the old vault opens nothing here.
    assert!(matches!(
        vault::sign_in(&door, &user.email, &secret_key, PASSWORD, false),
        Err(Error::WrongKey)
    ));
    assert!(matches!(
        vault::recover(&door, &user.email, &old.recovery_key, LAST_PASSWORD, false),
        Err(Error::WrongKey)
    ));

    // A vault with its own lock is not Even's to delete, nor a vault session's.
    assert!(matches!(vault::start_over(&web, &door, &user), Err(Error::Moved)));
    let own = opened.remote.client().send(Method::Delete, "/api/vault/account", None);
    assert_eq!(own.unwrap_err().status(), Some(400));
    assert!(vault::sign_in(&door, &user.email, &secret_key, NEXT_PASSWORD, false).is_ok());
}

#[test]
#[ignore = "needs the real API and a database: sh scripts/api-test.sh"]
fn real_api_moves_an_older_vault_and_closes_the_even_door() {
    let base = std::env::var("EVEN_TEST_API").expect("EVEN_TEST_API");
    let door = Client::at(&base, "");
    let web = Remote::new(Client::at(&base, "test-even-session-old-1"));
    let app = Remote::new(Client::at(&base, "test-even-session-old-2"));
    let user = web.client().session().unwrap();

    let account = older_vault(&web, &user);
    let state = vault::account(&web).unwrap();
    let kdf = state.kdf.clone().unwrap();
    assert!(state.unlocked && !kdf.own_lock());
    assert!(vault::items(&web).unwrap().is_empty());

    // Not at the door yet, whatever is held.
    assert!(matches!(
        vault::sign_in(&door, &user.email, &new_secret_key(), PASSWORD, false),
        Err(Error::WrongKey)
    ));
    assert!(matches!(
        vault::recover(&door, &user.email, &account.recovery_key, NEXT_PASSWORD, false),
        Err(Error::WrongKey)
    ));

    // The app moves it, through its own Even session.
    assert!(matches!(
        vault::move_in(&app, &door, &user, &kdf, "wrong", false, |_| {}),
        Err(Error::WrongKey)
    ));
    let moved = vault::move_in(&app, &door, &user, &kdf, PASSWORD, false, |_| {}).unwrap();
    let secret_key = parse_secret_key(&moved.link().secret_key).unwrap();
    assert!(moved.vault.kdf().own_lock());
    assert_eq!(*moved.vault.recovery_key().unwrap(), *account.recovery_key);
    let mut vault = moved.vault;
    let id = save(&moved.remote, &mut vault, None, &login("Moneybird")).unwrap();

    // The web's Even session, unlocked a moment ago, opens nothing any more.
    let state = vault::account(&web).unwrap();
    assert!(!state.unlocked && state.kdf.unwrap().own_lock());
    assert!(matches!(vault::items(&web), Err(Error::Locked)));
    let old_proof = json!({ "authKey": account.password.auth_key });
    for path in ["/api/vault/unlock", "/api/vault/recover"] {
        let refused = web
            .client()
            .send(Method::Post, path, Some(old_proof.clone()))
            .unwrap_err();
        assert_eq!(refused.status(), Some(409), "{path}");
        assert!(matches!(&refused, api::Error::Refused { body, .. } if body["moved"] == Value::Bool(true)));
    }
    assert!(matches!(
        vault::move_in(&web, &door, &user, &kdf, PASSWORD, false, |_| {}),
        Err(Error::Moved)
    ));

    // The way back is closed, even with proof of the recovery key.
    let proof = keys::derive_from_recovery(&parse_recovery_key(&account.recovery_key).unwrap());
    let back = json!({
        "proof": { "by": "recovery", "authKey": to_base64(proof.auth_key.as_slice()) },
        "password": keys::create_account(&user.id, PASSWORD, None).unwrap().password,
    });
    let refused = moved
        .remote
        .client()
        .send(Method::Put, "/api/vault/password", Some(back))
        .unwrap_err();
    assert_eq!(refused.status(), Some(400));

    // A new device signs in at the door with the same master password as before.
    let there = vault::sign_in(&door, &user.email, &secret_key, PASSWORD, false).unwrap();
    assert_eq!(title_of(&there.vault, &id), "Moneybird");
    // And the recovery key the person kept still recovers it, secret key included.
    let (recovered, _) = vault::recover(&door, &user.email, &account.recovery_key, NEXT_PASSWORD, false).unwrap();
    assert_eq!(parse_secret_key(&recovered.link().secret_key).unwrap(), secret_key);

    // A request without a trusted origin never gets as far as a route.
    let stranger = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .new_agent()
        .post(format!("{base}/api/vault/sign-in/start"))
        .send_json(json!({ "email": user.email }))
        .unwrap();
    assert_eq!(stranger.status().as_u16(), 403);
}
