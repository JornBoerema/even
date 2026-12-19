//! Updates of the app itself, from GitHub Releases: looked for shortly after
//! launch and every hour. A newer version is downloaded in the background and
//! waits until the person restarts, so the app never quits by itself.
//!
//! This app holds someone's passwords, so nothing is trusted for where it came
//! from. The list of the newest version and the download are each signed with the
//! update key, and the signature names the version. On a Mac the new app must
//! also carry our Apple signature before it takes the old one's place, in one
//! step: if anything fails, the old app is still there. The same way as Even
//! vastleggen (apps/capture-desktop/native/src/updates.rs).
//!
//! A check asks GitHub for a file and says nothing about the person or the vault.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use anyhow::{ensure, Context as _, Result};
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use futures::channel::mpsc::{unbounded, UnboundedSender};
use futures::future::{select, Either};
use futures::StreamExt as _;
use gpui_kit::{App, Global};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::Deserialize;

use crate::i18n::t;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const RELEASES: &str = "https://github.com/JornBoerema/even/releases";
/// The release that always holds the newest list (.github/workflows/release.yml).
const NEWEST: &str = "inloggen-updates";
/// The public half of the key that signs the updates of every Even app.
const PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQwMDZFRjg3MUEwQkM1NjAKUldSZ3hRc2FoKzhHMEVucEtCcHdQbWk2WnllTnJMb2puMEloaU1ObTU5QnNkQUpXOUszUENtb3AK";
/// What an update must be to Apple: this app, signed by us with a Developer ID.
const REQUIREMENT: &str = r#"=identifier "nl.jornboerema.inloggen" and anchor apple generic and certificate leaf[subject.OU] = "V3BNY54367" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#;
/// The builds a release has.
const PLATFORMS: [&str; 2] = ["darwin-aarch64", "darwin-x86_64"];
const PLATFORM: &str = if cfg!(target_arch = "aarch64") {
    PLATFORMS[0]
} else {
    PLATFORMS[1]
};
/// The most a download may be.
const LIMIT: u64 = 256 * 1024 * 1024;

const FIRST_CHECK: Duration = Duration::from_secs(10);
const CHECK_EVERY: Duration = Duration::from_secs(60 * 60);
/// How often to look while the API refuses this version and the update isn't here yet.
const CHECK_WHEN_TOO_OLD: Duration = Duration::from_secs(30);

/// Whether this build updates itself: only one the release workflow made. A
/// build of one's own would replace itself with the released app.
pub fn enabled() -> bool {
    cfg!(all(target_os = "macos", feature = "official"))
}

// ─── What the screens show ──────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Status {
    #[default]
    Idle,
    /// Looking, or downloading what was found.
    Checking,
    Current,
    Failed,
    Installing,
}

#[derive(Default)]
struct Updates {
    status: Status,
    /// The version that waits for a restart.
    ready: Option<String>,
    pending: Option<Arc<Pending>>,
}

impl Global for Updates {}

pub fn status(cx: &App) -> Status {
    cx.try_global::<Updates>()
        .map(|updates| updates.status)
        .unwrap_or_default()
}

/// The version that is downloaded and goes in with a restart.
pub fn ready(cx: &App) -> Option<String> {
    cx.try_global::<Updates>()?.ready.clone()
}

fn change(cx: &mut App, change: impl FnOnce(&mut Updates)) {
    change(cx.default_global::<Updates>());
    cx.refresh_windows();
}

/// For a look at the screens: a version that waits, or a state (`EVEN_DEMO_UPDATE`).
#[cfg(debug_assertions)]
pub fn demo(what: &str, cx: &mut App) {
    change(cx, |updates| match what {
        "checking" => updates.status = Status::Checking,
        "current" => updates.status = Status::Current,
        "failed" => updates.status = Status::Failed,
        version => updates.ready = Some(version.to_string()),
    });
}

// ─── Looking for one ────────────────────────────────────────────────────────

static TOO_OLD: AtomicBool = AtomicBool::new(false);
static WAKE: OnceLock<UnboundedSender<()>> = OnceLock::new();

/// The API refuses this version: look for a newer one now, not within the hour.
/// From any thread.
pub fn too_old() {
    if !TOO_OLD.swap(true, Ordering::Relaxed) {
        if let Some(wake) = WAKE.get() {
            let _ = wake.unbounded_send(());
        }
    }
}

