//! SIGN-INS IN THE BROWSER'S PAGES (2026-12-22): typed on a page, saved to Intentic Passwords on this computer; wanted on
//! one, filled from it once the person said yes there. The browser keeps none itself.
//!
//! It is the Intentic extension's own script (`_devices/webext/src/content/password-capture.ts`) that watches a page's
//! sign-in form, run in a world of its own which the page sees nothing of, over a link to this file in place of the
//! extension's worker (`intentic-browser-link.ts`). What it asks goes to the keyring as the extension's asks do: one JSON
//! message at a time to `intentic-keyring native-host` (sandbox-contract's schemas/keyring-native.ts), which seals a
//! password before it leaves that process and gives one back only after the keyring asked the person.
//!
//! - WHICH SITE is this file's to say, never the script's: a fill is for the host the tab is at now.
//! - A private window saves nothing. It fills, as any browser's does.
//! - Whether anything is saved is the person's switch in Passwords (Remember from browsers), which the keyring holds to.

use super::Browser;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tokio::sync::{oneshot, watch};

/// The world the script runs in, and the function it says a word through (`intentic-browser-link.ts`).
pub const WORLD: &str = "intentic-passwords";
pub const SAY: &str = "intenticPasswordsSay";

/// How long a sign-in's first step is remembered for its second, whose page has no field for the name.
const STEP: Duration = Duration::from_secs(5 * 60);

/// How long an answer that asks nobody may take, and one that waits for the person's yes.
const PATIENCE: Duration = Duration::from_secs(20);
const YES_PATIENCE: Duration = Duration::from_secs(150);

/// The keyring's messenger is let go of once nothing was asked of it this long.
const IDLE: Duration = Duration::from_secs(5 * 60);

/// The longest message either way, the messenger's own cap (its framing.ts).
const LONGEST: usize = 1024 * 1024;

/// What a page's script says: one ask, under its page's own name and a number of its.
#[derive(Deserialize)]
struct Said {
    page: String,
    id: u32,
    host: String,
    message: Ask,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum Ask {
    /// The name a sign-in's first step took.
    Username {
        username: String,
    },
    Capture {
        username: Option<String>,
        password: String,
        title: Option<String>,
        failed: Option<bool>,
    },
    Candidates,
    Fill {
        name: String,
    },
    Undo {
        name: String,
        at: i64,
    },
    Never,
}

#[derive(Default)]
pub struct Passwords {
    messenger: tokio::sync::Mutex<Option<Messenger>>,
    steps: Mutex<HashMap<(u32, String), (String, Instant)>>,
    /// The keyring was told once, this run, that this browser saves.
    told: std::sync::atomic::AtomicBool,
}

impl Passwords {
    fn step(&self, tab: u32, host: &str, username: &str) {
        let mut steps = self.steps.lock().unwrap_or_else(PoisonError::into_inner);
        steps.retain(|_, (_, at)| at.elapsed() < STEP);
        steps.insert(
            (tab, host.to_string()),
            (username.trim().to_string(), Instant::now()),
        );
    }

    fn name_for(&self, tab: u32, host: &str) -> Option<String> {
        self.steps
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&(tab, host.to_string()))
            .filter(|(_, at)| at.elapsed() < STEP)
            .map(|(username, _)| username.clone())
    }

    /// Tab `tab` went away.
    pub fn forget(&self, tab: u32) {
        self.steps
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|(of, _), _| *of != tab);
    }
}

fn program(home: &Path) -> PathBuf {
    home.join(".intentic")
        .join("machine")
        .join("bin")
        .join(if cfg!(windows) {
            "intentic-keyring.exe"
        } else {
            "intentic-keyring"
        })
}

/// The script for a page at `address`, none where none is run: only web pages have it, and Intentic's own have not, as in
/// the extension. Read out of the app's bundle, which a page served by the dev server is not in.
pub fn script(app: &AppHandle, private: bool) -> Option<String> {
    let asset = app.asset_resolver().get("page/passwords.js".into())?;
    let script = std::str::from_utf8(asset.bytes()).ok()?;
    Some(on_web_pages(script, private))
}

