//! The web (packages/vault-core, TypeScript) and this crate must keep one
//! format, byte for byte: a vault made by one opens in the other.
//!
//! `fixtures/web.json` is a vault the web side made; this opens it.
//! `fixtures/rust.json` is one this side made, which the web's tests open
//! (packages/vault-core/test/rust.test.ts). Make them anew with
//!   VAULT_FIXTURE=write pnpm --filter @even/vault-core test
//!   cargo test -p even-vault-core --test web -- --ignored
//!
//! `fixtures/browser-web.json` and `fixtures/browser-rust.json` are the same for
//! what the app and the browser extension say to each other (src/browser.rs).

use std::path::PathBuf;

use even_vault_core::browser::{self, asker, Ask};
use even_vault_core::bytes::{from_base64, key_from_base64, to_base64, to_base64url};
use even_vault_core::items::{
    open_item, seal_item, Api, Card, Database, Field, Login, Note, Passkey, Password, PastPassword, SignIn, VaultItem,
};
use even_vault_core::keys::{
    change_password, create_account, create_vault_key, derive_from_password, derive_from_recovery, open_account_key,
    open_account_key_by_recovery, open_private_key, open_secret_key, open_vault_key, public_key_of, read_recovery_key,
};
use even_vault_core::recovery::parse_recovery_key;
use even_vault_core::secret::{format_secret_key, new_secret_key, parse_secret_key};
use even_vault_core::share::{
    derive_from_share, new_share_secret, open_share, read_share_link, seal_share, share_link,
};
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
    assert_eq!(items.len(), 6);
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

    // A login shared by a link.
    let (id, secret) = read_share_link(text(&made, &["share", "link"])).unwrap();
    let keys = derive_from_share(&secret);
    assert_eq!(to_base64(keys.auth_key.as_slice()), text(&made, &["share", "authKey"]));
    let item = open_share(&keys.key, &id, text(&made, &["share", "sealed"])).unwrap();
    assert_eq!(serde_json::to_value(&item).unwrap(), items[0]["item"]);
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
        kind: String::new(),
    }];
    let mut passkey = Passkey::default();
    passkey.credential_id = "AAECAwQFBgcICQoLDA0ODw".into();
    passkey.rp_id = "github.com".into();
    passkey.user_handle = "dXNlci0x".into();
    passkey.user_name = "sam@example.nl".into();
    passkey.user_display_name = "Sam".into();
    passkey.private_key = to_base64url(&[7; 32]);
    passkey.created_at = "2026-12-19T10:00:00.000Z".into();
    login.passkeys = vec![passkey];
    login.sign_ins = vec![SignIn {
        provider: "google".into(),
        account: "sam@example.nl".into(),
    }];
    login.favorite = true;
    login.group = "3e3d8051-9f8a-4d74-bc6e-3f7a8b9cadb4".into();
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
    let mut password = Password::default();
    password.title = "Router".into();
    password.password = "not a real one".into();
    password.url = "http://192.168.1.1".into();
    password.history = vec![PastPassword {
        password: "the one before".into(),
        until: "2026-12-01T10:00:00.000Z".into(),
    }];
    let mut api = Api::default();
    api.title = "Example API".into();
    api.username = "client-1".into();
    api.key = "not-a-real-key".into();
    api.url = "https://api.example.nl".into();
    api.expires = "2027-06-30".into();
    let mut database = Database::default();
    database.title = "Webshop".into();
    database.engine = "PostgreSQL".into();
    database.server = "db.example.nl".into();
    database.port = "5432".into();
    database.database = "shop".into();
    database.username = "sam".into();
    database.password = "not a real one".into();
    database.options = "sslmode=require".into();
    vec![
        VaultItem::Login(login),
        VaultItem::Note(note),
        VaultItem::Card(card),
        VaultItem::Password(password),
        VaultItem::Api(api),
        VaultItem::Database(database),
    ]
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
        "3e3d8f51-9f8a-4d74-bc6e-3f7a8b9cadb4",
        "4f4e9062-a09b-4e85-8d7f-4a8b9cadbec5",
        "5a5fa173-b1ac-4f96-9e80-5b9cadbecfd6",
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
    let share_id = "3d3d8051-9f8a-4d74-bc6e-3f7a8b9cadb4";
    let secret = new_share_secret();
    let keys = derive_from_share(&secret);
    let share = json!({
        "link": share_link("https://example.nl", share_id, &secret).as_str(),
        "authKey": to_base64(keys.auth_key.as_slice()),
        "sealed": seal_share(&keys.key, share_id, &self::items()[0]).unwrap(),
    });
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
        "share": share,
    });
    let mut text = serde_json::to_string_pretty(&fixture_json).unwrap();
    text.push('\n');
    std::fs::write(fixture("rust.json"), text).unwrap();
}

