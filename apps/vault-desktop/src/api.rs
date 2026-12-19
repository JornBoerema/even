//! The Even API. Blocking calls: run them on the background executor, never
//! on the thread that draws.
//!
//! A client asks as one of three: nobody yet (signing in to the vault's own
//! lock), this device's vault session, or an Even session (only to set a vault
//! up or to move an older one to its own lock).
//!
//! What goes out to /api/vault is sealed already: nothing in a body here can
//! be read by the API, a proxy or a log. Nothing here may print a body either.

use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::Value;

use crate::i18n::{self, t};

/// Where a build talks to when nothing says otherwise, like the web app
/// (apps/app-web/vite.config.ts): a release build to the live API, a
/// development build to the API and the web app on this machine
/// (`pnpm dev:inloggen` starts them), so trying something out never touches a
/// real vault.
const LIVE: (&str, &str) = ("https://api.jornboerema.nl", "https://app.jornboerema.nl");
const LOCAL: (&str, &str) = ("http://localhost:4000", "http://localhost:3007");

fn home() -> (&'static str, &'static str) {
    if cfg!(debug_assertions) {
        LOCAL
    } else {
        LIVE
    }
}

/// The API, unless `EVEN_API_URL` points elsewhere.
pub fn api_url() -> String {
    std::env::var("EVEN_API_URL")
        .unwrap_or_else(|_| home().0.into())
        .trim_end_matches('/')
        .to_string()
}

/// The Even web app, which holds signing in and the account, unless `EVEN_AUTH_URL` points elsewhere.
pub fn auth_url() -> String {
    std::env::var("EVEN_AUTH_URL")
        .unwrap_or_else(|_| home().1.into())
        .trim_end_matches('/')
        .to_string()
}

/// Changes need a trusted origin (the API's guard against cross-site
/// requests). This is a desktop app like Even itself, so it says so the same way.
pub const DESKTOP_ORIGIN: &str = "tauri://localhost";

/// Which app is asking and in which version; the API answers 426 when it is too old.
pub const CLIENT: &str = concat!("inloggen/", env!("CARGO_PKG_VERSION"));

/// The most an answer may be: a full vault of sealed items stays far under it.
const MAX_ANSWER: u64 = 256 * 1024 * 1024;

/// Whose vault this is.
#[derive(Clone, Debug, Deserialize)]
pub struct User {
    pub id: String,
    pub email: String,
}

#[derive(Clone, Debug)]
pub enum Error {
    /// The API doesn't know this device (any more): it signs in again.
    SignedOut,
    /// This version of the app is too old for the API.
    UpdateRequired,
    /// The API refused: its status, its own words (in the person's language) and the rest of its answer.
    Refused { status: u16, message: String, body: Value },
    /// No answer: offline, or the API is down.
    Unreachable,
    /// An answer this app can't read.
    Unexpected,
}

impl Error {
    pub fn status(&self) -> Option<u16> {
        match self {
            Error::Refused { status, .. } => Some(*status),
            _ => None,
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Error::SignedOut => t(
                "You are signed out. Sign in again.",
                "Je bent uitgelogd. Log opnieuw in.",
            ),
            Error::UpdateRequired => t(
                "This version of Even inloggen is too old. Update to continue.",
                "Deze versie van Even inloggen is te oud. Werk de app bij om door te gaan.",
            ),
            Error::Refused { message, .. } => message,
            Error::Unreachable => t(
                "Even couldn't be reached. Check your connection and try again.",
                "Even is niet bereikbaar. Controleer je verbinding en probeer het opnieuw.",
            ),
            Error::Unexpected => t(
                "Even gave an answer this app can't read.",
                "Even gaf een antwoord dat deze app niet kan lezen.",
            ),
        })
    }
}

impl std::error::Error for Error {}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(45)))
        // A refusal carries the API's reason in its body: read here, not thrown away.
        .http_status_as_error(false)
        .user_agent(concat!("Even-inloggen/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

/// Reads an answer: its JSON when the API agreed, an [`Error`] when it didn't.
fn read(
    response: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<(ureq::http::HeaderMap, Value), Error> {
    let mut response = response.map_err(|_| Error::Unreachable)?;
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let text = response
        .body_mut()
        .with_config()
        .limit(MAX_ANSWER)
        .read_to_string()
        .map_err(|_| Error::Unexpected)?;
    let body: Value = if text.trim().is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&text).unwrap_or(Value::Null)
    };
    match status {
        200..=299 => Ok((headers, body)),
        401 => Err(Error::SignedOut),
        426 => {
            crate::updates::too_old();
            Err(Error::UpdateRequired)
        }
        _ => {
            let message = body
                .get("error")
                .or_else(|| body.get("message"))
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| t(format!("Even answered {status}."), format!("Even antwoordde {status}.")));
            Err(Error::Refused { status, message, body })
        }
    }
}

