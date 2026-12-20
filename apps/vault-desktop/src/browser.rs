//! The Even browser extension shows what this app's open vault holds. It has
//! no lock and no sign-in of its own, and never talks to the API: it asks
//! this app, and locks when this app does. What they say to each other, and
//! how it is sealed, is in core/src/browser.rs.
//!
//! The path a question travels:
//!
//!   extension → browser → this executable, started as a helper → socket → this app → window
//!
//! - The browser starts the helper named in a manifest this app writes into
//!   the browser's own folder; it only does so for the extensions listed
//!   there, and tells the helper which one is asking.
//! - The helper is this same executable (`run_as_helper_if_asked`): started
//!   with an extension's address as its argument it never opens a window. It
//!   checks that what started it really is a browser (its code signature),
//!   then passes the one question on and the one answer back.
//! - The app listens on a socket only this user can reach, and only answers
//!   a process that is this very executable.
//! - The window decides (is the vault open, whose is it) and answers. What
//!   holds anything of the vault is sealed between the window and the
//!   extension: nothing that passes through here can be read here.
//!
//! macOS only for now.

use std::sync::mpsc::Sender;

use even_vault_core::browser::{seal_answer, VERSION};
use even_vault_core::bytes::Key;
use serde::Serialize;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use crate::prefs;

/// The name browsers know the helper by (apps/extension/src/lib/app.ts).
#[cfg(target_os = "macos")]
const HOST_NAME: &str = "nl.jornboerema.inloggen";

/// Only these builds may use the local helper. Neither needs API access.
#[cfg(target_os = "macos")]
const EXTENSION_IDS: &[&str] = &[
    "beadehgmibbaoajfcjgdppgomdojdlki", // Downloadable zip
    "gfaebnkdaidppphcafhejaajninehmkl", // Chrome Web Store
];

/// Under this much goes in one answer: a browser takes no more than 1 MB from a helper.
pub const PAGE_BYTES: usize = 400_000;

/// A question from the extension, waiting for the window's answer.
pub struct Question {
    request: Value,
    reply: Sender<Value>,
}

impl Question {
    pub fn request(&self) -> &Value {
        &self.request
    }

    pub fn answer(self, answer: Value) {
        let _ = self.reply.send(answer);
    }

    /// For an answer that holds something of the vault: sealed with the conversation's key.
    pub fn sealed(self, key: Key) -> Reply {
        Reply { question: self, key }
    }
}

/// An answer still to come, sealed for the extension when it does.
pub struct Reply {
    question: Question,
    key: Key,
}

impl Reply {
    /// `about`: how the vault is, readable on the way. `body`: sealed.
    pub fn send(self, mut about: Value, body: &impl Serialize) {
        // What is sealed holds passwords: the copy made for it is wiped.
        let Ok(plain) = serde_json::to_vec(body).map(Zeroizing::new) else {
            return;
        };
        about["box"] = Value::String(seal_answer(&self.key, &plain));
        self.question.answer(about);
    }

    /// Nothing of the vault to send after all: only how it is.
    pub fn refuse(self, about: Value) {
        self.question.answer(about);
    }
}

/// How the vault is, as every answer says it.
pub fn about(state: &str) -> Value {
    json!({ "v": VERSION, "state": state })
}

/// Whether the extension may ask at all: on, unless switched off under Settings.
pub fn enabled() -> bool {
    prefs::get("browser").as_deref() != Some("off")
}

/// Switches the extension's way in on or off. Off takes the helper away from the browsers too.
pub fn set_enabled(enabled: bool) {
    prefs::set("browser", if enabled { "on" } else { "off" });
    #[cfg(target_os = "macos")]
    mac::tell_browsers(enabled);
}

#[cfg(target_os = "macos")]
pub use mac::{run_as_helper_if_asked, start};

#[cfg(not(target_os = "macos"))]
pub fn run_as_helper_if_asked() {}

#[cfg(not(target_os = "macos"))]
pub fn start() -> Option<futures::channel::mpsc::UnboundedReceiver<Question>> {
    None
}

