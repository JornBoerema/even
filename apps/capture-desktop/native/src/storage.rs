use crate::{
    capture,
    drawing::{self, Edits},
    pixels::Picture,
    save,
};
use image::RgbaImage;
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

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    #[default]
    Png,
    Jpeg,
    Webp,
}
impl Format {
    pub const ALL: [Self; 3] = [Self::Png, Self::Jpeg, Self::Webp];
    pub fn ext(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Webp => "webp",
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Png => "PNG",
            Self::Jpeg => "JPG",
            Self::Webp => "WebP",
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            Self::Png => "format/png",
            Self::Jpeg => "format/jpeg",
            Self::Webp => "format/webp",
        }
    }
    fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Png => &["png"],
            Self::Jpeg => &["jpg", "jpeg"],
            Self::Webp => &["webp"],
        }
    }
    pub fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?;
        Self::ALL
            .into_iter()
            .find(|f| f.extensions().iter().any(|e| e.eq_ignore_ascii_case(ext)))
    }
    /// PNG and WebP are lossless. JPG has no transparency: blend onto white.
    pub fn encode(self, image: &RgbaImage) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        match self {
            Self::Png => return capture::encode_png(image),
            Self::Jpeg => {
                let rgb = image::RgbImage::from_fn(image.width(), image.height(), |x, y| {
                    let [r, g, b, a] = image.get_pixel(x, y).0;
                    let blend =
                        |c: u8| ((c as u32 * a as u32 + 255 * (255 - a as u32)) / 255) as u8;
                    image::Rgb([blend(r), blend(g), blend(b)])
                });
                image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92)
                    .encode_image(&rgb)
                    .map_err(|e| e.to_string())?;
            }
            Self::Webp => {
                image::codecs::webp::WebPEncoder::new_lossless(&mut out)
                    .encode(
                        image.as_raw(),
                        image.width(),
                        image.height(),
                        image::ExtendedColorType::Rgba8,
                    )
                    .map_err(|e| e.to_string())?;
            }
        }
        Ok(out)
    }
    /// A save dialog that offers every format, the preferred one first.
    pub fn dialog(self) -> rfd::AsyncFileDialog {
        let mut dialog = rfd::AsyncFileDialog::new().set_file_name(filename(self));
        for f in std::iter::once(self).chain(Self::ALL.into_iter().filter(|f| *f != self)) {
            dialog = dialog.add_filter(f.name(), f.extensions());
        }
        dialog
    }
}

