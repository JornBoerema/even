//! An open vault in this app opens the Even browser extension too (the crypto
//! and the reasoning are in packages/vault-core/src/bridge.ts).
//!
//! The path a question travels:
//!
//!   extension → browser → this executable, started as a helper → socket → this app → window
//!
//! - The browser starts the helper named in a manifest this app writes into the
//!   browser's own folder; it only does so for the extensions listed there, and
//!   tells the helper which one is asking.
//! - The helper is this same executable (`run_as_helper_if_asked`): started with
//!   an extension's address as its argument it never opens a window. It checks
//!   that what started it really is a browser (its code signature), then passes
//!   the one question on and the one answer back.
//! - The app listens on a socket only this user can reach, and only answers a
//!   process that is this very executable.
//! - The window decides (is it switched on, is the vault open, is it the same
//!   person) and seals the keys for the extension. Nothing that passes through
//!   here can be read here: it is sealed between the window and the extension.
//!
//! macOS only for now.

use serde_json::Value;

/// The name browsers know the helper by.
#[cfg(target_os = "macos")]
const HOST_NAME: &str = "nl.jornboerema.even.vault";

/// The extensions that may ask. Keep in step with packages/auth/src/extension.ts.
#[cfg(target_os = "macos")]
const EXTENSION_IDS: &[&str] = &["beadehgmibbaoajfcjgdppgomdojdlki"];

#[cfg(target_os = "macos")]
pub use mac::{run_as_helper_if_asked, start, VaultBridge};

#[cfg(not(target_os = "macos"))]
#[derive(Default)]
pub struct VaultBridge;
#[cfg(not(target_os = "macos"))]
pub fn run_as_helper_if_asked() {}
#[cfg(not(target_os = "macos"))]
pub fn start(_app: &tauri::AppHandle) {}

/// The window switches passing the vault on, or off: the manifests come and go with it.
#[tauri::command]
pub fn vault_bridge_set(bridge: tauri::State<VaultBridge>, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return bridge.set(enabled).map_err(|error| error.to_string());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (bridge, enabled);
        Ok(())
    }
}

/// The window's answer to a question it was handed (`vault-bridge-request`).
#[tauri::command]
pub fn vault_bridge_reply(bridge: tauri::State<VaultBridge>, id: u64, answer: Value) {
    #[cfg(target_os = "macos")]
    bridge.reply(id, answer);
    #[cfg(not(target_os = "macos"))]
    let _ = (bridge, id, answer);
}

