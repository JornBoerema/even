//! What a vault holds. An item is sealed whole: its title and web addresses
//! too, so the API can't tell which sites someone has accounts on. The API
//! sees an id, a revision, times, and a length rounded up to a block.
//!
//! The shape and its limits are those of packages/vault-core/src/items.ts: an
//! item saved here must open on the web, and the web refuses what is over a limit.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::bytes::js_length;
use crate::seal::{open, seal, SealError, KEY_LENGTH};

/// How many passkeys one login holds.
pub const MAX_PASSKEYS: usize = 20;
/// How many fields of the person's own making one item holds.
pub const MAX_FIELDS: usize = 100;
/// How many services one login signs in with.
pub const MAX_SIGN_INS: usize = 20;

/// The services a site lets a person sign in with, in the order they are offered:
/// what [`SignIn::provider`] says, and the name. The same list as
/// packages/vault-core/src/providers.ts.
pub const PROVIDERS: [(&str, &str); 12] = [
    ("google", "Google"),
    ("apple", "Apple"),
    ("microsoft", "Microsoft"),
    ("github", "GitHub"),
    ("facebook", "Facebook"),
    ("linkedin", "LinkedIn"),
    ("x", "X"),
    ("gitlab", "GitLab"),
    ("discord", "Discord"),
    ("slack", "Slack"),
    ("amazon", "Amazon"),
    ("paypal", "PayPal"),
];

/// The kinds of database to choose from. The item keeps the name itself, so one
/// that isn't here stays what it was.
pub const ENGINES: [&str; 9] = [
    "PostgreSQL",
    "MySQL",
    "MariaDB",
    "Microsoft SQL Server",
    "SQLite",
    "MongoDB",
    "Redis",
    "Oracle",
    "Other",
];

/// A field of the person's own making.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Field {
    pub label: String,
    pub value: String,
    /// Shown as dots until asked for.
    pub hidden: bool,
    /// What it holds: "password", "url", "email", "phone" or "date" (YYYY-MM-DD); empty for text.
    /// Kept as it was read, so a kind only a newer version knows survives a change made here.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub kind: String,
}

/// The kinds of field a person can add, in the order they are offered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FieldKind {
    Text,
    Password,
    Url,
    Email,
    Phone,
    Date,
}

impl FieldKind {
    pub const ALL: [FieldKind; 6] = [
        FieldKind::Text,
        FieldKind::Password,
        FieldKind::Url,
        FieldKind::Email,
        FieldKind::Phone,
        FieldKind::Date,
    ];

    /// What [`Field::kind`] says for it.
    pub fn key(self) -> &'static str {
        match self {
            FieldKind::Text => "",
            FieldKind::Password => "password",
            FieldKind::Url => "url",
            FieldKind::Email => "email",
            FieldKind::Phone => "phone",
            FieldKind::Date => "date",
        }
    }
}

impl Field {
    /// How to show it: what is hidden is always a password, and an unknown kind is text.
    pub fn shown_as(&self) -> FieldKind {
        if self.hidden {
            return FieldKind::Password;
        }
        FieldKind::ALL
            .into_iter()
            .find(|kind| kind.key() == self.kind)
            .unwrap_or(FieldKind::Text)
    }
}

/// An earlier password of a login, and until when it was the password.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct PastPassword {
    pub password: String,
    pub until: String,
}

/// A passkey of a login (src/passkey.rs makes and uses them). Bytes are base64url, as the web has them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
pub struct Passkey {
    pub credential_id: String,
    /// The site it is for: a host, without the scheme.
    pub rp_id: String,
    /// The site's own name for the account, handed back when signing in.
    pub user_handle: String,
    #[serde(default)]
    pub user_name: String,
    #[serde(default)]
    pub user_display_name: String,
    /// The P-256 private key. Empty in what the browser extension gets: the app signs.
    #[serde(default)]
    pub private_key: String,
    pub created_at: String,
}