pub const TIMERS: [u8; 3] = [3, 5, 10];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    pub format: Format,
    /// Seconds to wait before a capture started with the timer.
    pub timer: u8,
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
            format: Format::Png,
            timer: 5,
            after_capture: Action::Editor,
            appearance: Appearance::System,
            ask_where_to_save: true,
            save_folder: None,
            keep_history: false,
            language: if cfg!(feature = "official") {
                None
            } else {
                Some("nl".into())
            },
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
    if !cfg!(target_os = "macos") {
        return s.to_owned();
    }
    let mut keys = String::new();
    let parts: Vec<_> = s.split('+').collect();
    for (aliases, symbol) in [
        (&["Ctrl", "Control"][..], "⌃"),
        (&["Alt", "Option"], "⌥"),
        (&["Command", "Super", "Cmd"], "⌘"),
        (&["Shift"][..], "⇧"),
    ] {
        if parts
            .iter()
            .any(|key| aliases.iter().any(|name| name.eq_ignore_ascii_case(key)))
        {
            keys.push_str(symbol);
        }
    }
    keys.push_str(parts.last().unwrap_or(&s));
    keys
}
pub type Translate = fn(&'static str, &'static str) -> &'static str;
impl Preferences {
    pub fn tr(&self) -> Translate {
        let en = match self.language.as_deref() {
            Some("en") => true,
            Some("nl") => false,
            _ => sys_locale::get_locale().is_some_and(|s| !s.to_lowercase().starts_with("nl")),
        };
        if en {
            |_, en| en
        } else {
            |nl, _| nl
        }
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
                let mut value: serde_json::Value = serde_json::from_slice(&data)?;
                // Earlier versions stored named shortcuts and defaulted to
                // keeping history. Do not opt in a fresh install or prototype.
                if value["shortcuts"].is_object() && value.get("keepHistory").is_none() {
                    value["keepHistory"] = true.into();
                }
                let mut prefs: Self = serde_json::from_value(value)?;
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

pub fn filename(format: Format) -> String {
    chrono::Local::now()
        .format(&format!("Screenshot %Y-%m-%d %H.%M.%S.{}", format.ext()))
        .to_string()
}

pub enum Output {
    Copy,
    File { path: PathBuf, automatic: bool },
}
impl Output {
    pub fn chosen(path: &Path, format: Format) -> Self {
        if Format::from_path(path).is_some() {
            Self::File {
                path: path.to_path_buf(),
                automatic: false,
            }
        } else {
            // The dialog only confirmed the literal path. If we append a suffix
            // we must claim a fresh name instead of overwriting another file.
            let mut name = path.as_os_str().to_owned();
            name.push(".");
            name.push(format.ext());
            Self::File {
                path: name.into(),
                automatic: true,
            }
        }
    }
}
pub fn write(photo: &Picture, edits: &Edits, output: Output) -> Result<Option<PathBuf>, String> {
    let rgba = drawing::export(photo, edits);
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
            let bytes = Format::from_path(&path).unwrap_or_default().encode(&rgba)?;
            return save::write(path, &bytes, automatic).map(Some);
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

#[derive(Clone, Debug)]
pub struct Entry {
    pub path: PathBuf,
    pub date: String,
    pub time: String,
}
pub fn entries(folder: &Path) -> std::io::Result<Vec<Entry>> {
    if !folder.exists() {
        return Ok(vec![]);
    }
    let mut files = fs::read_dir(folder)?
        .filter_map(|item| item.ok().map(|e| e.path()))
        .filter(|p| {
            p.extension().is_some_and(|ext| ext == "png")
                && !p.to_string_lossy().ends_with(".thumb.png")
                && !p.is_symlink()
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
    let mut rows: Vec<_> = files
        .drain(..)
        .map(|path| {
            let name = path.file_name().unwrap().to_string_lossy();
            let stamp = dates
                .get(name.as_ref())
                .cloned()
                .unwrap_or_else(|| name.into_owned());
            (stamp, path)
        })
        .collect();
    rows.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    Ok(rows
        .into_iter()
        .map(|(stamp, path)| Entry {
            date: stamp.get(..10).unwrap_or_default().into(),
            time: stamp.get(11..19).unwrap_or_default().replace('.', ":"),
            path,
        })
        .collect())
}
pub fn recent(folder: &Path) -> std::io::Result<Vec<PathBuf>> {
    Ok(entries(folder)?.into_iter().map(|e| e.path).collect())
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
pub fn record(path: &Path, photo: &Picture, edits: &Edits, original: bool) -> Result<(), String> {
    let folder = path.parent().ok_or("Geen geschiedenismap")?;
    if !original && !path.exists() {
        return Ok(());
    }
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let image = drawing::export(photo, edits);
    let png = capture::encode_png(&image)?;
    let temp = path.with_extension("tmp");
    fs::write(&temp, png)
        .and_then(|_| fs::rename(temp, path))
        .map_err(|e| e.to_string())?;
    let thumb = path.with_extension("thumb.png");
    let ratio = (400. / image.width() as f32)
        .min(300. / image.height() as f32)
        .min(1.);
    let dim = |n: u32| ((n as f32 * ratio).round() as u32).max(1);
    let small = image::imageops::thumbnail(&image, dim(image.width()), dim(image.height()));
    let thumb_bytes = capture::encode_png(&small)?;
    let temp = path.with_extension("thumb.tmp");
    fs::write(&temp, thumb_bytes)
        .and_then(|_| fs::rename(temp, thumb))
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
    fn legacy_settings_and_custom_shortcuts_survive_the_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("settings.json");
        fs::write(&config,br#"{"shortcuts":{"fullscreen":"Alt+Shift+1","area":"Ctrl+Shift+8","window":"Alt+Shift+3"},"keepHistory":false,"saveFolder":"Screens","language":"en","afterCapture":"save","askWhereToSave":false}"#).unwrap();
        let mut prefs = Preferences::read(dir.path()).unwrap();
        assert_eq!(prefs.language.as_deref(), Some("en"));
        assert_eq!(prefs.folder(), PathBuf::from("Screens"));
        assert_eq!(prefs.after_capture, Action::Save);
        assert!(!prefs.ask_where_to_save && !prefs.keep_history);
        assert_eq!(prefs.shortcuts[1], "Ctrl+Shift+8");
        if cfg!(target_os = "macos") {
            assert_eq!(prefs.shortcuts[0], "Command+Shift+1");
            assert_eq!(prefs.shortcuts[2], "Command+Shift+3");
            assert_eq!(shortcut_label("Shift+Cmd+2"), "⌘⇧2");
        }
        prefs.shortcuts[0] = "Alt+Shift+1".into();
        prefs.save(dir.path()).unwrap();
        assert_eq!(
            Preferences::read(dir.path()).unwrap().shortcuts,
            prefs.shortcuts
        );
        fs::write(
            &config,
            br#"{"shortcuts":["Alt+Shift+1","Alt+Shift+2","Alt+Shift+3"]}"#,
        )
        .unwrap();
        let native = Preferences::read(dir.path()).unwrap();
        assert!(!native.keep_history);
        if cfg!(target_os = "macos") {
            assert_eq!(native.shortcuts, Preferences::default().shortcuts);
        }
    }

    #[test]
    fn indexed_history_and_new_captures_share_a_timeline() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let old = folder.join("f23ab8.png");
        fs::write(&old, b"original").unwrap();
        fs::write(old.with_extension("thumb.png"), b"thumbnail").unwrap();
        fs::write(
            folder.join("index.json"),
            br#"[{"id":"f23ab8","scaleFactor":2.0,"createdAt":1600000000000}]"#,
        )
        .unwrap();
        let new = history_path(folder, 1.5);
        fs::write(&new, b"next").unwrap();
        assert_eq!(recent(folder).unwrap(), [new.clone(), old.clone()]);
        assert_eq!(capture_scale(&old), 2.);
        assert_eq!(capture_scale(&new), 1.5);
        assert_eq!(fs::read(&old).unwrap(), b"original");
        clear_history(folder).unwrap();
        assert_eq!(fs::read_dir(folder).unwrap().count(), 0);
    }

    #[test]
    fn default_shortcuts_register_as_three_distinct_keys() {
        let keys = Preferences::default()
            .shortcuts
            .map(|key| key.parse::<global_hotkey::hotkey::HotKey>().unwrap());
        assert_ne!(keys[0], keys[1]);
        assert_ne!(keys[1], keys[2]);
        assert_ne!(keys[0], keys[2]);
    }
    #[test]
    fn only_overwrite_paths_the_dialog_confirmed() {
        let Output::File { path, automatic } =
            Output::chosen(Path::new("voorbeeld.gif"), Format::Png)
        else {
            panic!()
        };
        assert_eq!(path, PathBuf::from("voorbeeld.gif.png"));
        assert!(automatic);
        let Output::File { path, automatic } = Output::chosen(Path::new("voorbeeld"), Format::Webp)
        else {
            panic!()
        };
        assert_eq!(path, PathBuf::from("voorbeeld.webp"));
        assert!(automatic);
        for name in [
            "voorbeeld.PNG",
            "voorbeeld.JPG",
            "voorbeeld.jpeg",
            "voorbeeld.webp",
        ] {
            let Output::File { path, automatic } = Output::chosen(Path::new(name), Format::Png)
            else {
                panic!()
            };
            assert_eq!(path, PathBuf::from(name));
            assert!(!automatic);
        }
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
        record(&path, &p, &Edits::default(), true).unwrap();
        assert_eq!(recent(&dir).unwrap(), vec![path.clone()]);
        fs::remove_file(&path).unwrap();
        record(&path, &p, &Edits::default(), false).unwrap();
        assert!(!path.exists());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn every_format_saves_a_readable_image() {
        let dir = tempfile::tempdir().unwrap();
        let photo = Picture::from(capture::Capture::new(
            RgbaImage::from_fn(64, 40, |x, y| {
                image::Rgba([x as u8 * 4, y as u8 * 6, 90, 255])
            }),
            1.,
        ));
        for format in Format::ALL {
            let path = dir.path().join(filename(format));
            assert_eq!(Format::from_path(&path), Some(format));
            let saved = write(
                &photo,
                &Edits::default(),
                Output::File {
                    path,
                    automatic: true,
                },
            )
            .unwrap()
            .unwrap();
            let back = image::open(&saved).unwrap().into_rgba8();
            assert_eq!(back.dimensions(), (64, 40));
            if format != Format::Jpeg {
                assert_eq!(back, photo.rgba(), "{format:?} is lossless");
            }
        }
        write(
            &photo,
            &Edits::default(),
            Output::File {
                path: dir.path().join("Same.webp"),
                automatic: true,
            },
        )
        .unwrap();
        let second = write(
            &photo,
            &Edits::default(),
            Output::File {
                path: dir.path().join("Same.webp"),
                automatic: true,
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(second, dir.path().join("Same (2).webp"));
    }
    #[test]
    fn older_settings_get_png_and_a_five_second_timer() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("settings.json"),
            br#"{"afterCapture":"copy"}"#,
        )
        .unwrap();
        let prefs = Preferences::read(dir.path()).unwrap();
        assert_eq!((prefs.format, prefs.timer), (Format::Png, 5));
    }
}
