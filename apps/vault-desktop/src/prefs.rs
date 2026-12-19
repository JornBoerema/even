//! Small choices (the theme, the language, when to lock) in one JSON file in
//! the app's folder. Read once, kept in memory, written back on every change.
//! Nothing of the vault is ever kept here.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

type Values = BTreeMap<String, String>;

/// Where the app keeps what it remembers: the session and these choices.
/// A build for developing keeps its own, apart from the installed app's.
pub fn data_dir() -> Option<PathBuf> {
    let name = if cfg!(debug_assertions) {
        "nl.jornboerema.inloggen.dev"
    } else {
        "nl.jornboerema.inloggen"
    };
    Some(dirs::data_dir()?.join(name))
}

fn file() -> Option<PathBuf> {
    Some(data_dir()?.join("preferences.json"))
}

fn values() -> &'static Mutex<Values> {
    static VALUES: OnceLock<Mutex<Values>> = OnceLock::new();
    VALUES.get_or_init(|| {
        Mutex::new(
            file()
                .and_then(|path| std::fs::read(path).ok())
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or_default(),
        )
    })
}

fn save(values: &Values) {
    let Some(path) = file() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(values) {
        let _ = std::fs::write(path, bytes);
    }
}

pub fn get(key: &str) -> Option<String> {
    values().lock().ok()?.get(key).cloned()
}

pub fn set(key: &str, value: &str) {
    let Ok(mut values) = values().lock() else { return };
    if values.get(key).map(String::as_str) == Some(value) {
        return;
    }
    values.insert(key.to_string(), value.to_string());
    save(&values);
}

pub fn remove(key: &str) {
    let Ok(mut values) = values().lock() else { return };
    if values.remove(key).is_some() {
        save(&values);
    }
}
