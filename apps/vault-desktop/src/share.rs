//! Sharing a login by a link (core/src/share.rs). The copy is sealed here,
//! and the link is put together here: the API gets neither what is in the
//! copy nor the part of the link that opens it. The link is shown once and
//! kept nowhere, also not in the vault.
//!
//! The calls block, as in src/vault.rs.

use chrono::{DateTime, Local, Utc};
use even_vault_core::bytes::to_base64;
use even_vault_core::items::{Login, VaultItem};
use even_vault_core::share::{
    derive_from_share, new_share_secret, open_about, seal_about, seal_share, share_link, shared_copy, Along,
};
use even_vault_core::wire::{CreateShare, SharedLink, MAX_ITEM_LENGTH};
use zeroize::Zeroizing;

use crate::api::{self, Method};
use crate::i18n::{long_date, t};
use crate::vault::{value, Entry, Error, Remote, Vault};

/// How long a link works, in hours: what the API takes.
pub const HOURS: [u32; 3] = [1, 24, 168];

pub struct Choices {
    pub hours: u32,
    /// Stops working once it was opened.
    pub once: bool,
    pub along: Along,
}

/// A copy on its way to the API, sealed already.
pub struct Pending {
    body: CreateShare,
}

/// A link of one of the items, as the API keeps it.
#[derive(Clone, Debug)]
pub struct Share {
    pub id: String,
    /// The item it is a copy of.
    item: String,
    once: bool,
    opened_at: Option<DateTime<Utc>>,
    expires_at: DateTime<Utc>,
}

impl Share {
    /// When it was opened and until when it works, in a line.
    pub fn about(&self) -> String {
        let day = |moment: DateTime<Utc>| {
            use chrono::{Datelike as _, Timelike as _};
            let moment = moment.with_timezone(&Local);
            let date = long_date(moment.day(), moment.month(), moment.year());
            format!("{date}, {:02}:{:02}", moment.hour(), moment.minute())
        };
        match (self.opened_at, self.once) {
            (Some(opened), true) => t(
                format!("Opened {}. No longer works.", day(opened)),
                format!("Geopend op {}. Werkt niet meer.", day(opened)),
            ),
            (Some(opened), false) => t(
                format!("Last opened {}. {}", day(opened), self.left()),
                format!("Laatst geopend op {}. {}", day(opened), self.left()),
            ),
            (None, _) => t(
                format!("Not opened yet. {}", self.left()),
                format!("Nog niet geopend. {}", self.left()),
            ),
        }
    }

    fn left(&self) -> String {
        let hours = (self.expires_at - Utc::now()).num_minutes().max(0).div_euclid(60);
        match hours {
            0 => t("Stops within the hour.", "Stopt binnen een uur.").to_string(),
            1..=47 => t(
                format!("Works for {} more hours.", hours + 1),
                format!("Werkt nog {} uur.", hours + 1),
            ),
            _ => t(
                format!("Works for {} more days.", hours / 24),
                format!("Werkt nog {} dagen.", hours / 24),
            ),
        }
    }

    #[cfg(debug_assertions)]
    pub fn demo(item: &str, once: bool, opened: bool) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            item: item.to_string(),
            once,
            opened_at: opened.then(Utc::now),
            expires_at: Utc::now() + chrono::Duration::hours(100),
        }
    }
}

/// An API from before share links doesn't know the address.
fn from_api(error: api::Error) -> Error {
    match error.status() {
        Some(404) => Error::NotReady,
        _ => error.into(),
    }
}

impl Vault {
    /// Seals a copy of a login, and answers it with the link to give away.
    pub fn prepare_share(
        &self,
        entry: &Entry,
        login: &Login,
        choices: &Choices,
        site: &str,
    ) -> Result<(Pending, Zeroizing<String>), Error> {
        let vault_key = self.key(&entry.vault_id).ok_or(Error::Locked)?;
        let id = uuid::Uuid::new_v4().to_string();
        let secret = new_share_secret();
        let keys = derive_from_share(&secret);
        let copy: VaultItem = shared_copy(login, choices.along);
        let data = seal_share(&keys.key, &id, &copy).map_err(|_| Error::TooLong)?;
        if data.len() > MAX_ITEM_LENGTH {
            return Err(Error::TooLong);
        }
        let about = seal_about(vault_key, &entry.vault_id, &id, &entry.id).map_err(|_| Error::Damaged)?;
        let link = share_link(site, &id, &secret);
        let body = CreateShare {
            id,
            vault_id: entry.vault_id.clone(),
            auth_key: to_base64(keys.auth_key.as_slice()),
            data,
            about,
            hours: choices.hours,
            once: choices.once,
        };
        Ok((Pending { body }, link))
    }

    fn read_share(&self, link: SharedLink) -> Option<Share> {
        let key = self.key(&link.vault_id)?;
        let moment = |text: &str| {
            DateTime::parse_from_rfc3339(text)
                .ok()
                .map(|moment| moment.with_timezone(&Utc))
        };
        Some(Share {
            item: open_about(key, &link.vault_id, &link.id, &link.about).ok()?,
            once: link.once,
            opened_at: link.opened_at.as_deref().and_then(moment),
            expires_at: moment(&link.expires_at)?,
            id: link.id,
        })
    }

    /// The links of one item, out of everything [`list`] answered.
    pub fn shares_of(&self, item: &str, links: Vec<SharedLink>) -> Vec<Share> {
        links
            .into_iter()
            .filter_map(|link| self.read_share(link))
            .filter(|share| share.item == item)
            .collect()
    }
}

/// From here on the link works.
pub fn send(remote: &Remote, pending: &Pending) -> Result<SharedLink, Error> {
    #[derive(serde::Deserialize)]
    struct Made {
        share: SharedLink,
    }
    let answer = remote
        .ask(Method::Post, "/shares", value(&pending.body)?)
        .map_err(from_api)?;
    Ok(api::parse::<Made>(answer)?.share)
}

/// Every link this person made that the API still keeps.
pub fn list(remote: &Remote) -> Result<Vec<SharedLink>, Error> {
    #[derive(serde::Deserialize)]
    struct Links {
        shares: Vec<SharedLink>,
    }
    let answer = remote.ask(Method::Get, "/shares", None).map_err(from_api)?;
    Ok(api::parse::<Links>(answer)?.shares)
}

/// Stops a link: the copy is deleted.
pub fn stop(remote: &Remote, id: &str) -> Result<(), Error> {
    match remote.ask(Method::Delete, &format!("/shares/{id}"), None) {
        // Ran out meanwhile, or stopped on another device: gone is gone.
        Err(error) if error.status() == Some(404) => Ok(()),
        answer => answer.map(|_| ()).map_err(Error::from),
    }
}