/// A service a login signs in with, instead of or beside a password: "Sign in
/// with Google". No key or token, only which one it is.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct SignIn {
    /// A key of [`PROVIDERS`]. Kept as it was read, so one only a newer version knows survives.
    pub provider: String,
    /// Which account there, if the person said so.
    #[serde(default)]
    pub account: String,
}

impl SignIn {
    /// What the service is called; one this version doesn't know is called what it was saved as.
    pub fn name(&self) -> &str {
        PROVIDERS
            .iter()
            .find(|(key, _)| *key == self.provider)
            .map_or(&self.provider, |(_, name)| name)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Login {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default)]
    pub favorite: bool,
    /// The id of the group it is in ([`Group`]); empty, or one that is gone: in none.
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub urls: Vec<String>,
    /// An otpauth:// address or a bare base32 secret.
    #[serde(default)]
    pub totp: String,
    #[serde(default)]
    pub passkeys: Vec<Passkey>,
    #[serde(default, rename = "signIns")]
    pub sign_ins: Vec<SignIn>,
    /// Earlier passwords, newest first, so a mistaken change can be undone.
    #[serde(default)]
    pub history: Vec<PastPassword>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Note {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default)]
    pub favorite: bool,
    /// The id of the group it is in ([`Group`]); empty, or one that is gone: in none.
    #[serde(default)]
    pub group: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Card {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default)]
    pub favorite: bool,
    /// The id of the group it is in ([`Group`]); empty, or one that is gone: in none.
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub holder: String,
    #[serde(default)]
    pub number: String,
    #[serde(default)]
    pub expiry: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub pin: String,
}

/// A password by itself: of a device, a file, a door.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Password {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default)]
    pub favorite: bool,
    /// The id of the group it is in ([`Group`]); empty, or one that is gone: in none.
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub url: String,
    /// Earlier passwords, newest first, so a mistaken change can be undone.
    #[serde(default)]
    pub history: Vec<PastPassword>,
}

/// What a program signs in with at an API.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Api {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default)]
    pub favorite: bool,
    /// The id of the group it is in ([`Group`]); empty, or one that is gone: in none.
    #[serde(default)]
    pub group: String,
    /// A user name, or the id that goes with the key.
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub url: String,
    /// YYYY-MM-DD, as a date of the person's own making is.
    #[serde(default)]
    pub expires: String,
}

/// How to get into a database.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Database {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default)]
    pub favorite: bool,
    /// The id of the group it is in ([`Group`]); empty, or one that is gone: in none.
    #[serde(default)]
    pub group: String,
    /// What kind it is, in the person's own words: PostgreSQL, MySQL.
    #[serde(default)]
    pub engine: String,
    #[serde(default)]
    pub server: String,
    #[serde(default)]
    pub port: String,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    /// Anything else a connection needs: "sslmode=require".
    #[serde(default)]
    pub options: String,
}

/// A group of items: what the app shows as a vault in its sidebar. Sealed and kept
/// as an item of its own, so the API can't tell it from one; the items name the
/// group's id. It has no key of its own: everything opens with the one lock.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Group {
    pub title: String,
}