fn on_web_pages(script: &str, private: bool) -> String {
    format!(
        "(() => {{\nif (globalThis.{SAY}Up || !/^https?:$/.test(location.protocol) || /(^|\\.)intentic\\.dev$/.test(location.hostname)) return;\nglobalThis.{SAY}Up = true;\nglobalThis.intenticPrivate = {private};\n{script}\n}})();"
    )
}

/// A page's script said `text` in tab `tab`; `answer` puts a line of script in that world of that page.
pub fn heard(app: &AppHandle, tab: u32, text: &str, answer: impl FnOnce(String) + Send + 'static) {
    let Ok(said) = serde_json::from_str::<Said>(text) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (page, id) = (said.page.clone(), said.id);
        let told = answered(&app, tab, said).await;
        answer(format!(
            "globalThis.intenticPasswords?.({}, {id}, {told});",
            Value::String(page)
        ));
    });
}

fn refused(why: &str) -> Value {
    json!({ "ok": false, "code": "unavailable", "refusal": why })
}

/// The host a tab is at, as a page's `location.hostname` says it. Pure.
fn host_of(address: &str) -> Option<String> {
    super::address::web(address)?
        .host_str()
        .map(str::to_ascii_lowercase)
}

async fn answered(app: &AppHandle, tab: u32, said: Said) -> Value {
    let browser = app.state::<Browser>();
    let Some((private, address)) = browser.with_host_of(tab, |_, host| {
        (
            host.private.is_some(),
            host.tabs.get(tab).map(|tab| tab.url.clone()),
        )
    }) else {
        return refused("That tab is gone.");
    };
    let now_at = address.as_deref().and_then(host_of);
    let Some((request, patience)) = request(
        &browser.passwords,
        tab,
        &said.host,
        now_at.as_deref(),
        private,
        said.message,
    ) else {
        return refused("Not here.");
    };
    let Some(request) = request else {
        return json!({ "ok": true });
    };
    match ask(app, request, patience).await {
        Ok(answer) => answer,
        Err(error) => refused(&error),
    }
}

/// What the keyring is asked for `ask`, and how long it may take: nothing to ask where the word is this file's to keep, and
/// none at all where it is refused. A capture is for the site its page was on, which may be gone from the tab by now; a
/// value is only ever for the site the tab is at.
#[allow(clippy::type_complexity)]
fn request(
    passwords: &Passwords,
    tab: u32,
    said_host: &str,
    now_at: Option<&str>,
    private: bool,
    ask: Ask,
) -> Option<(Option<Value>, Duration)> {
    let host = said_host.to_ascii_lowercase();
    if host.is_empty() || host.len() > 253 {
        return None;
    }
    let here = now_at == Some(host.as_str());
    let quick = |request: Value| Some((Some(request), PATIENCE));
    match ask {
        Ask::Username { .. } | Ask::Capture { .. } if private => None,
        Ask::Username { username } => {
            let fits = !username.trim().is_empty() && username.len() <= 256;
            fits.then(|| passwords.step(tab, &host, &username))?;
            Some((None, PATIENCE))
        }
        Ask::Capture {
            username,
            password,
            title,
            failed,
        } => {
            let username = username
                .filter(|name| !name.trim().is_empty())
                .or_else(|| passwords.name_for(tab, &host));
            let mut request = json!({ "type": "capture", "browser": super::NAME, "host": host, "password": password });
            for (field, value) in [
                ("username", username.map(Value::String)),
                ("title", title.map(Value::String)),
                ("failed", failed.map(Value::Bool)),
            ] {
                if let Some(value) = value {
                    request[field] = value;
                }
            }
            quick(request)
        }
        Ask::Undo { name, at } => quick(json!({ "type": "undo", "name": name, "at": at })),
        Ask::Never => quick(json!({ "type": "never", "host": host })),
        Ask::Candidates if here => quick(json!({ "type": "candidates", "host": host })),
        Ask::Fill { name } if here => Some((
            Some(json!({ "type": "fill", "host": host, "name": name })),
            YES_PATIENCE,
        )),
        Ask::Candidates | Ask::Fill { .. } => None,
    }
}

