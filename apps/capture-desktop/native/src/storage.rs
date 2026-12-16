use crate::{
    capture,
    drawing::{self, Marks},
    pixels::Picture,
    save,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    #[default]
    Editor,
    Copy,
    Save,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Appearance {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    pub after_capture: Action,
    pub appearance: Appearance,
    pub ask_where_to_save: bool,
    pub save_folder: Option<PathBuf>,
    pub keep_history: bool,
    #[serde(with = "keys")]
    pub shortcuts: [String; 3],
    pub language: Option<String>,
    #[serde(default)]
    shortcut_version: u8,
}
impl Default for Preferences {
    fn default() -> Self {
        let prefix = if cfg!(target_os = "macos") {
            "Command+Shift"
        } else {
            "Ctrl+Shift"
        };
        Self {
            after_capture: Action::Editor,
            appearance: Appearance::System,
            ask_where_to_save: true,
            save_folder: None,
            keep_history: false,
            language: None,
            shortcut_version: 1,
            shortcuts: std::array::from_fn(|i| format!("{prefix}+{}", i + 1)),
        }
    }
}

mod keys {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    #[derive(Serialize, Deserialize)]
    #[serde(untagged)]
    enum Stored {
        Named {
            fullscreen: String,
            area: String,
            window: String,
        },
        Array([String; 3]),
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<[String; 3], D::Error> {
        Ok(match Stored::deserialize(d)? {
            Stored::Named {
                fullscreen,
                area,
                window,
            } => [fullscreen, area, window],
            Stored::Array(keys) => keys,
        })
    }
    pub fn serialize<S: Serializer>(keys: &[String; 3], s: S) -> Result<S::Ok, S::Error> {
        let [fullscreen, area, window] = keys.clone();
        Stored::Named {
            fullscreen,
            area,
            window,
        }
        .serialize(s)
    }
}
pub fn shortcut_label(s: &str) -> String {
    if cfg!(target_os = "macos") {
        s.replace("Command+", "⌘")
            .replace("Super+", "⌘")
            .replace("Ctrl+", "⌃")
            .replace("Alt+", "⌥")
            .replace("Shift+", "⇧")
    } else {
        s.to_owned()
    }
}

pub fn data_dir() -> anyhow::Result<PathBuf> {
    let dir = if cfg!(feature = "official") {
        dirs::config_dir().map(|p| p.join("nl.jornboerema.vastleggen"))
    } else {
        dirs::data_local_dir().map(|p| p.join("nl.jornboerema.vastleggen.native"))
    }
    .ok_or_else(|| anyhow::anyhow!("Geen gegevensmap beschikbaar"))?;
    fs::create_dir_all(&dir)?;
    Ok(dir)
}
impl Preferences {
    pub fn folder(&self) -> PathBuf {
        self.save_folder
            .clone()
            .or_else(dirs::desktop_dir)
            .or_else(dirs::home_dir)
            .unwrap_or_default()
    }
    pub fn read(dir: &Path) -> anyhow::Result<Self> {
        match fs::read(dir.join("settings.json")) {
            Ok(data) => {
                let mut prefs: Self = serde_json::from_slice(&data)?;
                if prefs.shortcut_version == 0 {
                    if cfg!(target_os = "macos") {
                        for i in 0..3 {
                            let new = format!("Command+Shift+{}", i + 1);
                            if prefs.shortcuts[i] == format!("Alt+Shift+{}", i + 1)
                                && !prefs.shortcuts.iter().any(|k| {
                                    k.parse::<global_hotkey::hotkey::HotKey>().ok()
                                        == new.parse().ok()
                                })
                            {
                                prefs.shortcuts[i] = new;
                            }
                        }
                    }
                    prefs.shortcut_version = 1;
                }
                Ok(prefs)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e.into()),
        }
    }
    pub fn save(&self, dir: &Path) -> anyhow::Result<()> {
        let temp = dir.join("settings.json.tmp");
        fs::write(&temp, serde_json::to_vec_pretty(self)?)?;
        fs::rename(temp, dir.join("settings.json"))?;
        Ok(())
    }
}

pub fn filename() -> String {
    chrono::Local::now()
        .format("Screenshot %Y-%m-%d %H.%M.%S.png")
        .to_string()
}

pub enum Output {
    Copy,
    File { path: PathBuf, automatic: bool },
}
impl Output {
    pub fn chosen(path: &Path) -> Self {
        if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
        {
            Self::File {
                path: path.to_path_buf(),
                automatic: false,
            }
        } else {
            // The dialog only confirmed the literal path. If we append a suffix
            // we must claim a fresh name instead of overwriting another file.
            let mut name = path.as_os_str().to_owned();
            name.push(".png");
            Self::File {
                path: name.into(),
                automatic: true,
            }
        }
    }
}
pub fn write(photo: &Picture, marks: &Marks, output: Output) -> Result<Option<PathBuf>, String> {
    let rgba = drawing::export(photo, marks);
    match output {
        Output::Copy => {
            let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
            clipboard
                .set_image(arboard::ImageData {
                    width: rgba.width() as usize,
                    height: rgba.height() as usize,
                    bytes: rgba.into_raw().into(),
                })
                .map_err(|e| e.to_string())?;
        }
        Output::File { path, automatic } => {
            return save::write(path, &capture::encode_png(&rgba)?, automatic).map(Some);
        }
    }
    Ok(None)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OldCapture {
    id: String,
    created_at: i64,
    scale_factor: f32,
}

fn index(folder: &Path) -> Vec<OldCapture> {
    fs::read(folder.join("index.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn capture_scale(path: &Path) -> f32 {
    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
        return 1.;
    };
    if let Some((_, scale)) = stem.rsplit_once('@') {
        return scale.parse().unwrap_or(1.);
    }
    index(path.parent().unwrap())
        .into_iter()
        .find(|r| r.id == stem)
        .map_or(1., |r| r.scale_factor)
}
pub fn remove_capture(path: PathBuf) -> std::io::Result<()> {
    fs::remove_file(&path)?;
    let thumb = path.with_extension("thumb.png");
    if thumb.is_file() {
        fs::remove_file(thumb)?;
    }
    Ok(())
}
pub fn clear_history(folder: &Path) -> std::io::Result<()> {
    for path in recent(folder)? {
        remove_capture(path)?;
    }
    let old = folder.join("index.json");
    if old.exists() {
        fs::remove_file(old)?;
    }
    Ok(())
}

pub fn recent(folder: &Path) -> std::io::Result<Vec<PathBuf>> {
    if !folder.exists() {
        return Ok(vec![]);
    }
    let mut files = fs::read_dir(folder)?
        .filter_map(|item| item.ok().map(|e| e.path()))
        .filter(|p| {
            p.extension().is_some_and(|ext| ext == "png")
                && !p.to_string_lossy().ends_with(".thumb.png")
                && p.is_file()
        })
        .collect::<Vec<_>>();
    let dates: std::collections::HashMap<_, _> = index(folder)
        .into_iter()
        .filter_map(|row| {
            let t = chrono::DateTime::from_timestamp_millis(row.created_at)?
                .with_timezone(&chrono::Local);
            Some((
                format!("{}.png", row.id),
                t.format("%Y-%m-%d %H.%M.%S%.3f").to_string(),
            ))
        })
        .collect();
    files.sort_by_cached_key(|p| {
        let name = p.file_name().unwrap().to_string_lossy();
        std::cmp::Reverse(
            dates
                .get(name.as_ref())
                .cloned()
                .unwrap_or_else(|| name.into_owned()),
        )
    });
    Ok(files)
}

pub fn history_path(folder: &Path, scale: f32) -> PathBuf {
    folder.join(format!(
        "{}-{}@{scale}.png",
        chrono::Local::now().format("%Y-%m-%d %H.%M.%S%.3f"),
        uuid::Uuid::new_v4()
    ))
}

// The single history worker always persists the original before subsequent edits.
// A deleted entry must never reappear when an old editor finishes exporting.
pub fn record(path: &Path, photo: &Picture, marks: &Marks, original: bool) -> Result<(), String> {
    let folder = path.parent().ok_or("Geen geschiedenismap")?;
    if !original && !path.exists() {
        return Ok(());
    }
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let png = capture::encode_png(&drawing::export(photo, marks))?;
    let temp = path.with_extension("tmp");
    fs::write(&temp, png)
        .and_then(|_| fs::rename(temp, path))
        .map_err(|e| e.to_string())?;
    if original {
        for old in recent(folder)
            .map_err(|e| e.to_string())?
            .into_iter()
            .skip(500)
        {
            remove_capture(old).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_overwrite_paths_the_dialog_confirmed() {
        let Output::File { path, automatic } = Output::chosen(Path::new("voorbeeld.JPG")) else {
            panic!()
        };
        assert_eq!(path, PathBuf::from("voorbeeld.JPG.png"));
        assert!(automatic);
        let Output::File { path, automatic } = Output::chosen(Path::new("voorbeeld.PNG")) else {
            panic!()
        };
        assert_eq!(path, PathBuf::from("voorbeeld.PNG"));
        assert!(!automatic);
    }
    #[test]
    fn settings_round_trip_and_deleted_history_stays_deleted() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let mut prefs = Preferences::read(&dir).unwrap();
        assert!(!prefs.keep_history);
        prefs.after_capture = Action::Save;
        prefs.save(&dir).unwrap();
        assert_eq!(Preferences::read(&dir).unwrap().after_capture, Action::Save);
        let path = history_path(&dir, 1.);
        let p = Picture::from(capture::Capture::new(image::RgbaImage::new(1, 1), 1.));
        record(&path, &p, &vec![], true).unwrap();
        assert_eq!(recent(&dir).unwrap(), vec![path.clone()]);
        fs::remove_file(&path).unwrap();
        record(&path, &p, &vec![], false).unwrap();
        assert!(!path.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