/// What a sealed value holds, once opened.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Content {
    Item(Box<VaultItem>),
    Group(Group),
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum TaggedGroup {
    Vault(Group),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    Login,
    Note,
    Card,
    Password,
    Api,
    Database,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum VaultItem {
    Login(Login),
    Note(Note),
    Card(Card),
    Password(Password),
    Api(Api),
    Database(Database),
}

impl VaultItem {
    /// An empty item of a kind, to fill in.
    pub fn blank(kind: Kind) -> Self {
        match kind {
            Kind::Login => VaultItem::Login(Login::default()),
            Kind::Note => VaultItem::Note(Note::default()),
            Kind::Card => VaultItem::Card(Card::default()),
            Kind::Password => VaultItem::Password(Password::default()),
            Kind::Api => VaultItem::Api(Api::default()),
            Kind::Database => VaultItem::Database(Database::default()),
        }
    }

    pub fn kind(&self) -> Kind {
        match self {
            VaultItem::Login(_) => Kind::Login,
            VaultItem::Note(_) => Kind::Note,
            VaultItem::Card(_) => Kind::Card,
            VaultItem::Password(_) => Kind::Password,
            VaultItem::Api(_) => Kind::Api,
            VaultItem::Database(_) => Kind::Database,
        }
    }

    pub fn title(&self) -> &str {
        match self {
            VaultItem::Login(item) => &item.title,
            VaultItem::Note(item) => &item.title,
            VaultItem::Card(item) => &item.title,
            VaultItem::Password(item) => &item.title,
            VaultItem::Api(item) => &item.title,
            VaultItem::Database(item) => &item.title,
        }
    }

    pub fn notes(&self) -> &str {
        match self {
            VaultItem::Login(item) => &item.notes,
            VaultItem::Note(item) => &item.notes,
            VaultItem::Card(item) => &item.notes,
            VaultItem::Password(item) => &item.notes,
            VaultItem::Api(item) => &item.notes,
            VaultItem::Database(item) => &item.notes,
        }
    }

    pub fn fields(&self) -> &[Field] {
        match self {
            VaultItem::Login(item) => &item.fields,
            VaultItem::Note(item) => &item.fields,
            VaultItem::Card(item) => &item.fields,
            VaultItem::Password(item) => &item.fields,
            VaultItem::Api(item) => &item.fields,
            VaultItem::Database(item) => &item.fields,
        }
    }

    pub fn set_fields(&mut self, fields: Vec<Field>) {
        match self {
            VaultItem::Login(item) => item.fields = fields,
            VaultItem::Note(item) => item.fields = fields,
            VaultItem::Card(item) => item.fields = fields,
            VaultItem::Password(item) => item.fields = fields,
            VaultItem::Api(item) => item.fields = fields,
            VaultItem::Database(item) => item.fields = fields,
        }
    }

    pub fn favorite(&self) -> bool {
        match self {
            VaultItem::Login(item) => item.favorite,
            VaultItem::Note(item) => item.favorite,
            VaultItem::Card(item) => item.favorite,
            VaultItem::Password(item) => item.favorite,
            VaultItem::Api(item) => item.favorite,
            VaultItem::Database(item) => item.favorite,
        }
    }

    pub fn set_favorite(&mut self, favorite: bool) {
        match self {
            VaultItem::Login(item) => item.favorite = favorite,
            VaultItem::Note(item) => item.favorite = favorite,
            VaultItem::Card(item) => item.favorite = favorite,
            VaultItem::Password(item) => item.favorite = favorite,
            VaultItem::Api(item) => item.favorite = favorite,
            VaultItem::Database(item) => item.favorite = favorite,
        }
    }

    pub fn group(&self) -> &str {
        match self {
            VaultItem::Login(item) => &item.group,
            VaultItem::Note(item) => &item.group,
            VaultItem::Card(item) => &item.group,
            VaultItem::Password(item) => &item.group,
            VaultItem::Api(item) => &item.group,
            VaultItem::Database(item) => &item.group,
        }
    }

    pub fn set_group(&mut self, group: &str) {
        match self {
            VaultItem::Login(item) => item.group = group.to_string(),
            VaultItem::Note(item) => item.group = group.to_string(),
            VaultItem::Card(item) => item.group = group.to_string(),
            VaultItem::Password(item) => item.group = group.to_string(),
            VaultItem::Api(item) => item.group = group.to_string(),
            VaultItem::Database(item) => item.group = group.to_string(),
        }
    }

    /// The item without its passkeys' private keys: what may leave the app.
    pub fn without_private_keys(&self) -> Cow<'_, VaultItem> {
        match self {
            VaultItem::Login(login) if !login.passkeys.is_empty() => {
                let mut login = login.clone();
                for passkey in &mut login.passkeys {
                    passkey.private_key.zeroize();
                }
                Cow::Owned(VaultItem::Login(login))
            }
            _ => Cow::Borrowed(self),
        }
    }

    /// Whether the item keeps to the limits the web and the API hold it to.
    pub fn within_limits(&self) -> bool {
        let text = |value: &str, max: usize| js_length(value) <= max;
        let base = text(self.title(), 500)
            && text(self.notes(), 100_000)
            && text(self.group(), 100)
            && self.fields().len() <= MAX_FIELDS
            && self
                .fields()
                .iter()
                .all(|field| text(&field.label, 200) && text(&field.value, 10_000) && text(&field.kind, 20));
        base && match self {
            VaultItem::Login(item) => {
                text(&item.username, 1000)
                    && text(&item.password, 10_000)
                    && item.urls.len() <= 50
                    && item.urls.iter().all(|url| text(url, 2000))
                    && text(&item.totp, 2000)
                    && item.passkeys.len() <= MAX_PASSKEYS
                    && item.passkeys.iter().all(|passkey| {
                        text(&passkey.credential_id, 1400)
                            && text(&passkey.rp_id, 253)
                            && text(&passkey.user_handle, 100)
                            && text(&passkey.user_name, 500)
                            && text(&passkey.user_display_name, 500)
                            && text(&passkey.private_key, 100)
                    })
                    && item.sign_ins.len() <= MAX_SIGN_INS
                    && item
                        .sign_ins
                        .iter()
                        .all(|sign_in| text(&sign_in.provider, 100) && text(&sign_in.account, 1000))
                    && item.history.len() <= 20
                    && item.history.iter().all(|past| text(&past.password, 10_000))
            }
            VaultItem::Note(_) => true,
            VaultItem::Card(item) => {
                text(&item.holder, 500)
                    && text(&item.number, 100)
                    && text(&item.expiry, 20)
                    && text(&item.code, 20)
                    && text(&item.pin, 20)
            }
            VaultItem::Password(item) => {
                text(&item.password, 10_000)
                    && text(&item.url, 2000)
                    && item.history.len() <= 20
                    && item.history.iter().all(|past| text(&past.password, 10_000))
            }
            VaultItem::Api(item) => {
                text(&item.username, 1000)
                    && text(&item.key, 10_000)
                    && text(&item.url, 2000)
                    && text(&item.expires, 20)
            }
            VaultItem::Database(item) => {
                text(&item.engine, 200)
                    && text(&item.server, 2000)
                    && text(&item.port, 20)
                    && text(&item.database, 1000)
                    && text(&item.username, 1000)
                    && text(&item.password, 10_000)
                    && text(&item.options, 10_000)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ItemError {
    /// The wrong key, the wrong place, or the value was changed.
    Seal,
    /// Opened, but not an item this app knows: made by a newer version, or over a limit.
    Shape,
}

impl From<SealError> for ItemError {
    fn from(_: SealError) -> Self {
        ItemError::Seal
    }
}

impl std::fmt::Display for ItemError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            ItemError::Seal => "Could not open sealed value",
            ItemError::Shape => "Not an item this app can read",
        })
    }
}