#[cfg(target_os = "macos")]
mod mac {
    use std::io::{self, BufRead, BufReader, Read, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::io::AsRawFd;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    use std::time::Duration;
    use std::{env, fs, thread};

    use futures::channel::mpsc::{unbounded, UnboundedReceiver, UnboundedSender};
    use serde_json::{json, Value};

    use super::{about, enabled, Question, EXTENSION_IDS, HOST_NAME};
    use crate::prefs;

    /// The most a question or an answer may be: what a browser takes from a helper.
    const MAX_MESSAGE: u64 = 1024 * 1024;
    /// How long the window gets to answer (it may ask the API first).
    const ANSWER_WAIT: Duration = Duration::from_secs(12);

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
        about("unreachable")
    }

    fn support_folder() -> Option<PathBuf> {
        Some(PathBuf::from(env::var_os("HOME")?).join("Library/Application Support"))
    }

    /// The same for the app and for the helper: in the app's own folder.
    fn socket_path() -> Option<PathBuf> {
        // While developing, a test can point both at a socket of its own.
        #[cfg(debug_assertions)]
        if let Some(path) = env::var_os("EVEN_BROWSER_SOCKET") {
            return Some(PathBuf::from(path));
        }
        Some(prefs::data_dir()?.join("browser.sock"))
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
        if body.len() as u64 > MAX_MESSAGE {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "too long"));
        }
        writer.write_all(&(body.len() as u32).to_le_bytes())?;
        writer.write_all(&body)?;
        writer.flush()
    }

    /// One line of JSON, as the helper and the app talk over the socket.
    fn read_line(stream: &UnixStream) -> io::Result<Value> {
        let mut line = String::new();
        BufReader::new(stream.take(MAX_MESSAGE + 1024)).read_line(&mut line)?;
        if !line.ends_with('\n') {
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

    /// Called first thing when the executable starts. A browser starts it with
    /// the asking extension's address as an argument: then this answers that
    /// one question and ends, without ever becoming the app.
    pub fn run_as_helper_if_asked() {
        let Some(origin) = env::args()
            .skip(1)
            .find(|argument| argument.starts_with("chrome-extension://"))
        else {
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
        let Ok(stream) = UnixStream::connect(path) else {
            // No app running. Asked to show it: start it, and say it isn't there yet.
            if request["type"] == "show" {
                start_the_app();
            }
            return Ok(unreachable());
        };
        stream.set_read_timeout(Some(ANSWER_WAIT + Duration::from_secs(2)))?;
        stream.set_write_timeout(Some(Duration::from_secs(5)))?;
        write_line(&stream, &json!({ "origin": origin, "request": request }))?;
        read_line(&stream)
    }

    /// Starts this app as the person would: through its bundle, so it is not
    /// the browser's child. A bare executable (a build for developing) is
    /// started as it is.
    fn start_the_app() {
        let Ok(exe) = env::current_exe() else { return };
        let bundle = exe
            .ancestors()
            .find(|folder| folder.extension().is_some_and(|extension| extension == "app"));
        let mut command = match bundle {
            Some(bundle) => {
                let mut command = Command::new("/usr/bin/open");
                command.arg(bundle);
                command
            }
            None => Command::new(exe),
        };
        let _ = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }

    /// Anyone can start this executable with an extension's address as
    /// argument. Only a browser's word that the extension is the one asking
    /// counts.
    fn started_by_a_browser() -> bool {
        // While developing, the browser under test carries no signature.
        if cfg!(debug_assertions) {
            return true;
        }
        // SAFETY: takes no arguments and cannot fail.
        signed_by_a_browser(unsafe { libc::getppid() })
    }

    /// Whether the running process is a browser signed by one of the known
    /// teams. Asked of the system's own `codesign`, which checks the process itself.
    fn signed_by_a_browser(pid: libc::pid_t) -> bool {
        let teams: Vec<String> = BROWSER_TEAMS
            .iter()
            .map(|team| format!("certificate leaf[subject.OU] = \"{team}\""))
            .collect();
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

    /// Starts listening for the helper and tells the browsers where it is.
    /// The questions come out of what this gives back, for the window to answer.
    pub fn start() -> Option<UnboundedReceiver<Question>> {
        // A test's own socket is no business of the browsers.
        if !(cfg!(debug_assertions) && env::var_os("EVEN_BROWSER_SOCKET").is_some()) {
            tell_browsers(enabled());
        }
        let path = socket_path()?;
        let listener = match listen(&path) {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("The browser extension can't reach Even inloggen: {error}");
                return None;
            }
        };
        let (questions, asked) = unbounded();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let questions = questions.clone();
                thread::spawn(move || serve(&stream, &questions));
            }
        });
        Some(asked)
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

    fn serve(stream: &UnixStream, questions: &UnboundedSender<Question>) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
        let answer = match read_line(stream) {
            Ok(message) if is_this_app(stream) && message["origin"].as_str().is_some_and(allowed_origin) => {
                ask(message["request"].clone(), questions)
            }
            _ => unreachable(),
        };
        let _ = write_line(stream, &answer);
    }

    /// Hands a question to the window and waits for its answer.
    fn ask(request: Value, questions: &UnboundedSender<Question>) -> Value {
        let (reply, answer) = mpsc::channel();
        if questions.unbounded_send(Question { request, reply }).is_err() {
            return unreachable();
        }
        // A window that drops the question, or takes too long, is as good as not there.
        answer.recv_timeout(ANSWER_WAIT).unwrap_or_else(|_| unreachable())
    }

    /// Whether the process on the other end is this very executable: the
    /// helper. Any program of this user can open the socket; only this one is
    /// answered.
    fn is_this_app(stream: &UnixStream) -> bool {
        let Some(peer) = peer_path(stream) else { return false };
        let Ok(own) = env::current_exe().and_then(fs::canonicalize) else {
            return false;
        };
        fs::canonicalize(peer).is_ok_and(|peer| peer == own)
    }

    fn peer_path(stream: &UnixStream) -> Option<PathBuf> {
        let mut pid: libc::pid_t = 0;
        let mut size = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
        // SAFETY: `pid` and `size` are valid for the call, and `size` says how big `pid` is.
        let found = unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_LOCAL,
                libc::LOCAL_PEERPID,
                (&mut pid as *mut libc::pid_t).cast(),
                &mut size,
            )
        };
        if found != 0 || pid <= 0 {
            return None;
        }
        let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // SAFETY: the buffer is as long as the call is told.
        let length = unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
        if length <= 0 {
            return None;
        }
        buffer.truncate(length as usize);
        Some(PathBuf::from(String::from_utf8(buffer).ok()?))
    }

    // ── Telling the browsers about the helper ────────────────────────────────

    /// Writes the helper's manifest for the browsers that are there, or takes it away.
    pub fn tell_browsers(enabled: bool) {
        let (Some(folder), Ok(exe)) = (support_folder(), env::current_exe()) else {
            return;
        };
        let done = if enabled {
            write_manifests(&folder, &exe)
        } else {
            remove_manifests(&folder)
        };
        if let Err(error) = done {
            eprintln!("The browsers could not be told about Even inloggen: {error}");
        }
    }

    fn manifest(exe: &Path) -> Value {
        json!({
            "name": HOST_NAME,
            "description": "Even inloggen: shows the open vault in the browser extension.",
            "path": exe,
            "type": "stdio",
            "allowed_origins": EXTENSION_IDS.iter().map(|id| origin_of(id)).collect::<Vec<_>>(),
        })
    }

    fn manifest_file(folder: &Path, browser: &str) -> PathBuf {
        folder
            .join(browser)
            .join("NativeMessagingHosts")
            .join(format!("{HOST_NAME}.json"))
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
        use futures::StreamExt as _;

        // Not `super::*`: this file's own names are few, and said here.
        use super::{
            about, allowed_origin, listen, manifest_file, read_line, read_native, remove_manifests, serve,
            signed_by_a_browser, unbounded, unreachable, write_line, write_manifests, write_native, HOST_NAME,
            MAX_MESSAGE,
        };
        use serde_json::{json, Value};
        use std::io::{BufRead, BufReader, Write};
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::UnixStream;
        use std::path::{Path, PathBuf};
        use std::process::{Command, Stdio};
        use std::{fs, thread};

        const ZIP: &str = "chrome-extension://beadehgmibbaoajfcjgdppgomdojdlki/";
        const STORE: &str = "chrome-extension://gfaebnkdaidppphcafhejaajninehmkl/";

        fn scratch(name: &str) -> PathBuf {
            // Short: a socket's path may not be long.
            let folder = PathBuf::from(format!("/tmp/even-in-{name}-{}", std::process::id()));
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
            let big = json!({ "box": "x".repeat(MAX_MESSAGE as usize) });
            assert!(write_native(&mut Vec::new(), &big).is_err());
        }

        #[test]
        fn only_listed_extensions_are_heard() {
            for origin in [ZIP, STORE] {
                assert!(allowed_origin(origin));
                assert!(!allowed_origin(&format!("{}.evil/", origin.trim_end_matches('/'))));
            }
            assert!(!allowed_origin("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"));
        }

        #[test]
        fn manifests_go_to_browsers_that_are_there_and_come_away_again() {
            let folder = scratch("manifests");
            fs::create_dir_all(folder.join("Google/Chrome")).unwrap();
            let exe = Path::new("/Applications/Even inloggen.app/Contents/MacOS/even-inloggen");
            write_manifests(&folder, exe).unwrap();
            let file = manifest_file(&folder, "Google/Chrome");
            let written: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
            assert_eq!(written["name"], HOST_NAME);
            assert_eq!(written["path"], exe.to_str().unwrap());
            assert_eq!(written["allowed_origins"], json!([ZIP, STORE]));
            assert!(!folder.join("Microsoft Edge").exists());
            remove_manifests(&folder).unwrap();
            assert!(!file.exists());
            let _ = fs::remove_dir_all(folder);
        }

        /// The app's side end to end, with this test as both the helper and the window.
        #[test]
        fn a_question_reaches_the_window_and_its_answer_comes_back() {
            let path = scratch("socket").join("b.sock");
            let listener = listen(&path).unwrap();
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
            let (questions, mut asked) = unbounded();
            thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let questions = questions.clone();
                    thread::spawn(move || serve(&stream, &questions));
                }
            });
            // The "window": says what it was asked.
            thread::spawn(move || {
                while let Some(question) = futures::executor::block_on(asked.next()) {
                    let mut answer = about("locked");
                    answer["asked"] = question.request().clone();
                    question.answer(answer);
                }
            });
            let ask = |origin: &str| {
                let stream = UnixStream::connect(&path).unwrap();
                write_line(
                    &stream,
                    &json!({ "origin": origin, "request": { "v": 2, "type": "status" } }),
                )
                .unwrap();
                read_line(&stream).unwrap()
            };
            for origin in [ZIP, STORE] {
                assert_eq!(
                    ask(origin),
                    json!({ "v": 2, "state": "locked", "asked": { "v": 2, "type": "status" } })
                );
            }
            assert_eq!(
                ask("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"),
                unreachable()
            );
            let _ = fs::remove_dir_all(path.parent().unwrap());
        }

        #[test]
        fn another_program_on_the_socket_is_not_answered() {
            let path = scratch("stranger").join("b.sock");
            let listener = listen(&path).unwrap();
            let (questions, mut asked) = unbounded();
            thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    serve(&stream, &questions);
                }
            });
            thread::spawn(move || {
                while let Some(question) = futures::executor::block_on(asked.next()) {
                    question.answer(about("open"));
                }
            });
            // The system's own `nc`: a program that is not this executable.
            let mut child = Command::new("/usr/bin/nc")
                .arg("-U")
                .arg(&path)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let question = format!("{{\"origin\":\"{STORE}\",\"request\":{{\"v\":2,\"type\":\"status\"}}}}\n");
            child.stdin.take().unwrap().write_all(question.as_bytes()).unwrap();
            let mut answer = String::new();
            BufReader::new(child.stdout.take().unwrap())
                .read_line(&mut answer)
                .unwrap();
            let _ = child.kill();
            let _ = child.wait();
            assert_eq!(serde_json::from_str::<Value>(&answer).unwrap(), unreachable());
            let _ = fs::remove_dir_all(path.parent().unwrap());
        }

        /// Needs Chrome running; says so and passes when it isn't.
        #[test]
        fn a_running_chrome_counts_as_a_browser_and_this_test_does_not() {
            assert!(!signed_by_a_browser(std::process::id() as libc::pid_t));
            let found = Command::new("/usr/bin/pgrep")
                .args(["-x", "Google Chrome"])
                .output()
                .unwrap();
            let Some(pid) = String::from_utf8_lossy(&found.stdout)
                .lines()
                .next()
                .and_then(|line| line.trim().parse().ok())
            else {
                eprintln!("Chrome isn't running: its signature was not checked.");
                return;
            };
            assert!(signed_by_a_browser(pid));
        }
    }
}
