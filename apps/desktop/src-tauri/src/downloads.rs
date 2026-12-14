//! Files the user downloads: saved in their Downloads folder, and opened or shown
//! from there on request. Only files saved here can be opened or shown, so the
//! window cannot ask for any other path on the computer.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
pub struct Downloads(Mutex<HashSet<PathBuf>>);

/// A name that stays inside the folder: no separators, no hidden or empty name.
fn safe_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').trim();
    if trimmed.is_empty() {
        "attachment".into()
    } else {
        trimmed.chars().take(200).collect()
    }
}

/// `name.pdf`, else `name (1).pdf`, `name (2).pdf`, … as Finder does.
fn free_path(folder: &Path, name: &str) -> PathBuf {
    let first = folder.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(dot) if dot > 0 => (&name[..dot], &name[dot..]),
        _ => (name, ""),
    };
    (1..)
        .map(|n| folder.join(format!("{stem} ({n}){ext}")))
        .find(|path| !path.exists())
        .expect("a free name")
}

/// The file's bytes are the request body; its name is the `x-file-name` header,
/// percent-encoded so any name fits in a header.
#[tauri::command]
pub fn save_download(app: AppHandle, state: State<Downloads>, request: Request) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file's bytes".into());
    };
    let encoded = request
        .headers()
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("attachment");
    let name = percent_decode(encoded);
    let folder = app.path().download_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = free_path(&folder, &safe_name(&name));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    state.0.lock().unwrap().insert(path.clone());
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn open_download(app: AppHandle, state: State<Downloads>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !state.0.lock().unwrap().contains(&path) {
        return Err("not a file Even saved".into());
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Shows the file in Finder (or Explorer), selected.
#[tauri::command]
pub fn reveal_download(app: AppHandle, state: State<Downloads>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !state.0.lock().unwrap().contains(&path) {
        return Err("not a file Even saved".into());
    }
    app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string())
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(byte) = hex.and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_in_the_folder() {
        assert_eq!(safe_name("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(safe_name(".hidden"), "hidden");
        assert_eq!(safe_name("  "), "attachment");
        assert_eq!(safe_name("Factuur 12.pdf"), "Factuur 12.pdf");
    }

    #[test]
    fn decodes_percent_names() {
        assert_eq!(percent_decode("Caf%C3%A9%20menu.pdf"), "Café menu.pdf");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("a%2"), "a%2");
    }
}
