//! Keep the 0.2.x updater protocol. In addition to the signed installer, GPUI
//! authenticates the manifest, binding the platform and product to that file.
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::Path,
    time::Duration,
};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const RELEASES: &str = "https://github.com/JornBoerema/even/releases";
const LIMIT: u64 = 128 * 1024 * 1024;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const PLATFORM: &str = "darwin-aarch64";
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const PLATFORM: &str = "darwin-x86_64";
#[cfg(windows)]
const PLATFORM: &str = "windows-x86_64";

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Status {
    #[default]
    Idle,
    Checking,
    Downloading(String),
    Current,
    Ready(String),
    Installing,
    Failed,
}
impl Status {
    pub fn label(&self, tr: crate::storage::Translate) -> String {
        match self {
            Self::Idle => tr("Zoeken naar updates", "Check for updates").into(),
            Self::Checking => tr("Zoeken naar updates…", "Checking for updates…").into(),
            Self::Downloading(v) => format!("{} {v}…", tr("Downloaden", "Downloading")),
            Self::Current => tr("Je hebt de nieuwste versie", "You’re up to date").into(),
            Self::Ready(v) => format!("{} {v}", tr("Herstarten voor", "Restart to install")),
            Self::Installing => tr("Update installeren…", "Installing update…").into(),
            Self::Failed => tr("Opnieuw zoeken", "Check again").into(),
        }
    }
    // A check button that was clicked before the download finished must
    // never turn into an instruction to install and quit.
    pub fn action(&self) -> &'static str {
        if matches!(self, Self::Ready(_)) {
            "install-update"
        } else {
            "update"
        }
    }
    pub fn busy(&self) -> bool {
        matches!(
            self,
            Self::Checking | Self::Downloading(_) | Self::Installing
        )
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

pub struct Pending {
    pub version: String,
    folder: tempfile::TempDir,
    signature: Signature,
}

fn decode(encoded: &str) -> Result<String> {
    Ok(String::from_utf8(STANDARD.decode(encoded.trim())?)?)
}
fn key() -> Result<PublicKey> {
    let conf: serde_json::Value =
        serde_json::from_str(include_str!("../../src-tauri/tauri.conf.json"))?;
    let encoded = conf["plugins"]["updater"]["pubkey"]
        .as_str()
        .context("Updatesleutel ontbreekt")?;
    Ok(PublicKey::decode(&decode(encoded)?)?)
}

fn check_version(signature: &Signature, version: &str) -> Result<()> {
    let signed = signature
        .trusted_comment()
        .split('\t')
        .find_map(|s| s.strip_prefix("version:"));
    ensure!(
        signed == Some(version),
        "De ondertekende versie komt niet overeen."
    );
    Ok(())
}

fn newer(version: &str, current: &str) -> Result<bool> {
    let next = Version::parse(version)?;
    ensure!(
        next.pre.is_empty() && next.build.is_empty(),
        "Ongeldige releaseversie."
    );
    Ok(next > Version::parse(current)?)
}

fn asset_url(platform: &str, version: &str) -> Result<String> {
    let name = match platform {
        "darwin-aarch64" => "Even-vastleggen-mac-apple-silicon.app.tar.gz",
        "darwin-x86_64" => "Even-vastleggen-mac-intel.app.tar.gz",
        "windows-x86_64" => "Even-vastleggen-windows-setup.exe",
        _ => anyhow::bail!("Onbekend platform"),
    };
    Ok(format!("{RELEASES}/download/capture-v{version}/{name}"))
}

fn get(url: &str, timeout: u64) -> Result<ureq::Body> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .timeout_global(Some(Duration::from_secs(timeout)))
        .build()
        .into();
    let response = agent
        .get(url)
        .header(
            "User-Agent",
            concat!("Even-vastleggen/", env!("CARGO_PKG_VERSION")),
        )
        .header("Cache-Control", "no-cache")
        .call()?;
    ensure!(response.status() == 200, "Download mislukt.");
    Ok(response.into_body())
}

