//! The web (packages/vault-core, TypeScript) and this crate must keep one
//! format, byte for byte: a vault made by one opens in the other.
//!
//! `fixtures/web.json` is a vault the web side made; this opens it.
//! `fixtures/rust.json` is one this side made, which the web's tests open
//! (packages/vault-core/test/rust.test.ts). Make them anew with
//!   VAULT_FIXTURE=write pnpm --filter @even/vault-core test
//!   cargo test -p even-vault-core --test web -- --ignored

use std::path::PathBuf;

use even_vault_core::bytes::{key_from_base64, to_base64};
use even_vault_core::items::{open_item, seal_item, Card, Field, Login, Note, PastPassword, VaultItem};
use even_vault_core::keys::{
    change_password, create_account, create_vault_key, derive_from_password, derive_from_recovery, open_account_key,
    open_account_key_by_recovery, open_private_key, open_secret_key, open_vault_key, public_key_of, read_recovery_key,
};
use even_vault_core::recovery::parse_recovery_key;
use even_vault_core::secret::{format_secret_key, new_secret_key, parse_secret_key};
use even_vault_core::wire::KdfParams;
use serde_json::{json, Value};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn text<'a>(value: &'a Value, path: &[&str]) -> &'a str {
    path.iter()
        .fold(value, |at, key| &at[*key])
        .as_str()
        .expect("a string in the fixture")
}

#[test]
fn opens_a_vault_the_web_made() {
    let made: Value = serde_json::from_slice(&std::fs::read(fixture("web.json")).unwrap()).unwrap();
    let user = text(&made, &["userId"]);
    let account_key = key_from_base64(text(&made, &["accountKey"])).unwrap();

    let kdf: KdfParams = serde_json::from_value(made["passwordLock"]["kdf"].clone()).unwrap();
    assert!(!kdf.own_lock());
    let by_password = derive_from_password(text(&made, &["password"]), &kdf, None).unwrap();
    assert_eq!(
        to_base64(by_password.auth_key.as_slice()),
        text(&made, &["passwordLock", "authKey"])
    );
    assert_eq!(
        open_account_key(
            user,
            &by_password.wrap_key,
            text(&made, &["passwordLock", "wrappedAccountKey"])
        )
        .unwrap(),
        account_key
    );

    // The same vault under its own lock: the master password and the secret key together.
    let own: KdfParams = serde_json::from_value(made["ownLock"]["passwordLock"]["kdf"].clone()).unwrap();
    assert!(own.own_lock());
    let secret_key = parse_secret_key(text(&made, &["ownLock", "secretKey"])).unwrap();
    let by_both = derive_from_password(text(&made, &["password"]), &own, Some(&secret_key)).unwrap();
    assert_eq!(
        to_base64(by_both.auth_key.as_slice()),
        text(&made, &["ownLock", "passwordLock", "authKey"])
    );
    assert_eq!(
        open_account_key(
            user,
            &by_both.wrap_key,
            text(&made, &["ownLock", "passwordLock", "wrappedAccountKey"])
        )
        .unwrap(),
        account_key
    );
    assert_eq!(
        open_secret_key(
            user,
            &account_key,
            text(&made, &["ownLock", "passwordLock", "wrappedSecretKey"])
        )
        .unwrap(),
        secret_key
    );
    assert_eq!(
        format_secret_key(&secret_key).as_str(),
        text(&made, &["ownLock", "secretKey"])
    );

    let secret = parse_recovery_key(text(&made, &["recoveryKey"])).unwrap();
    let by_recovery = derive_from_recovery(&secret);
    assert_eq!(
        to_base64(by_recovery.auth_key.as_slice()),
        text(&made, &["recoveryLock", "authKey"])
    );
    assert_eq!(
        open_account_key_by_recovery(
            user,
            &by_recovery.wrap_key,
            text(&made, &["recoveryLock", "wrappedAccountKey"])
        )
        .unwrap(),
        account_key
    );
    assert_eq!(
        read_recovery_key(user, &account_key, text(&made, &["recoveryLock", "wrappedRecoveryKey"]))
            .unwrap()
            .as_str(),
        text(&made, &["recoveryKey"])
    );

    let private_key = open_private_key(user, &account_key, text(&made, &["wrappedPrivateKey"])).unwrap();
    assert_eq!(to_base64(&public_key_of(&private_key)), text(&made, &["publicKey"]));

    let vault = text(&made, &["vaultId"]);
    let vault_key = open_vault_key(user, vault, &account_key, text(&made, &["wrappedVaultKey"])).unwrap();
    assert_eq!(to_base64(vault_key.as_slice()), text(&made, &["vaultKey"]));

    let items = made["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    for entry in items {
        let revision = entry["revision"].as_u64().unwrap() as u32;
        let item = open_item(
            &vault_key,
            vault,
            text(entry, &["id"]),
            revision,
            text(entry, &["sealed"]),
        )
        .unwrap();
        // Everything the web wrote is read, and written again the same.
        assert_eq!(serde_json::to_value(&item).unwrap(), entry["item"]);
    }
}