#[derive(Clone)]
pub struct Client {
    agent: ureq::Agent,
    base: String,
    token: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Put,
    Delete,
}

impl Client {
    pub fn new(token: String) -> Self {
        Self {
            agent: agent(),
            base: api_url(),
            token,
        }
    }

    /// A client that is nobody yet: for signing in to the vault's own lock.
    pub fn anonymous() -> Self {
        Self::new(String::new())
    }

    /// The same API, asked as whoever holds `token`.
    pub fn with_token(&self, token: &str) -> Self {
        Self {
            agent: self.agent.clone(),
            base: self.base.clone(),
            token: token.to_string(),
        }
    }

    /// A client for an API somewhere else: the tests' stand-in.
    #[cfg(any(test, debug_assertions))]
    pub fn at(base: &str, token: &str) -> Self {
        Self {
            agent: agent(),
            base: base.trim_end_matches('/').to_string(),
            token: token.to_string(),
        }
    }

    /// A client that reaches nothing: for a look at the screens with made-up content.
    #[cfg(debug_assertions)]
    pub fn offline() -> Self {
        Self::at("http://127.0.0.1:9", "demo")
    }

    /// Asks `path` (starting with /api/…) and answers the JSON. A change sends `body`, or `{}` without one.
    pub fn send(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, Error> {
        let url = format!("{}{path}", self.base);
        // Nobody yet sends no token at all.
        let bearer = if self.token.is_empty() {
            String::new()
        } else {
            format!("Bearer {}", self.token)
        };
        let language = i18n::lang().code();
        let response = match method {
            Method::Get | Method::Delete => {
                let request = if method == Method::Get {
                    self.agent.get(&url)
                } else {
                    self.agent.delete(&url).header("Origin", DESKTOP_ORIGIN)
                };
                let request = if bearer.is_empty() {
                    request
                } else {
                    request.header("Authorization", &bearer)
                };
                request
                    .header("Accept-Language", language)
                    .header("X-Even-Client", CLIENT)
                    .call()
            }
            Method::Post | Method::Put => {
                let request = if method == Method::Post {
                    self.agent.post(&url)
                } else {
                    self.agent.put(&url)
                };
                let request = if bearer.is_empty() {
                    request
                } else {
                    request.header("Authorization", &bearer)
                };
                request
                    .header("Accept-Language", language)
                    .header("X-Even-Client", CLIENT)
                    .header("Origin", DESKTOP_ORIGIN)
                    .send_json(body.unwrap_or_else(|| serde_json::json!({})))
            }
        };
        read(response).map(|(_, body)| body)
    }

    pub fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, Error> {
        parse(self.send(Method::Get, path, None)?)
    }

    /// Who is signed in to Even. [`Error::SignedOut`] when the session lapsed.
    pub fn session(&self) -> Result<User, Error> {
        #[derive(Deserialize)]
        struct Session {
            user: User,
        }
        let session: Option<Session> = self.get("/api/auth/get-session")?;
        session.map(|session| session.user).ok_or(Error::SignedOut)
    }

    /// Ends the Even session on the server. The app forgets its token either way.
    pub fn sign_out(&self) -> Result<(), Error> {
        self.send(Method::Post, "/api/auth/sign-out", None).map(|_| ())
    }
}

pub fn parse<T: DeserializeOwned>(body: Value) -> Result<T, Error> {
    serde_json::from_value(body).map_err(|_| Error::Unexpected)
}

/// Trades the browser's one-time code for a session of this app's own; the
/// API hands its token back in `set-auth-token`.
pub fn redeem_sign_in(code: &str, verifier: &str) -> Result<String, Error> {
    let response = agent()
        .post(format!("{}/api/auth/desktop/token", api_url()))
        .header("Origin", DESKTOP_ORIGIN)
        .header("X-Even-Client", CLIENT)
        .send_json(serde_json::json!({ "code": code, "verifier": verifier }));
    let (headers, _) = read(response)?;
    headers
        .get("set-auth-token")
        .and_then(|token| token.to_str().ok())
        .filter(|token| !token.is_empty())
        .map(str::to_string)
        .ok_or(Error::Unexpected)
}