/* THE KEYRING'S MESSENGER: `intentic-keyring native-host`, which a browser starts for its extension and this one starts for
 * itself. One answers one message at a time, so a fill, which waits for the person, has one of its own. */

type Waiting = Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>;

struct Messenger {
    child: Child,
    to: ChildStdin,
    waiting: Waiting,
    next: u64,
    /// Told of each message, and gone with it.
    used: watch::Sender<()>,
}

impl Drop for Messenger {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Messenger {
    fn start(program: &Path) -> std::io::Result<Self> {
        let mut command = Command::new(program);
        command
            .arg("native-host")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn()?;
        let (Some(to), Some(from)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(std::io::ErrorKind::BrokenPipe.into());
        };
        let waiting = Waiting::default();
        let heard = waiting.clone();
        std::thread::spawn(move || {
            let mut from = from;
            while let Some(message) = framed(&mut from) {
                let id = message["id"].as_str().unwrap_or_default().to_string();
                let waits = heard
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(&id);
                if let Some(waits) = waits {
                    let _ = waits.send(message);
                }
            }
            // It ended: nobody who waits is answered any more, and each is told so by its sender going.
            heard.lock().unwrap_or_else(PoisonError::into_inner).clear();
        });
        Ok(Messenger {
            child,
            to,
            waiting,
            next: 0,
            used: watch::Sender::new(()),
        })
    }

    fn say(&mut self, mut request: Value) -> std::io::Result<oneshot::Receiver<Value>> {
        self.next += 1;
        self.used.send_replace(());
        let id = self.next.to_string();
        request["id"] = Value::String(id.clone());
        let (said, heard) = oneshot::channel();
        self.waiting
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id, said);
        self.to.write_all(&frame(&request))?;
        self.to.flush()?;
        Ok(heard)
    }
}

/// A native message: its length in the machine's byte order, then its JSON.
fn frame(message: &Value) -> Vec<u8> {
    let body = message.to_string().into_bytes();
    let length = u32::try_from(body.len()).unwrap_or(u32::MAX);
    let mut framed = length.to_ne_bytes().to_vec();
    framed.extend_from_slice(&body);
    framed
}

fn framed(from: &mut impl Read) -> Option<Value> {
    let mut length = [0u8; 4];
    from.read_exact(&mut length).ok()?;
    let length = usize::try_from(u32::from_ne_bytes(length)).ok()?;
    if length > LONGEST {
        return None;
    }
    let mut body = vec![0u8; length];
    from.read_exact(&mut body).ok()?;
    serde_json::from_slice(&body).ok()
}

const NONE_HERE: &str = "Passwords is not on this computer yet.";
const SILENT: &str = "Passwords on this computer did not answer.";

async fn ask(app: &AppHandle, request: Value, patience: Duration) -> Result<Value, String> {
    let program = crate::repair::user_home()
        .map(|home| program(&home))
        .filter(|program| program.is_file())
        .ok_or(NONE_HERE)?;
    let start = || Messenger::start(&program).map_err(|error| format!("{SILENT} {error}"));
    if patience > PATIENCE {
        let mut own = start()?;
        let heard = own
            .say(request)
            .map_err(|error| format!("{SILENT} {error}"))?;
        return heard_in(heard, patience).await;
    }
    let browser = app.state::<Browser>();
    let heard = {
        let mut held = browser.passwords.messenger.lock().await;
        // One that ended since is noticed by writing to it, and started over once.
        let first = match held.as_mut() {
            Some(messenger) => messenger.say(request.clone()).ok(),
            None => None,
        };
        match first {
            Some(heard) => heard,
            None => {
                let messenger = held.insert(start()?);
                rest(app, messenger);
                messenger
                    .say(request)
                    .map_err(|error| format!("{SILENT} {error}"))?
            }
        }
    };
    let answer = heard_in(heard, patience).await;
    if answer.is_err() {
        browser.passwords.messenger.lock().await.take();
    }
    answer
}