impl std::error::Error for ItemError {}

const BLOCK: usize = 256;

/// The revision is part of the seal: an older copy of an item can't pass for a newer one.
fn context(vault_id: &str, item_id: &str, revision: u32) -> String {
    format!("item/{vault_id}/{item_id}/{revision}")
}

pub fn seal_item(
    vault_key: &[u8; KEY_LENGTH],
    vault_id: &str,
    item_id: &str,
    revision: u32,
    item: &VaultItem,
) -> Result<String, ItemError> {
    if !item.within_limits() {
        return Err(ItemError::Shape);
    }
    seal_json(vault_key, &context(vault_id, item_id, revision), item)
}

pub fn seal_group(
    vault_key: &[u8; KEY_LENGTH],
    vault_id: &str,
    item_id: &str,
    revision: u32,
    group: &Group,
) -> Result<String, ItemError> {
    if js_length(&group.title) > 500 {
        return Err(ItemError::Shape);
    }
    let group = TaggedGroup::Vault(group.clone());
    seal_json(vault_key, &context(vault_id, item_id, revision), &group)
}

pub(crate) fn seal_json(
    vault_key: &[u8; KEY_LENGTH],
    context: &str,
    value: &impl Serialize,
) -> Result<String, ItemError> {
    let mut padded = Zeroizing::new(serde_json::to_vec(value).map_err(|_| ItemError::Shape)?);
    // Trailing spaces up to the next block: hides the exact length, and JSON ignores them.
    let length = (padded.len() + 1).div_ceil(BLOCK) * BLOCK;
    padded.resize(length, 0x20);
    Ok(seal(vault_key, &padded, context))
}