/// Looks shortly after launch and then every hour, for as long as the app runs.
pub fn watch(cx: &mut App) {
    if !enabled() {
        return;
    }
    let (wake, mut woken) = unbounded();
    let _ = WAKE.set(wake);
    cx.spawn(async move |cx| {
        let mut wait = FIRST_CHECK;
        loop {
            let timer = cx.background_executor().timer(wait);
            if let Either::Right((None, _)) = select(Box::pin(timer), woken.next()).await {
                return;
            }
            let found = cx.update(|cx| look(false, cx)).await;
            wait = if TOO_OLD.load(Ordering::Relaxed) && !found {
                CHECK_WHEN_TOO_OLD
            } else {
                CHECK_EVERY
            };
        }
    })
    .detach();
}

/// "Check for updates" in the settings.
pub fn check_now(cx: &mut App) {
    if enabled() {
        look(true, cx).detach();
    }
}

/// Looks, and downloads what is newer. Answers whether a version waits for a
/// restart. Only a check the person asked for says that it failed.
fn look(asked: bool, cx: &mut App) -> gpui_kit::Task<bool> {
    let busy = matches!(status(cx), Status::Checking | Status::Installing);
    let have = ready(cx);
    if busy {
        return gpui_kit::Task::ready(have.is_some());
    }
    change(cx, |updates| updates.status = Status::Checking);
    let task = cx
        .background_executor()
        .spawn(async move { check(have.as_deref().unwrap_or(VERSION)) });
    cx.spawn(async move |cx| {
        let result = task.await;
        cx.update(|cx| {
            change(cx, |updates| match result {
                Ok(Some(pending)) => {
                    updates.status = Status::Idle;
                    updates.ready = Some(pending.version.clone());
                    updates.pending = Some(Arc::new(pending));
                }
                Ok(None) => updates.status = Status::Current,
                Err(error) => {
                    eprintln!("Looking for an update failed: {error:#}");
                    updates.status = if asked { Status::Failed } else { Status::Idle };
                }
            });
            ready(cx).is_some()
        })
    })
}

/// Puts the downloaded version in place and restarts into it. `failed` hears why that didn't work.
pub fn install(cx: &mut App, failed: impl FnOnce(String, &mut App) + 'static) {
    let Some(pending) = cx.try_global::<Updates>().and_then(|updates| updates.pending.clone()) else {
        return;
    };
    if status(cx) == Status::Installing {
        return;
    }
    let app = cx.app_path();
    change(cx, |updates| updates.status = Status::Installing);
    let task = cx
        .background_executor()
        .spawn(async move { pending.install(&app?, &Trust::ours()) });
    cx.spawn(async move |cx| {
        let result = task.await;
        cx.update(|cx| match result {
            Ok(()) => cx.restart(),
            Err(error) => {
                eprintln!("Installing the update failed: {error:#}");
                change(cx, |updates| updates.status = Status::Idle);
                let message = if error.is::<CantWrite>() {
                    t(
                        "The app can't be changed where it is now. Move Even inloggen to Applications and try again.",
                        "De app kan op deze plek niet worden bijgewerkt. Verplaats Even inloggen naar Programma's en probeer het opnieuw.",
                    )
                } else {
                    t(
                        "The update couldn't be installed. Your current version is unchanged.",
                        "De update kon niet worden geïnstalleerd. Je huidige versie is niet veranderd.",
                    )
                };
                failed(message.to_string(), cx);
            }
        })
    })
    .detach();
}

// ─── What is trusted ────────────────────────────────────────────────────────

struct Trust {
    key: String,
    requirement: String,
}

impl Trust {
    fn ours() -> Self {
        Self {
            key: PUBLIC_KEY.into(),
            requirement: REQUIREMENT.into(),
        }
    }

    fn key(&self) -> Result<PublicKey> {
        Ok(PublicKey::decode(&decode(&self.key)?)?)
    }
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    platforms: HashMap<String, Asset>,
}

#[derive(Deserialize)]
struct Asset {
    url: String,
    signature: String,
}

/// Keys and signatures come as base64 of minisign's own text.
fn decode(encoded: &str) -> Result<String> {
    Ok(String::from_utf8(STANDARD.decode(encoded.trim())?)?)
}