fn items() -> Vec<VaultItem> {
    let mut login = Login::default();
    login.title = "GitHub 👍".into();
    login.username = "sam@example.nl".into();
    login.password = "s3cret-påsswörd \"quoted\" \\ end".into();
    login.urls = vec!["https://github.com/login".into(), "github.com".into()];
    login.totp = "otpauth://totp/GitHub:sam?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=GitHub".into();
    login.notes = "Line one\nLine two".into();
    login.fields = vec![Field {
        label: "Herstelcode".into(),
        value: "1234-5678".into(),
        hidden: true,
    }];
    login.favorite = true;
    login.history = vec![PastPassword {
        password: "the one before".into(),
        until: "2026-12-01T10:00:00.000Z".into(),
    }];
    let mut note = Note::default();
    note.title = "Wifi thuis".into();
    note.notes = "x".repeat(700);
    let mut card = Card::default();
    card.title = "Bankpas".into();
    card.holder = "S. de Vries".into();
    card.number = "4111 1111 1111 1111".into();
    card.expiry = "12/29".into();
    card.code = "123".into();
    card.pin = "0000".into();
    vec![VaultItem::Login(login), VaultItem::Note(note), VaultItem::Card(card)]
}

#[test]
#[ignore = "writes fixtures/rust.json for the web's tests"]
fn writes_a_vault_for_the_web_tests_to_open() {
    let user = "wXb3kQ9mZr2LpT7vN5cY8dJf";
    // "é" and a ligature: the master password is normalised (NFKC) before the derivation.
    let password = "correct horse café ﬁn 🔑";
    let account = create_account(user, password, None).unwrap();
    let secret_key = new_secret_key();
    let own_lock = change_password(user, password, &account.account_key, Some(&secret_key)).unwrap();
    let vault = "7f0f6c1e-2f0b-4c56-9d0a-3f0e5b7a9c11";
    let made = create_vault_key(user, vault, &account.account_key);
    let ids = [
        "0b0a5d2e-6c57-4a41-8f3b-0c4d5e6f7a81",
        "1c1b6e3f-7d68-4b52-9a4c-1d5e6f7a8b92",
        "2d2c7f40-8e79-4c63-ab5d-2e6f7a8b9ca3",
    ];
    let items: Vec<Value> = items()
        .iter()
        .zip(ids)
        .enumerate()
        .map(|(index, (item, id))| {
            let revision = index as u32 + 1;
            json!({
                "id": id,
                "revision": revision,
                "sealed": seal_item(&made.vault_key, vault, id, revision, item).unwrap(),
                "item": item,
            })
        })
        .collect();
    let fixture_json = json!({
        "userId": user,
        "password": password,
        "passwordLock": account.password,
        "ownLock": { "secretKey": format_secret_key(&secret_key).as_str(), "passwordLock": own_lock },
        "recoveryLock": account.recovery,
        "publicKey": account.public_key,
        "wrappedPrivateKey": account.wrapped_private_key,
        "recoveryKey": account.recovery_key.as_str(),
        "accountKey": to_base64(account.account_key.as_slice()),
        "vaultId": vault,
        "wrappedVaultKey": made.wrapped_key,
        "vaultKey": to_base64(made.vault_key.as_slice()),
        "items": items,
    });
    let mut text = serde_json::to_string_pretty(&fixture_json).unwrap();
    text.push('\n');
    std::fs::write(fixture("rust.json"), text).unwrap();
}