async fn heard_in(heard: oneshot::Receiver<Value>, patience: Duration) -> Result<Value, String> {
    match tokio::time::timeout(patience, heard).await {
        Ok(Ok(answer)) => Ok(answer),
        _ => Err(SILENT.into()),
    }
}

/// Lets the messenger go once it has had nothing to do for a while.
fn rest(app: &AppHandle, messenger: &Messenger) {
    let (app, mut used) = (app.clone(), messenger.used.subscribe());
    tauri::async_runtime::spawn(async move {
        while unused(&mut used, IDLE).await {
            let browser = app.state::<Browser>();
            let mut held = browser.passwords.messenger.lock().await;
            // Not one asked something while this waited its turn, nor the one started in its place.
            if matches!(used.has_changed(), Ok(false)) {
                held.take();
            }
        }
    });
}

/// Waits until a messenger was asked nothing for `idle`; false at once where it is gone.
async fn unused(used: &mut watch::Receiver<()>, idle: Duration) -> bool {
    loop {
        match tokio::time::timeout(idle, used.changed()).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => return false,
            Err(_) => return true,
        }
    }
}

/// The keyring told, once a run, that this browser saves what is typed: Passwords lists the browsers that do. Said with the
/// status only to one that keeps it, since an older one refuses a hello with a word it does not know.
pub fn page_up(app: &AppHandle) {
    let first = !app
        .state::<Browser>()
        .passwords
        .told
        .swap(true, std::sync::atomic::Ordering::SeqCst);
    if !first {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let hello = json!({ "type": "hello", "browser": super::NAME });
        let keeps = |answer: &Value| {
            answer["features"]
                .as_array()
                .is_some_and(|features| features.iter().any(|one| one == "browser-status"))
        };
        if let Ok(answer) = ask(&app, hello.clone(), PATIENCE).await {
            if keeps(&answer) {
                let mut hello = hello;
                hello["capturing"] = true.into();
                hello["extension"] = env!("CARGO_PKG_VERSION").into();
                let _ = ask(&app, hello, PATIENCE).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(
        passwords: &Passwords,
        now_at: Option<&str>,
        private: bool,
        json: &str,
    ) -> Option<Option<Value>> {
        let said: Said = serde_json::from_str(json).unwrap();
        request(passwords, 7, &said.host, now_at, private, said.message).map(|(request, _)| request)
    }

    #[test]
    fn a_value_is_asked_for_only_by_the_site_the_tab_is_at() {
        let passwords = Passwords::default();
        let fill = r#"{"page":"p","id":1,"host":"bank.test","message":{"channel":"passwords","type":"fill","name":"BANK"}}"#;
        assert_eq!(
            asked(&passwords, Some("bank.test"), false, fill),
            Some(Some(
                json!({ "type": "fill", "host": "bank.test", "name": "BANK" })
            ))
        );
        assert_eq!(asked(&passwords, Some("evil.test"), false, fill), None);
        assert_eq!(asked(&passwords, None, false, fill), None);
        let which = r#"{"page":"p","id":1,"host":"Bank.test","message":{"type":"candidates"}}"#;
        assert!(asked(&passwords, Some("bank.test"), true, which).is_some());
        assert_eq!(asked(&passwords, Some("evil.test"), false, which), None);
    }

    #[test]
    fn a_sign_in_in_two_steps_is_saved_under_the_name_of_the_first() {
        let passwords = Passwords::default();
        let name = r#"{"page":"p","id":1,"host":"id.test","message":{"type":"username","username":" ann "}}"#;
        let capture = |host: &str| {
            format!(
                r#"{{"page":"q","id":1,"host":"{host}","message":{{"type":"capture","password":"s3cret","title":"Id"}}}}"#
            )
        };
        assert_eq!(asked(&passwords, Some("id.test"), false, name), Some(None));
        // The page is gone from the tab by the time its last word is heard.
        assert_eq!(
            asked(&passwords, Some("app.test"), false, &capture("id.test")),
            Some(Some(
                json!({ "type": "capture", "browser": "Intentic Browser", "host": "id.test", "password": "s3cret", "username": "ann", "title": "Id" })
            ))
        );
        let other = asked(&passwords, None, false, &capture("other.test")).unwrap();
        assert_eq!(other.unwrap().get("username"), None);
        passwords.forget(7);
        assert_eq!(passwords.name_for(7, "id.test"), None);
    }

    #[test]
    fn a_private_window_saves_nothing() {
        let passwords = Passwords::default();
        for word in [
            r#"{"page":"p","id":1,"host":"id.test","message":{"type":"username","username":"ann"}}"#,
            r#"{"page":"p","id":1,"host":"id.test","message":{"type":"capture","username":"ann","password":"x"}}"#,
        ] {
            assert_eq!(asked(&passwords, Some("id.test"), true, word), None);
        }
        assert_eq!(passwords.name_for(7, "id.test"), None);
    }

    #[test]
    fn a_message_is_framed_as_a_browser_frames_it() {
        let message = json!({ "type": "hello", "id": "1", "title": "ż" });
        let bytes = frame(&message);
        assert_eq!(bytes.len(), 4 + message.to_string().len());
        let mut twice = std::io::Cursor::new([bytes.clone(), bytes].concat());
        assert_eq!(framed(&mut twice), Some(message.clone()));
        assert_eq!(framed(&mut twice), Some(message));
        assert_eq!(framed(&mut twice), None);
        assert_eq!(framed(&mut std::io::Cursor::new([255u8; 16])), None);
    }

    #[test]
    fn the_script_is_no_intentic_pages_and_no_extensions() {
        let script = on_web_pages("RUN", true);
        assert!(script.contains("intenticPrivate = true"));
        assert!(script.find("return;").unwrap() < script.find("RUN").unwrap());
    }

    #[tokio::test]
    async fn a_messenger_rests_once_unused_and_is_not_waited_for_once_gone() {
        let used = watch::Sender::new(());
        let mut told = used.subscribe();
        used.send_replace(());
        assert!(unused(&mut told, Duration::from_millis(1)).await);
        assert!(matches!(told.has_changed(), Ok(false)));
        drop(used);
        assert!(!unused(&mut told, IDLE).await);
    }

    /// The messenger as this file drives it: a stand-in that answers each message with its own id, and ends.
    #[cfg(unix)]
    #[tokio::test]
    async fn each_answer_reaches_who_asked_and_an_end_reaches_everybody() {
        use std::os::unix::fs::PermissionsExt;
        let folder =
            std::env::temp_dir().join(format!("intentic-messenger-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let program = folder.join("keyring");
        // Two messages read, answered in the other order; then gone.
        std::fs::write(
            &program,
            "#!/usr/bin/env python3\nimport sys,struct,json\ni,o=sys.stdin.buffer,sys.stdout.buffer\nr=lambda:json.loads(i.read(struct.unpack('=I',i.read(4))[0]))\na,b=r(),r()\nfor m in (b,a):\n  t=json.dumps({'id':m['id'],'said':m['type']}).encode();o.write(struct.pack('=I',len(t))+t)\no.flush()\nr()\n",
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut messenger = Messenger::start(&program).unwrap();
        let one = messenger.say(json!({ "type": "one" })).unwrap();
        let two = messenger.say(json!({ "type": "two" })).unwrap();
        assert_eq!(one.await.unwrap()["said"], "one");
        assert_eq!(two.await.unwrap()["said"], "two");
        let three = messenger.say(json!({ "type": "three" })).unwrap();
        assert_eq!(heard_in(three, PATIENCE).await, Err(SILENT.to_string()));
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