/// What [`seal_json`] sealed, read again.
pub(crate) fn open_json<T: serde::de::DeserializeOwned>(
    key: &[u8; KEY_LENGTH],
    context: &str,
    sealed: &str,
) -> Result<T, ItemError> {
    let json = open(key, sealed, context)?;
    serde_json::from_slice(&json).map_err(|_| ItemError::Shape)
}

pub fn open_item(
    vault_key: &[u8; KEY_LENGTH],
    vault_id: &str,
    item_id: &str,
    revision: u32,
    sealed: &str,
) -> Result<VaultItem, ItemError> {
    match open_content(vault_key, vault_id, item_id, revision, sealed)? {
        Content::Item(item) => Ok(*item),
        Content::Group(_) => Err(ItemError::Shape),
    }
}

/// Opens an item, or a group of them.
pub fn open_content(
    vault_key: &[u8; KEY_LENGTH],
    vault_id: &str,
    item_id: &str,
    revision: u32,
    sealed: &str,
) -> Result<Content, ItemError> {
    let json = open(vault_key, sealed, &context(vault_id, item_id, revision))?;
    if let Ok(TaggedGroup::Vault(group)) = serde_json::from_slice(&json) {
        return Ok(Content::Group(group));
    }
    let item: VaultItem = serde_json::from_slice(&json).map_err(|_| ItemError::Shape)?;
    if item.within_limits() {
        Ok(Content::Item(Box::new(item)))
    } else {
        Err(ItemError::Shape)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bytes::from_base64;

    fn login() -> VaultItem {
        // Filled in after making it: a type that wipes itself can't be built from parts of another.
        let mut login = Login::default();
        login.title = "GitHub".into();
        login.username = "sam".into();
        login.password = "s3cret-påsswörd".into();
        login.urls = vec!["https://github.com".into()];
        VaultItem::Login(login)
    }

    #[test]
    fn opens_an_item_only_where_and_as_it_was_sealed() {
        let sealed = seal_item(&[3; 32], "vault-1", "item-1", 1, &login()).unwrap();
        assert_eq!(open_item(&[3; 32], "vault-1", "item-1", 1, &sealed).unwrap(), login());
        assert_eq!(
            open_item(&[3; 32], "vault-1", "item-2", 1, &sealed),
            Err(ItemError::Seal)
        );
        assert_eq!(
            open_item(&[3; 32], "vault-2", "item-1", 1, &sealed),
            Err(ItemError::Seal)
        );
        // An old revision handed back as the newest.
        assert_eq!(
            open_item(&[3; 32], "vault-1", "item-1", 2, &sealed),
            Err(ItemError::Seal)
        );
    }

    #[test]
    fn hides_the_title_the_address_and_the_exact_length() {
        let short = from_base64(&seal_item(&[3; 32], "v", "i", 1, &login()).unwrap()).unwrap();
        let mut longer = login();
        if let VaultItem::Login(item) = &mut longer {
            item.password = "x".repeat(60);
        }
        let longer = from_base64(&seal_item(&[3; 32], "v", "i", 1, &longer).unwrap()).unwrap();
        assert_eq!(short.len(), longer.len());
        assert!(!short.windows(6).any(|window| window == b"github"));
    }

    #[test]
    fn writes_the_shape_the_web_reads() {
        let json: serde_json::Value = serde_json::to_value(login()).unwrap();
        assert_eq!(json["type"], "login");
        assert_eq!(json["urls"][0], "https://github.com");
        assert_eq!(json["history"], serde_json::json!([]));
        let card: serde_json::Value = serde_json::to_value(VaultItem::blank(Kind::Card)).unwrap();
        assert_eq!(card["type"], "card");
        assert!(card.get("username").is_none());
    }

    #[test]
    fn reads_an_item_with_parts_left_out_and_refuses_what_it_does_not_know() {
        let read = |json: &str| serde_json::from_str::<VaultItem>(json);
        let mut note = Note::default();
        note.title = "x".into();
        assert_eq!(read(r#"{"type":"note","title":"x"}"#).unwrap(), VaultItem::Note(note));
        assert!(read(r#"{"type":"passkey","title":"x"}"#).is_err());
        assert!(read(r#"{"type":"note"}"#).is_err());
        assert!(read(r#"{"type":"login","title":7}"#).is_err());
    }

    #[test]
    fn a_field_keeps_its_kind_and_an_older_one_reads_as_before() {
        let read = |json: &str| serde_json::from_str::<Field>(json).unwrap();
        let text = read(r#"{"label":"a","value":"b","hidden":false}"#);
        assert_eq!(text.shown_as(), FieldKind::Text);
        assert!(serde_json::to_value(&text).unwrap().get("kind").is_none());
        let hidden = read(r#"{"label":"a","value":"b","hidden":true}"#);
        assert_eq!(hidden.shown_as(), FieldKind::Password);
        let date = read(r#"{"label":"a","value":"2026-12-19","hidden":false,"kind":"date"}"#);
        assert_eq!(date.shown_as(), FieldKind::Date);
        let newer = read(r#"{"label":"a","value":"b","hidden":false,"kind":"colour"}"#);
        assert_eq!(newer.shown_as(), FieldKind::Text);
        assert_eq!(serde_json::to_value(&newer).unwrap()["kind"], "colour");
    }

    #[test]
    fn a_login_keeps_what_it_signs_in_with() {
        let read = |json: &str| serde_json::from_str::<VaultItem>(json).unwrap();
        let VaultItem::Login(login) = read(
            r#"{"type":"login","title":"a","signIns":[{"provider":"github"},{"provider":"newer","account":"sam"}]}"#,
        ) else {
            unreachable!()
        };
        assert_eq!(
            (login.sign_ins[0].name(), login.sign_ins[1].name()),
            ("GitHub", "newer")
        );
        let json = serde_json::to_value(&login).unwrap();
        assert_eq!(
            json["signIns"][1],
            serde_json::json!({ "provider": "newer", "account": "sam" })
        );
        // An item from before it.
        assert!(
            matches!(read(r#"{"type":"login","title":"a"}"#), VaultItem::Login(login) if login.sign_ins.is_empty())
        );
    }

    #[test]
    fn a_group_is_sealed_as_an_item_is_and_not_taken_for_one() {
        let group = Group { title: "Werk".into() };
        let sealed = seal_group(&[3; 32], "v", "i", 1, &group).unwrap();
        assert_eq!(open_content(&[3; 32], "v", "i", 1, &sealed), Ok(Content::Group(group)));
        assert_eq!(open_item(&[3; 32], "v", "i", 1, &sealed), Err(ItemError::Shape));
        let mut note = Note::default();
        note.title = "x".into();
        note.group = "i".into();
        let item = seal_item(&[3; 32], "v", "n", 1, &VaultItem::Note(note)).unwrap();
        // Nothing but the length shows, and that is the same.
        assert_eq!(item.len(), sealed.len());
        assert_eq!(open_item(&[3; 32], "v", "n", 1, &item).unwrap().group(), "i");
    }

    #[test]
    fn keeps_to_the_limits_of_the_web() {
        let mut item = login();
        if let VaultItem::Login(login) = &mut item {
            login.title = "x".repeat(501);
        }
        assert_eq!(seal_item(&[3; 32], "v", "i", 1, &item), Err(ItemError::Shape));
        // An emoji counts for two, as JavaScript counts it.
        let mut item = login();
        if let VaultItem::Login(login) = &mut item {
            login.title = "👍".repeat(250);
        }
        assert!(item.within_limits());
        if let VaultItem::Login(login) = &mut item {
            login.title.push('x');
        }
        assert!(!item.within_limits());
    }
}