fn secret_of(value: &Value) -> [u8; 32] {
    from_base64(text(value, &["askerSecret"]))
        .unwrap()
        .as_slice()
        .try_into()
        .unwrap()
}

#[test]
fn opens_what_the_extension_and_the_web_sealed() {
    let made: Value = serde_json::from_slice(&std::fs::read(fixture("browser-web.json")).unwrap()).unwrap();
    let key = asker::key_of(&secret_of(&made), text(&made, &["appPublicKey"])).unwrap();
    assert_eq!(to_base64(key.as_slice()), text(&made, &["key"]));
    let ask = browser::open_ask(&key, text(&made, &["ask", "box"])).unwrap();
    assert_eq!(ask.as_slice(), text(&made, &["ask", "text"]).as_bytes());
    // The question as the app reads it: an item to save, whole.
    let Ask::Save { id, item } = serde_json::from_slice(&ask).unwrap() else {
        panic!("a save was asked");
    };
    assert_eq!(id.as_deref(), Some("0b0a5d2e-6c57-4a41-8f3b-0c4d5e6f7a81"));
    assert_eq!(serde_json::to_value(&item).unwrap(), made["ask"]["item"]);
    let Ask::Items { after, fresh } = serde_json::from_str(r#"{"type":"items","after":3,"fresh":true}"#).unwrap()
    else {
        panic!("items were asked");
    };
    assert_eq!((after, fresh), (3, true));
    let answer = asker::open_answer(&key, text(&made, &["answer", "box"])).unwrap();
    assert_eq!(answer.as_slice(), text(&made, &["answer", "text"]).as_bytes());
}

#[test]
#[ignore = "writes fixtures/browser-rust.json for the web's tests"]
fn writes_a_conversation_for_the_web_tests_to_open() {
    let (secret, public) = asker::new_exchange();
    let app = browser::answer_exchange(&public).unwrap();
    let key = asker::key_of(&secret, &app.public_key).unwrap();
    let items = items();
    let ids = [
        "0b0a5d2e-6c57-4a41-8f3b-0c4d5e6f7a81",
        "1c1b6e3f-7d68-4b52-9a4c-1d5e6f7a8b92",
        "2d2c7f40-8e79-4c63-ab5d-2e6f7a8b9ca3",
        "3e3d8f51-9f8a-4d74-bc6e-3f7a8b9cadb4",
        "4f4e9062-a09b-4e85-8d7f-4a8b9cadbec5",
        "5a5fa173-b1ac-4f96-9e80-5b9cadbecfd6",
    ];
    let mut entries: Vec<browser::Entry> = items
        .iter()
        .zip(ids)
        .enumerate()
        .map(|(index, (item, id))| {
            browser::Entry::new(
                id,
                "7f0f6c1e-2f0b-4c56-9d0a-3f0e5b7a9c11",
                index as u32 + 1,
                "2026-12-19T10:00:00.000Z",
                Some(item),
            )
        })
        .collect();
    // One the app could not open.
    entries.push(browser::Entry::new(
        "3e3d8051-9f8a-4d74-bc6e-3f7a8b9cadb4",
        "7f0f6c1e-2f0b-4c56-9d0a-3f0e5b7a9c11",
        1,
        "2026-12-19T10:00:00.000Z",
        None,
    ));
    let page = serde_json::to_string(&browser::Page { entries, next: Some(4) }).unwrap();
    let ask = r#"{"type":"items","after":0,"fresh":true}"#;
    let fixture_json = json!({
        "askerSecret": to_base64(secret.as_slice()),
        "askerPublicKey": public,
        "appPublicKey": app.public_key,
        "key": to_base64(app.key.as_slice()),
        "ask": { "text": ask, "box": asker::seal_ask(&key, ask.as_bytes()) },
        "answer": { "text": page, "box": browser::seal_answer(&app.key, page.as_bytes()), "items": items.iter().map(VaultItem::without_private_keys).collect::<Vec<_>>() },
    });
    std::fs::write(
        fixture("browser-rust.json"),
        format!("{}\n", serde_json::to_string_pretty(&fixture_json).unwrap()),
    )
    .unwrap();
}