/// The signed part of a signature's comment names the version and the file.
fn says(signature: &Signature, what: &str) -> bool {
    signature.trusted_comment().split('\t').any(|part| part == what)
}

fn newer(version: &str, than: &str) -> Result<bool> {
    let next = Version::parse(version)?;
    ensure!(next.pre.is_empty() && next.build.is_empty(), "Not a released version");
    Ok(next > Version::parse(than)?)
}

fn asset_url(platform: &str, version: &str) -> Result<String> {
    let name = match platform {
        "darwin-aarch64" => "mac-apple-silicon",
        "darwin-x86_64" => "mac-intel",
        _ => anyhow::bail!("Unknown platform"),
    };
    Ok(format!(
        "{RELEASES}/download/inloggen-v{version}/Even-inloggen-{name}.app.tar.gz"
    ))
}

/// The list is ours, says what its signature says, and points at this app's own
/// downloads: the key also signs the other Even apps.
fn verify_manifest(data: &[u8], signature: &str, trust: &Trust) -> Result<Manifest> {
    let signature = Signature::decode(&decode(signature)?)?;
    trust.key()?.verify(data, &signature, false)?;
    let manifest: Manifest = serde_json::from_slice(data)?;
    ensure!(
        says(&signature, &format!("version:{}", manifest.version)) && says(&signature, "file:latest.json"),
        "The list is signed for something else"
    );
    for platform in PLATFORMS {
        let asset = manifest.platforms.get(platform).context("A build is missing")?;
        ensure!(
            asset.url == asset_url(platform, &manifest.version)?,
            "A download is somewhere else"
        );
    }
    Ok(manifest)
}

/// Copies a download while checking it, so it is never whole in memory.
fn transfer(
    mut input: impl Read,
    mut output: impl Write,
    signature: &Signature,
    version: &str,
    trust: &Trust,
) -> Result<()> {
    let key = trust.key()?;
    let mut verifier = key.verify_stream(signature)?;
    let mut buffer = [0; 65536];
    let mut length = 0;
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        length += count as u64;
        ensure!(length <= LIMIT, "The update is too large");
        verifier.update(&buffer[..count]);
        output.write_all(&buffer[..count])?;
    }
    verifier.finalize()?;
    ensure!(
        says(signature, &format!("version:{version}")),
        "The download is signed for another version"
    );
    Ok(())
}

fn get(url: &str, timeout: Duration) -> Result<ureq::Body> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .timeout_global(Some(timeout))
        .user_agent(concat!("Even-inloggen/", env!("CARGO_PKG_VERSION")))
        .build()
        .into();
    Ok(agent.get(url).header("Cache-Control", "no-cache").call()?.into_body())
}

/// A download that was checked, waiting for a restart. Its folder goes with it.
struct Pending {
    version: String,
    folder: tempfile::TempDir,
    signature: Signature,
}

/// Downloads the newest version, when it is newer than `than`.
fn check(than: &str) -> Result<Option<Pending>> {
    let trust = Trust::ours();
    let soon = Duration::from_secs(30);
    let url = format!("{RELEASES}/download/{NEWEST}/latest.json");
    let data = get(&url, soon)?.with_config().limit(256 * 1024).read_to_vec()?;
    let signature = get(&format!("{url}.sig"), soon)?
        .with_config()
        .limit(8192)
        .read_to_string()?;
    let manifest = verify_manifest(&data, &signature, &trust)?;
    if !newer(&manifest.version, than)? {
        return Ok(None);
    }
    let asset = &manifest.platforms[PLATFORM];
    let signature = Signature::decode(&decode(&asset.signature)?)?;
    let folder = tempfile::Builder::new().prefix("even-inloggen-").tempdir()?;
    let mut file = fs::File::create_new(folder.path().join("update"))?;
    let mut body = get(&asset.url, Duration::from_secs(15 * 60))?;
    transfer(body.as_reader(), &mut file, &signature, &manifest.version, &trust)?;
    file.sync_all()?;
    Ok(Some(Pending {
        version: manifest.version,
        folder,
        signature,
    }))
}

impl Pending {
    fn install(&self, app: &Path, trust: &Trust) -> Result<()> {
        let mut file = fs::File::open(self.folder.path().join("update"))?;
        // Checked again: it may have waited here for days.
        transfer(&mut file, std::io::sink(), &self.signature, &self.version, trust)?;
        put_in_place(file, app, &self.version, trust)
    }
}