fn verify_manifest(
    data: &[u8],
    signature: &str,
    manifest: &Manifest,
    key: &PublicKey,
) -> Result<()> {
    let signature = Signature::decode(&decode(signature)?)?;
    key.verify(data, &signature, false)?;
    check_version(&signature, &manifest.version)?;
    ensure!(
        signature
            .trusted_comment()
            .split('\t')
            .any(|s| s == "file:latest.json"),
        "Ongeldige updatelijst."
    );
    for platform in ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"] {
        let asset = manifest
            .platforms
            .get(platform)
            .context("Onvolledige release")?;
        ensure!(
            asset.url == asset_url(platform, &manifest.version)?,
            "Onverwacht downloadadres."
        );
    }
    Ok(())
}

// Stream into a private, short-lived directory, never keep an entire installer
// in the tray process. Verify again from disk immediately before installation.
fn transfer(
    mut input: impl Read,
    mut output: impl Write,
    signature: &Signature,
    version: &str,
    public: &PublicKey,
) -> Result<()> {
    let mut verifier = public.verify_stream(signature)?;
    let mut buffer = [0; 65536];
    let mut bytes = 0;
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        bytes += count as u64;
        ensure!(bytes <= LIMIT, "Update is te groot.");
        verifier.update(&buffer[..count]);
        output.write_all(&buffer[..count])?;
    }
    verifier.finalize()?;
    check_version(signature, version)
}

pub fn check(downloading: impl FnOnce(String)) -> Result<Option<Pending>> {
    let url = format!("{RELEASES}/latest/download/latest.json");
    let bytes = get(&url, 30)?
        .with_config()
        .limit(256 * 1024)
        .read_to_vec()?;
    let manifest: Manifest = serde_json::from_slice(&bytes)?;
    if !newer(&manifest.version, VERSION)? {
        return Ok(None);
    }
    let public = key()?;
    let sig = get(&format!("{url}.sig"), 30)?
        .with_config()
        .limit(8192)
        .read_to_string()?;
    verify_manifest(&bytes, &sig, &manifest, &public)?;
    let asset = &manifest.platforms[PLATFORM];
    let signature = Signature::decode(&decode(&asset.signature)?)?;
    downloading(manifest.version.clone());
    let folder = tempfile::Builder::new()
        .prefix("even-vastleggen-")
        .tempdir()?;
    let mut file = fs::File::create_new(folder.path().join("update.bin"))?;
    let mut body = get(&asset.url, 300)?;
    transfer(
        body.as_reader(),
        &mut file,
        &signature,
        &manifest.version,
        &public,
    )?;
    file.sync_all()?;
    Ok(Some(Pending {
        version: manifest.version,
        folder,
        signature,
    }))
}