#[cfg(target_os = "macos")]
mod mac {
    use std::collections::HashMap;
    use std::io::{self, BufRead, BufReader, Read, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::io::AsRawFd;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc::{self, Sender};
    use std::sync::Mutex;
    use std::time::Duration;
    use std::{env, fs, thread};

    use serde_json::{json, Value};
    use tauri::{AppHandle, Emitter, Manager};

    use super::{EXTENSION_IDS, HOST_NAME};

    /// A question or an answer is small: two public keys and a few sealed vault keys.
    const MAX_MESSAGE: u64 = 64 * 1024;
    /// How long the window gets to answer (it asks the API first).
    const ANSWER_WAIT: Duration = Duration::from_secs(10);

    /// Who signs the browsers that may start the helper: the team in their code signature.
    const BROWSER_TEAMS: &[&str] = &[
        "EQHXZ8M8AV", // Google: Chrome
        "S6N382Y83G", // The Browser Company: Arc, Dia
        "KL8N8XSYF4", // Brave
        "UBF8T346G9", // Microsoft: Edge
    ];

    /// Where each browser looks for helpers, under ~/Library/Application Support.
    const BROWSER_FOLDERS: &[&str] = &[
        "Google/Chrome",
        "Google/Chrome Beta",
        "Arc/User Data",
        "Dia/User Data",
        "BraveSoftware/Brave-Browser",
        "Microsoft Edge",
    ];

    fn unreachable() -> Value {
        json!({ "open": false, "reason": "unreachable" })
    }

    fn support_folder() -> Option<PathBuf> {
        Some(PathBuf::from(env::var_os("HOME")?).join("Library/Application Support"))
    }

    /// The same for the app and for the helper, which runs without Tauri.
    fn socket_path() -> Option<PathBuf> {
        // While developing, a test can point both at a socket of its own.
        #[cfg(debug_assertions)]
        if let Some(path) = env::var_os("EVEN_BRIDGE_SOCKET") {
            return Some(PathBuf::from(path));
        }
        Some(support_folder()?.join("nl.jornboerema.even/bridge.sock"))
    }

    fn origin_of(id: &str) -> String {
        format!("chrome-extension://{id}/")
    }

    fn allowed_origin(origin: &str) -> bool {
        EXTENSION_IDS.iter().any(|id| origin_of(id) == origin)
    }

    // ── How a browser and its helper talk: a length, then JSON ──────────────

    fn read_native(reader: &mut impl Read) -> io::Result<Value> {
        let mut length = [0u8; 4];
        reader.read_exact(&mut length)?;
        let length = u64::from(u32::from_le_bytes(length));
        if length > MAX_MESSAGE {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "too long"));
        }
        let mut body = vec![0u8; length as usize];
        reader.read_exact(&mut body)?;
        serde_json::from_slice(&body).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
    }

    fn write_native(writer: &mut impl Write, value: &Value) -> io::Result<()> {
        let body = serde_json::to_vec(value)?;
        writer.write_all(&(body.len() as u32).to_le_bytes())?;
        writer.write_all(&body)?;
        writer.flush()
    }

    /// One line of JSON, as the helper and the app talk over the socket.
    fn read_line(stream: &UnixStream) -> io::Result<Value> {
        let mut line = String::new();
        BufReader::new(stream.take(MAX_MESSAGE + 1)).read_line(&mut line)?;
        if line.len() as u64 > MAX_MESSAGE || !line.ends_with('\n') {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "not one line"));
        }
        serde_json::from_str(&line).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
    }

    fn write_line(mut stream: &UnixStream, value: &Value) -> io::Result<()> {
        let mut line = serde_json::to_vec(value)?;
        line.push(b'\n');
        stream.write_all(&line)?;
        stream.flush()
    }

    // ── The helper ───────────────────────────────────────────────────────────

    /// Called first thing when the executable starts. A browser starts it with the
    /// asking extension's address as an argument: then this answers that one
    /// question and ends, without ever becoming the app.
    pub fn run_as_helper_if_asked() {
        let Some(origin) = env::args().skip(1).find(|argument| argument.starts_with("chrome-extension://")) else {
            return;
        };
        let answer = help(&origin).unwrap_or_else(|_| unreachable());
        let _ = write_native(&mut io::stdout().lock(), &answer);
        std::process::exit(0);
    }

    fn help(origin: &str) -> io::Result<Value> {
        let request = read_native(&mut io::stdin().lock())?;
        if !allowed_origin(origin) || !started_by_a_browser() {
            return Ok(unreachable());
        }
        let path = socket_path().ok_or(io::ErrorKind::NotFound)?;
        // No app running, or not listening: nothing to pass on.
        let stream = UnixStream::connect(path)?;
        stream.set_read_timeout(Some(ANSWER_WAIT + Duration::from_secs(2)))?;
        stream.set_write_timeout(Some(Duration::from_secs(5)))?;
        write_line(&stream, &json!({ "origin": origin, "request": request }))?;
        read_line(&stream)
    }

    /// Anyone can start this executable with an extension's address as argument.
    /// Only a browser's word that the extension is the one asking counts.
    fn started_by_a_browser() -> bool {
        // While developing, the browser under test carries no signature.
        if cfg!(debug_assertions) {
            return true;
        }
        signed_by_a_browser(unsafe { libc::getppid() })
    }

    /// Whether the running process is a browser signed by one of the known teams.
    /// Asked of the system's own `codesign`, which checks the process itself.
    fn signed_by_a_browser(pid: libc::pid_t) -> bool {
        let teams: Vec<String> = BROWSER_TEAMS.iter().map(|team| format!("certificate leaf[subject.OU] = \"{team}\"")).collect();
        let requirement = format!("=anchor apple generic and ({})", teams.join(" or "));
        Command::new("/usr/bin/codesign")
            .args(["--verify", "-R", &requirement, &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    // ── The app ──────────────────────────────────────────────────────────────

    /// Whether passing the vault on is switched on, and the questions the window
    /// is still answering.
    #[derive(Default)]
    pub struct VaultBridge {
        enabled: AtomicBool,
        next: AtomicU64,
        waiting: Mutex<HashMap<u64, Sender<Value>>>,
    }

    impl VaultBridge {
        pub fn set(&self, enabled: bool) -> io::Result<()> {
            self.enabled.store(enabled, Ordering::SeqCst);
            let exe = env::current_exe()?;
            match support_folder() {
                Some(folder) if enabled => write_manifests(&folder, &exe),
                Some(folder) => remove_manifests(&folder),
                None => Ok(()),
            }
        }

        pub fn reply(&self, id: u64, answer: Value) {
            if let Some(sender) = self.waiting.lock().unwrap().remove(&id) {
                let _ = sender.send(answer);
            }
        }

        /// Hands a question to `ask` (the window) and waits for its answer.
        fn answer(&self, request: Value, ask: &dyn Fn(u64, Value)) -> Value {
            if !self.enabled.load(Ordering::SeqCst) {
                return json!({ "open": false, "reason": "off" });
            }
            let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
            let (sender, receiver) = mpsc::channel();
            self.waiting.lock().unwrap().insert(id, sender);
            ask(id, request);
            let answer = receiver.recv_timeout(ANSWER_WAIT).unwrap_or_else(|_| unreachable());
            self.waiting.lock().unwrap().remove(&id);
            answer
        }
    }

    /// Starts listening for the helper. Does nothing more until the window switches it on.
    pub fn start(app: &AppHandle) {
        let Some(path) = socket_path() else { return };
        let listener = match listen(&path) {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("The browser extension can't reach Even: {error}");
                return;
            }
        };
        let app = app.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let app = app.clone();
                thread::spawn(move || {
                    let bridge = app.state::<VaultBridge>();
                    serve(&stream, &bridge, &|id, request| {
                        let _ = app.emit("vault-bridge-request", json!({ "id": id, "request": request }));
                    });
                });
            }
        });
    }

    /// A socket in the app's own folder, for this user alone.
    fn listen(path: &Path) -> io::Result<UnixListener> {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        // One left behind by an earlier run.
        let _ = fs::remove_file(path);
        let listener = UnixListener::bind(path)?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        Ok(listener)
    }

    fn serve(stream: &UnixStream, bridge: &VaultBridge, ask: &dyn Fn(u64, Value)) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
        let answer = match read_line(stream) {
            Ok(message) if is_this_app(stream) && message["origin"].as_str().is_some_and(allowed_origin) => {
                bridge.answer(message["request"].clone(), ask)
            }
            _ => unreachable(),
        };
        let _ = write_line(stream, &answer);
    }

    /// Whether the process on the other end is this very executable: the helper.
    /// Any program of this user can open the socket; only this one is answered.
    fn is_this_app(stream: &UnixStream) -> bool {
        let Some(peer) = peer_path(stream) else { return false };
        let Ok(own) = env::current_exe().and_then(fs::canonicalize) else { return false };
        fs::canonicalize(peer).is_ok_and(|peer| peer == own)
    }

    fn peer_path(stream: &UnixStream) -> Option<PathBuf> {
        let mut pid: libc::pid_t = 0;
        let mut size = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
        let found = unsafe {
            libc::getsockopt(stream.as_raw_fd(), libc::SOL_LOCAL, libc::LOCAL_PEERPID, (&mut pid as *mut libc::pid_t).cast(), &mut size)
        };
        if found != 0 || pid <= 0 {
            return None;
        }
        let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let length = unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
        if length <= 0 {
            return None;
        }
        buffer.truncate(length as usize);
        Some(PathBuf::from(String::from_utf8(buffer).ok()?))
    }

    // ── Telling the browsers about the helper ────────────────────────────────

    fn manifest(exe: &Path) -> Value {
        json!({
            "name": HOST_NAME,
            "description": "Even: opens the browser extension's vault along with the app's.",
            "path": exe,
            "type": "stdio",
            "allowed_origins": EXTENSION_IDS.iter().map(|id| origin_of(id)).collect::<Vec<_>>(),
        })
    }

    fn manifest_file(folder: &Path, browser: &str) -> PathBuf {
        folder.join(browser).join("NativeMessagingHosts").join(format!("{HOST_NAME}.json"))
    }

    /// Only for browsers that are there: no folders are made for ones that aren't.
    fn write_manifests(folder: &Path, exe: &Path) -> io::Result<()> {
        let text = serde_json::to_vec_pretty(&manifest(exe))?;
        for browser in BROWSER_FOLDERS {
            if !folder.join(browser).is_dir() {
                continue;
            }
            let file = manifest_file(folder, browser);
            if let Some(parent) = file.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(file, &text)?;
        }
        Ok(())
    }

    fn remove_manifests(folder: &Path) -> io::Result<()> {
        for browser in BROWSER_FOLDERS {
            match fs::remove_file(manifest_file(folder, browser)) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn scratch(name: &str) -> PathBuf {
            let folder = env::temp_dir().join(format!("even-bridge-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&folder);
            fs::create_dir_all(&folder).unwrap();
            folder
        }

        #[test]
        fn native_messages_round_trip_and_long_ones_are_refused() {
            let mut wire = Vec::new();
            write_native(&mut wire, &json!({ "type": "status" })).unwrap();
            assert_eq!(read_native(&mut wire.as_slice()).unwrap(), json!({ "type": "status" }));
            let mut long = ((MAX_MESSAGE + 1) as u32).to_le_bytes().to_vec();
            long.extend(vec![b' '; 8]);
            assert!(read_native(&mut long.as_slice()).is_err());
        }

        #[test]
        fn only_listed_extensions_are_heard() {
            assert!(allowed_origin("chrome-extension://beadehgmibbaoajfcjgdppgomdojdlki/"));
            assert!(!allowed_origin("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"));
            assert!(!allowed_origin("chrome-extension://beadehgmibbaoajfcjgdppgomdojdlki.evil/"));
        }

        #[test]
        fn manifests_go_to_browsers_that_are_there_and_come_away_again() {
            let folder = scratch("manifests");
            fs::create_dir_all(folder.join("Google/Chrome")).unwrap();
            write_manifests(&folder, Path::new("/Applications/Even.app/Contents/MacOS/Even")).unwrap();
            let file = manifest_file(&folder, "Google/Chrome");
            let written: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
            assert_eq!(written["name"], HOST_NAME);
            assert_eq!(written["path"], "/Applications/Even.app/Contents/MacOS/Even");
            assert_eq!(written["allowed_origins"], json!(["chrome-extension://beadehgmibbaoajfcjgdppgomdojdlki/"]));
            assert!(!folder.join("Microsoft Edge").exists());
            remove_manifests(&folder).unwrap();
            assert!(!file.exists());
            let _ = fs::remove_dir_all(folder);
        }

        /// The app's side end to end, with this test as both the helper and the window.
        #[test]
        fn a_question_reaches_the_window_only_when_switched_on() {
            let path = scratch("socket").join("bridge.sock");
            let listener = listen(&path).unwrap();
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
            let bridge = std::sync::Arc::new(VaultBridge::default());
            let serving = bridge.clone();
            thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let bridge = serving.clone();
                    // The "window": answers at once with what it was asked.
                    thread::spawn(move || serve(&stream, &bridge, &|id, request| bridge.reply(id, json!({ "open": true, "asked": request }))));
                }
            });
            let ask = |origin: &str| {
                let stream = UnixStream::connect(&path).unwrap();
                write_line(&stream, &json!({ "origin": origin, "request": { "type": "status" } })).unwrap();
                read_line(&stream).unwrap()
            };
            let ours = "chrome-extension://beadehgmibbaoajfcjgdppgomdojdlki/";
            assert_eq!(ask(ours), json!({ "open": false, "reason": "off" }));
            bridge.enabled.store(true, Ordering::SeqCst);
            assert_eq!(ask(ours), json!({ "open": true, "asked": { "type": "status" } }));
            assert_eq!(ask("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"), unreachable());
            let _ = fs::remove_dir_all(path.parent().unwrap());
        }

        #[test]
        fn another_program_on_the_socket_is_not_answered() {
            let path = scratch("stranger").join("bridge.sock");
            let listener = listen(&path).unwrap();
            let bridge = std::sync::Arc::new(VaultBridge::default());
            bridge.enabled.store(true, Ordering::SeqCst);
            thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    serve(&stream, &bridge, &|id, _| bridge.reply(id, json!({ "open": true })));
                }
            });
            // The system's own `nc`: a program that is not this executable.
            let mut child = Command::new("/usr/bin/nc").arg("-U").arg(&path).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
            let question = "{\"origin\":\"chrome-extension://beadehgmibbaoajfcjgdppgomdojdlki/\",\"request\":{\"type\":\"status\"}}\n";
            child.stdin.take().unwrap().write_all(question.as_bytes()).unwrap();
            let mut answer = String::new();
            BufReader::new(child.stdout.take().unwrap()).read_line(&mut answer).unwrap();
            let _ = child.kill();
            assert_eq!(serde_json::from_str::<Value>(&answer).unwrap(), unreachable());
            let _ = fs::remove_dir_all(path.parent().unwrap());
        }

        /// Needs Chrome running; says so and passes when it isn't.
        #[test]
        fn a_running_chrome_counts_as_a_browser_and_this_test_does_not() {
            assert!(!signed_by_a_browser(std::process::id() as libc::pid_t));
            let found = Command::new("/usr/bin/pgrep").args(["-x", "Google Chrome"]).output().unwrap();
            let Some(pid) = String::from_utf8_lossy(&found.stdout).lines().next().and_then(|line| line.trim().parse().ok()) else {
                eprintln!("Chrome isn't running: its signature was not checked.");
                return;
            };
            let started = std::time::Instant::now();
            assert!(signed_by_a_browser(pid));
            eprintln!("Chrome's signature checked in {:?}", started.elapsed());
        }
    }
}