/// The folder the app is in can't be written to.
#[derive(Debug)]
struct CantWrite;

impl std::fmt::Display for CantWrite {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("The app's folder can't be written to")
    }
}

impl std::error::Error for CantWrite {}

#[cfg(not(target_os = "macos"))]
fn put_in_place(_: fs::File, _: &Path, _: &str, _: &Trust) -> Result<()> {
    anyhow::bail!("Updates are for macOS only so far")
}

#[cfg(target_os = "macos")]
use mac::put_in_place;

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::CString;
    use std::fs;
    use std::io::{Read, Seek as _};
    use std::os::unix::ffi::OsStrExt as _;
    use std::path::Path;
    use std::process::Command;

    use anyhow::{ensure, Context as _, Result};

    use super::{CantWrite, Trust};

    const APP: &str = "Even inloggen.app";

    /// Unpacks the app next to the running one, checks it, and swaps the two.
    pub fn put_in_place(mut file: fs::File, app: &Path, version: &str, trust: &Trust) -> Result<()> {
        ensure!(
            app.extension().is_some_and(|kind| kind == "app"),
            "Not running as an app"
        );
        let parent = app.parent().context("The app is nowhere")?;
        let temporary = tempfile::Builder::new()
            .prefix(".even-inloggen-update-")
            .tempdir_in(parent)
            .map_err(|_| CantWrite)?;
        file.rewind()?;
        unpack(file, temporary.path())?;
        let next = temporary.path().join(APP);
        let signed = Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict", "--deep", "-R", &trust.requirement])
            .arg(&next)
            .status()?;
        ensure!(signed.success(), "The update isn't signed by us");
        let found = Command::new("/usr/bin/plutil")
            .args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-"])
            .arg(next.join("Contents/Info.plist"))
            .output()?;
        ensure!(
            found.status.success()
                && String::from_utf8(found.stdout)?.trim() == version
                && next.join("Contents/MacOS/even-inloggen").is_file(),
            "The update is another version than it says"
        );
        swap(&next, app)
    }

    /// Only the app itself, and only folders and files: no links that lead elsewhere.
    fn unpack(input: impl Read, into: &Path) -> Result<()> {
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(input));
        let mut size = 0u64;
        for entry in archive.entries()? {
            let mut entry = entry?;
            let kind = entry.header().entry_type();
            ensure!(
                entry.path()?.starts_with(APP) && (kind.is_dir() || kind.is_file()),
                "The update holds something else"
            );
            size = size.saturating_add(entry.size());
            ensure!(size <= 1024 * 1024 * 1024, "The update is too large");
            ensure!(entry.unpack_in(into)?, "The update holds something else");
        }
        Ok(())
    }

    /// One step for the file system: it happens, or the old app stays as it was.
    fn swap(next: &Path, current: &Path) -> Result<()> {
        let next = CString::new(next.as_os_str().as_bytes())?;
        let current = CString::new(current.as_os_str().as_bytes())?;
        // SAFETY: both are C strings that live through the call.
        if unsafe { libc::renamex_np(next.as_ptr(), current.as_ptr(), libc::RENAME_SWAP) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::{swap, unpack, APP};
        use std::fs;

        #[test]
        fn the_old_app_stays_when_the_swap_fails() {
            let folder = tempfile::tempdir().unwrap();
            let (old, next) = (folder.path().join(APP), folder.path().join("next.app"));
            fs::create_dir(&old).unwrap();
            fs::write(old.join("version"), "1").unwrap();
            assert!(swap(&next, &old).is_err());
            assert_eq!(fs::read_to_string(old.join("version")).unwrap(), "1");
            fs::create_dir(&next).unwrap();
            fs::write(next.join("version"), "2").unwrap();
            swap(&next, &old).unwrap();
            assert_eq!(fs::read_to_string(old.join("version")).unwrap(), "2");
        }

        #[test]
        fn unpacks_the_app_and_nothing_else() {
            let pack = |path: &str, kind: tar::EntryType| {
                let mut builder =
                    tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
                let mut header = tar::Header::new_gnu();
                header.set_entry_type(kind);
                header.set_mode(0o644);
                if kind == tar::EntryType::Symlink {
                    header.set_link_name("/etc/hosts").unwrap();
                }
                let content: &[u8] = if kind.is_file() { b"x" } else { b"" };
                header.set_size(content.len() as u64);
                builder.append_data(&mut header, path, content).unwrap();
                builder.into_inner().unwrap().finish().unwrap()
            };
            let folder = tempfile::tempdir().unwrap();
            let good = pack("Even inloggen.app/Contents/Info.plist", tar::EntryType::Regular);
            unpack(&good[..], folder.path()).unwrap();
            assert!(folder.path().join(APP).join("Contents/Info.plist").is_file());
            let other = pack("Other.app/x", tar::EntryType::Regular);
            assert!(unpack(&other[..], folder.path()).is_err());
            let link = pack("Even inloggen.app/link", tar::EntryType::Symlink);
            assert!(unpack(&link[..], folder.path()).is_err());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{newer, Trust};

    #[test]
    fn only_a_newer_released_version_counts() {
        assert!(newer("0.1.10", "0.1.9").unwrap());
        assert!(!newer("0.1.9", "0.1.9").unwrap());
        assert!(!newer("0.1.8", "0.1.9").unwrap());
        assert!(newer("0.2.0-beta.1", "0.1.9").is_err());
        assert!(newer("new", "0.1.9").is_err());
        assert!(Trust::ours().key().is_ok());
    }

    /// Goes through the files of a release as a running app would: the release
    /// workflow runs this before anyone is offered them, scripts/update-test.sh
    /// on this computer with a key of its own.
    #[test]
    #[ignore = "needs the files of a release (EVEN_RELEASE_DIR)"]
    #[cfg(target_os = "macos")]
    fn verify_release() {
        use super::*;
        let folder = std::path::PathBuf::from(std::env::var("EVEN_RELEASE_DIR").unwrap());
        let mut trust = Trust::ours();
        if let Ok(key) = std::env::var("EVEN_TEST_KEY") {
            trust.key = key;
            trust.requirement = r#"=identifier "nl.jornboerema.inloggen""#.into();
        }
        let data = fs::read(folder.join("latest.json")).unwrap();
        let list_signature = fs::read_to_string(folder.join("latest.json.sig")).unwrap();
        let manifest = verify_manifest(&data, &list_signature, &trust).unwrap();
        assert_eq!(manifest.version, VERSION);
        let mut changed = data.clone();
        changed[0] ^= 1;
        assert!(verify_manifest(&changed, &list_signature, &trust).is_err());
        for platform in PLATFORMS {
            let asset = &manifest.platforms[platform];
            let packed = folder.join(asset.url.rsplit('/').next().unwrap());
            // A signature for one file is none for another.
            assert!(verify_manifest(&data, &asset.signature, &trust).is_err());
            let waiting = |version: &str| {
                let folder = tempfile::tempdir().unwrap();
                fs::copy(&packed, folder.path().join("update")).unwrap();
                Pending {
                    version: version.into(),
                    folder,
                    signature: Signature::decode(&decode(&asset.signature).unwrap()).unwrap(),
                }
            };
            let place = tempfile::tempdir().unwrap();
            let app = place.path().join("Even inloggen.app");
            fs::create_dir(&app).unwrap();
            fs::write(app.join("old"), "old").unwrap();
            // Another version than was signed, and a file that was changed while it waited.
            assert!(waiting("99.0.0").install(&app, &trust).is_err());
            let tampered = waiting(VERSION);
            let file = tampered.folder.path().join("update");
            let mut bytes = fs::read(&file).unwrap();
            let middle = bytes.len() / 2;
            bytes[middle] ^= 1;
            fs::write(&file, bytes).unwrap();
            assert!(tampered.install(&app, &trust).is_err());
            // Signed with the update key, but not the app Apple knows.
            let stranger = Trust {
                key: trust.key.clone(),
                requirement: r#"=identifier "nl.jornboerema.other""#.into(),
            };
            assert!(waiting(VERSION).install(&app, &stranger).is_err());
            assert!(app.join("old").exists());
            waiting(VERSION).install(&app, &trust).unwrap();
            assert!(!app.join("old").exists());
            assert!(app.join("Contents/MacOS/even-inloggen").is_file());
            // Nothing is left beside it.
            assert_eq!(fs::read_dir(place.path()).unwrap().count(), 1);
            println!("{platform} {VERSION} installs");
        }
    }
}