impl Pending {
    pub fn install(&self, app: &Path) -> Result<()> {
        ensure!(
            cfg!(feature = "official"),
            "Installeer updates vanuit de officiële app."
        );
        let path = self.folder.path().join("update.bin");
        let mut file = fs::File::open(&path)?;
        transfer(
            &mut file,
            std::io::sink(),
            &self.signature,
            &self.version,
            &key()?,
        )?;
        #[cfg(target_os = "macos")]
        {
            use std::io::Seek;
            file.rewind()?;
            mac::install(file, app, &self.version)
        }
        #[cfg(windows)]
        {
            let _ = app;
            let installer = self.folder.path().join("Even-vastleggen-setup.exe");
            drop(file);
            fs::rename(&path, &installer)?;
            std::process::Command::new(installer)
                .args(["/P", "/UPDATE", "/R"])
                .spawn()?;
            Ok(())
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::{ffi::CString, os::unix::ffi::OsStrExt, process::Command};
    const APP: &str = "Even vastleggen.app";

    fn unpack(input: impl Read, into: &Path) -> Result<()> {
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(input));
        let mut size = 0u64;
        for item in archive.entries()? {
            let mut item = item?;
            let path = item.path()?;
            let kind = item.header().entry_type();
            ensure!(
                path.starts_with(APP) && (kind.is_dir() || kind.is_file()),
                "Ongeldig updatearchief."
            );
            size = size.saturating_add(item.size());
            ensure!(
                size <= 512 * 1024 * 1024 && item.unpack_in(into)?,
                "Ongeldig updatearchief."
            );
        }
        Ok(())
    }

    pub(super) fn install(file: fs::File, app: &Path, version: &str) -> Result<()> {
        ensure!(
            app.extension().is_some_and(|s| s == "app"),
            "Start de geïnstalleerde Mac-app."
        );
        let parent = app.parent().context("App-map ontbreekt")?;
        let temp = tempfile::Builder::new().prefix(".even-update-").tempdir_in(parent)
            .context("Kan de app hier niet bijwerken. Verplaats haar naar Programma’s en probeer het opnieuw.")?;
        unpack(file, temp.path())?;
        let next = temp.path().join(APP);
        let requirement = r#"=identifier "nl.jornboerema.vastleggen" and anchor apple generic and certificate leaf[subject.OU] = "V3BNY54367" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#;
        ensure!(
            Command::new("/usr/bin/codesign")
                .args(["--verify", "--strict", "--deep", "-R", requirement])
                .arg(&next)
                .status()?
                .success(),
            "Onjuiste Apple-handtekening."
        );
        let output = Command::new("/usr/bin/plutil")
            .args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-"])
            .arg(next.join("Contents/Info.plist"))
            .output()?;
        ensure!(
            output.status.success()
                && String::from_utf8(output.stdout)?.trim() == version
                && next.join("Contents/MacOS/even-vastleggen").is_file(),
            "Onjuiste versie van de app."
        );
        swap(&next, app)
    }

    // One filesystem operation. If it fails the original bundle stays intact.
    fn swap(next: &Path, current: &Path) -> Result<()> {
        let next = CString::new(next.as_os_str().as_bytes())?;
        let current = CString::new(current.as_os_str().as_bytes())?;
        if unsafe { libc::renamex_np(next.as_ptr(), current.as_ptr(), libc::RENAME_SWAP) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    #[test]
    fn swap_preserves_the_old_bundle_on_failure() {
        let folder = tempfile::tempdir().unwrap();
        let old = folder.path().join(APP);
        let next = folder.path().join("candidate.app");
        fs::create_dir(&old).unwrap();
        fs::write(old.join("version"), "1").unwrap();
        assert!(swap(&next, &old).is_err());
        assert_eq!(fs::read_to_string(old.join("version")).unwrap(), "1");
        fs::create_dir(&next).unwrap();
        fs::write(next.join("version"), "2").unwrap();
        swap(&next, &old).unwrap();
        assert_eq!(fs::read_to_string(old.join("version")).unwrap(), "2");
        assert_eq!(fs::read_to_string(next.join("version")).unwrap(), "1");
    }
}

use crate::{flow::Flow, Controller, Editor, Event, Services};
use gpui::{App, AsyncApp};

pub fn watch(tx: async_channel::Sender<Event>, cx: &App) {
    if !cfg!(feature = "official") {
        return;
    }
    let timer = cx.background_executor().clone();
    cx.background_executor()
        .spawn(async move {
            timer.timer(Duration::from_secs(10)).await;
            while tx.send(Event::Check).await.is_ok() {
                timer.timer(Duration::from_secs(6 * 3600)).await;
            }
        })
        .detach();
}

impl Controller {
    pub fn status(&self, status: Status, cx: &AsyncApp) -> Result<()> {
        cx.update_global::<Services, _>(|service, _| {
            service.update = status;
            self.tray
                .menu(&service.prefs, &self.dir.join("history"), &service.update)
        })
    }

    pub fn start_check(&mut self, manual: bool, cx: &mut AsyncApp) -> Result<()> {
        let busy = cx.update(|cx| cx.global::<Services>().update.busy());
        self.manual_check |= manual;
        if busy || self.pending.is_some() {
            return Ok(());
        }
        self.status(Status::Checking, cx)?;
        let tx = self.tx.clone();
        cx.background_executor()
            .spawn(async move {
                let result = check(|version| {
                    let _ = tx.try_send(Event::Downloading(version));
                });
                let _ = tx.try_send(Event::Checked(result));
            })
            .detach();
        Ok(())
    }

    pub async fn install_update(&mut self, cx: &mut AsyncApp) -> Result<()> {
        let busy = !matches!(self.flow, Flow::Idle)
            || cx.update(|cx| {
                cx.windows().iter().any(|h| {
                    h.downcast::<Editor>().is_some()
                        || h.downcast::<crate::preview::Preview>().is_some()
                        || h.downcast::<crate::gallery::Gallery>()
                            .is_some_and(|handle| handle.read(cx).is_ok_and(|gallery| gallery.busy))
                })
            });
        let tr = cx.update(|cx| cx.global::<Services>().prefs.tr());
        ensure!(
            !busy,
            "{}",
            tr(
                "Rond je opname af en sluit de editor voordat je de app bijwerkt.",
                "Finish your capture and close all editors before updating."
            )
        );
        let app = cx.update(|cx| cx.app_path())?;
        let (done, drained) = async_channel::bounded(1);
        let writer = cx
            .update(|cx| cx.global::<Services>().history.clone())
            .context("Geen geschiedenis beschikbaar")?;
        writer.send(crate::History::Flush(done)).await?;
        drained.recv().await?;
        self.status(Status::Installing, cx)?;
        let pending = self.pending.take().context("Geen update beschikbaar")?;
        let result = cx
            .background_executor()
            .spawn(async move {
                let result = pending.install(&app);
                #[cfg(windows)]
                if result.is_ok() {
                    pending.folder.keep();
                }
                result
            })
            .await;
        if let Err(error) = result {
            self.status(Status::Failed, cx)?;
            return Err(error);
        }
        #[cfg(target_os = "macos")]
        cx.update(|cx| cx.restart());
        #[cfg(windows)]
        cx.update(|cx| cx.quit());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_newer_stable_version_is_eligible() {
        assert!(newer("0.3.0", "0.2.6").unwrap());
        assert!(!newer("0.3.0", "0.3.0").unwrap());
        assert!(!newer("0.2.11", "0.3.0").unwrap());
        assert!(newer("0.3.0-beta.1", "0.2.6").is_err());
        assert!(newer("foo", "0.2.6").is_err());
        assert!(key().is_ok());
    }
    #[test]
    #[ignore = "Contacts the production update feed"]
    fn check_live_feed() -> Result<()> {
        let pending = check(|version| println!("Downloading {version}"))?;
        if let Some(update) = pending {
            println!("Verified {}", update.version);
        }
        Ok(())
    }

    #[test]
    #[ignore = "Checks the signed release files supplied by CI"]
    fn verify_release() -> Result<()> {
        let dir = std::path::PathBuf::from(std::env::var("EVEN_RELEASE_DIR")?);
        let data = fs::read(dir.join("latest.json"))?;
        let manifest: Manifest = serde_json::from_slice(&data)?;
        assert_eq!(manifest.version, VERSION);
        let public = key()?;
        let sig = fs::read_to_string(dir.join("latest.json.sig"))?;
        verify_manifest(&data, &sig, &manifest, &public)?;
        let mut broken = data.clone();
        broken[0] ^= 1;
        assert!(verify_manifest(&broken, &sig, &manifest, &public).is_err());
        for platform in ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"] {
            let asset = &manifest.platforms[platform];
            let path = dir.join(asset.url.rsplit('/').next().unwrap());
            let signature = Signature::decode(&decode(&asset.signature)?)?;
            transfer(
                fs::File::open(&path)?,
                std::io::sink(),
                &signature,
                &manifest.version,
                &public,
            )?;
            assert!(transfer(
                &b"tampered"[..],
                std::io::sink(),
                &signature,
                &manifest.version,
                &public
            )
            .is_err());
            assert!(check_version(&signature, "999.0.0").is_err());
            #[cfg(target_os = "macos")]
            if platform.starts_with("darwin-") {
                // Rehearse the same extraction, Developer ID checks and swap
                // used by the app. Never touch an installed copy in tests.
                let folder = tempfile::tempdir()?;
                let old = folder.path().join("Even vastleggen.app");
                fs::create_dir(&old)?;
                fs::write(old.join("previous"), b"0.2.6")?;
                mac::install(fs::File::open(&path)?, &old, &manifest.version)?;
                assert!(!old.join("previous").exists());
                assert!(old.join("Contents/MacOS/even-vastleggen").is_file());
                let arch = if platform == "darwin-aarch64" {
                    "arm64"
                } else {
                    "x86_64"
                };
                assert!(std::process::Command::new("/usr/bin/lipo")
                    .arg(old.join("Contents/MacOS/even-vastleggen"))
                    .args(["-verify_arch", arch])
                    .status()?
                    .success());
            }
        }
        Ok(())
    }
}
