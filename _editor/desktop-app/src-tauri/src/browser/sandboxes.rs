//! THE SANDBOXES THIS BROWSER IS PAIRED WITH (docs/architecture/browser.md): whose agents may ask for its pages, and where
//! the person may send one. A sandbox's workspace hands over a one-time code by `intentic://browser-pair`
//! (setup_link.rs), the person says yes to it in the browser (asking.rs), and the file server redeems it and keeps the
//! connection (`_devices/host-agents`, browser/sandbox-links.ts), asking here for all it does.
//!
//! What a pairing is worth is its token: it is kept in a file of the person's alone, handed to the file server on its
//! stdin, and said nowhere else. No page is told it, and what prints a pairing leaves it out.

use super::{agent_access, asking, refused};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Manager, Url, Webview};

/// One sandbox this browser is paired with; before that, what its code offered, the token being the code's own.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Paired {
    /// Its address, as the code carried it.
    pub url: String,
    pub token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// What the workspace calls it in its own addresses (`/s/<id>/…`), where the app's own window paired it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

impl std::fmt::Debug for Paired {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(out, "Paired({})", self.url)
    }
}

impl Paired {
    pub fn host(&self) -> String {
        Url::parse(&self.url)
            .ok()
            .and_then(|url| {
                let host = url.host_str()?;
                Some(match url.port() {
                    Some(port) => format!("{host}:{port}"),
                    None => host.to_string(),
                })
            })
            .unwrap_or_else(|| self.url.clone())
    }

    /// What the person knows it by.
    pub fn called(&self) -> String {
        self.name.clone().unwrap_or_else(|| self.host())
    }

    fn origin(&self) -> Option<String> {
        Url::parse(&self.url)
            .ok()
            .map(|url| url.origin().ascii_serialization())
    }
}

const CODE: &str = "ixb1_";

/// The longest name a code may give its sandbox (webext-links.ts `NAME_LIMIT`).
const NAME_LIMIT: usize = 80;

/// What a pairing code offers (the contract's webext-links.ts `webextPairingCode`): an address a sandbox can be at and a
/// token, or nothing. Pure.
pub fn offered(code: &str, id: Option<String>) -> Option<Paired> {
    use base64::Engine;
    #[derive(Deserialize)]
    struct Carried {
        url: String,
        token: String,
        name: Option<String>,
    }
    let packed = code.strip_prefix(CODE).filter(|code| code.len() <= 4096)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(packed)
        .ok()?;
    let Carried { url, token, name } = serde_json::from_slice(&bytes).ok()?;
    let url = url.trim_end_matches('/').to_string();
    if !crate::device_pair::is_sandbox_url(&url) || !crate::device_pair::is_pair_token(&token) {
        return None;
    }
    let name = name
        .map(|name| {
            let shown = name.chars().filter(|char| !char.is_control());
            shown
                .take(NAME_LIMIT)
                .collect::<String>()
                .trim()
                .to_string()
        })
        .filter(|name| !name.is_empty());
    Some(Paired {
        url,
        token,
        name,
        id,
    })
}

/// One the person said yes to, while its code is redeemed, and why it was not where that failed.
struct Joining {
    offered: Paired,
    failed: Option<String>,
}

#[derive(Default)]
struct Held {
    paired: Vec<Paired>,
    /// The addresses of those whose connection stands now.
    open: HashSet<String>,
    joining: Vec<Joining>,
}

pub struct Sandboxes {
    file: PathBuf,
    held: Mutex<Held>,
}

impl Sandboxes {
    pub fn load(app: &AppHandle) -> tauri::Result<Self> {
        let file = app
            .path()
            .app_local_data_dir()?
            .join("browser")
            .join("sandboxes.json");
        let held = Held {
            paired: read(&file),
            ..Held::default()
        };
        Ok(Sandboxes {
            file,
            held: Mutex::new(held),
        })
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The pairings in `file`. One that cannot be read is no pairing: the person connects again.
fn read(file: &Path) -> Vec<Paired> {
    std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Written for its owner's eyes alone, whole or not at all.
fn write(file: &Path, paired: &[Paired]) -> Result<(), String> {
    use std::io::Write;
    let bytes = serde_json::to_vec(paired).map_err(|error| error.to_string())?;
    let next = file.with_extension("json.next");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(&next)
        .and_then(|mut to| to.write_all(&bytes))
        .and_then(|()| std::fs::rename(&next, file))
        .map_err(|error| format!("The pairing could not be saved: {error}"))
}

/* WHAT THE PAGES ARE SHOWN OF THEM. */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Open,
    Connecting,
    /// Said yes to, its code not redeemed yet.
    Joining,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shown {
    url: String,
    name: String,
    host: String,
    state: State,
    /// Why it failed: `expired`, `unreachable`… (the contract's webext-enroll.ts), or `app` where it was this app.
    #[serde(skip_serializing_if = "Option::is_none")]
    why: Option<String>,
}

impl Held {
    fn shown(&self) -> Vec<Shown> {
        let show = |sandbox: &Paired, state: State, why: Option<String>| Shown {
            url: sandbox.url.clone(),
            name: sandbox.called(),
            host: sandbox.host(),
            state,
            why,
        };
        let joining = self
            .joining
            .iter()
            .map(|Joining { offered, failed }| match failed {
                None => show(offered, State::Joining, None),
                Some(why) => show(offered, State::Failed, Some(why.clone())),
            });
        // One paired again is shown as it is being paired.
        let paired = self
            .paired
            .iter()
            .filter(|sandbox| {
                self.joining
                    .iter()
                    .all(|new| new.offered.url != sandbox.url)
            })
            .map(|sandbox| match self.open.contains(&sandbox.url) {
                true => show(sandbox, State::Open, None),
                false => show(sandbox, State::Connecting, None),
            });
        paired.chain(joining).collect()
    }

    /// Keeps `enrolled` in the place of what it was offered as; nothing where the person took that back meanwhile. One
    /// paired before keeps what its code did not say this time.
    fn keep(&mut self, enrolled: Paired) -> bool {
        let Some(at) = self
            .joining
            .iter()
            .position(|new| new.offered.url == enrolled.url)
        else {
            return false;
        };
        let offered = self.joining.remove(at).offered;
        let before = self
            .paired
            .iter()
            .position(|sandbox| sandbox.url == enrolled.url)
            .map(|at| self.paired.remove(at));
        self.open.remove(&enrolled.url);
        self.paired.push(Paired {
            name: offered
                .name
                .or_else(|| before.as_ref().and_then(|before| before.name.clone())),
            id: offered.id.or_else(|| before.and_then(|before| before.id)),
            ..enrolled
        });
        true
    }

    /// Forgets the sandbox at `url`, and whether that leaves a different list.
    fn drop(&mut self, url: &str) -> bool {
        self.joining.retain(|new| new.offered.url != url);
        self.open.remove(url);
        let before = self.paired.len();
        self.paired.retain(|sandbox| sandbox.url != url);
        self.paired.len() != before
    }
}

pub fn shown(app: &AppHandle) -> Vec<Shown> {
    app.state::<Sandboxes>().held().shown()
}

/// The sites those sandboxes' own apps are at, where no agent works.
pub fn origins(app: &AppHandle) -> Vec<String> {
    let sandboxes = app.state::<Sandboxes>();
    let held = sandboxes.held();
    held.paired.iter().filter_map(Paired::origin).collect()
}

pub fn find(app: &AppHandle, url: &str) -> Result<Paired, String> {
    app.state::<Sandboxes>()
        .held()
        .paired
        .iter()
        .find(|sandbox| sandbox.url == url)
        .cloned()
        .ok_or_else(|| "This browser is not connected to that sandbox any more.".to_string())
}

/// Whether the file server has a connection to keep.
pub fn any(app: &AppHandle) -> bool {
    app.try_state::<Sandboxes>()
        .is_some_and(|sandboxes| !sandboxes.held().paired.is_empty())
}

/* WHAT THE FILE SERVER IS TOLD, AND SAYS (its control.ts). */

fn list_line(paired: &[Paired]) -> String {
    let sandboxes: Vec<_> = paired
        .iter()
        .map(|sandbox| json!({ "url": sandbox.url, "token": sandbox.token, "name": sandbox.name }))
        .collect();
    format!(
        "{}\n",
        json!({ "op": "browser-sandboxes", "sandboxes": sandboxes })
    )
}

fn pair_line(offered: &Paired) -> String {
    let line = json!({ "op": "browser-pair", "url": offered.url, "token": offered.token, "name": offered.name });
    format!("{line}\n")
}

/// What a file server that just started is told first: the pairings, where there are any.
pub fn first_line(app: &AppHandle) -> Option<String> {
    let sandboxes = app.state::<Sandboxes>();
    let mut held = sandboxes.held();
    // Connections of the process before this one ended with it.
    held.open.clear();
    (!held.paired.is_empty()).then(|| list_line(&held.paired))
}

/// What agents may do changed: the file server says so to every sandbox, whose agents may be waiting on it.
pub fn tell_changed(app: &AppHandle) {
    if any(app) {
        let _ = crate::sidecar::send(app, "{\"op\":\"browser-changed\"}\n");
    }
}

/// Changes the pairings, on disk before anything acts on them, and tells the file server and the pages.
fn change(app: &AppHandle, make: impl FnOnce(&mut Held) -> bool) -> Result<bool, String> {
    let sandboxes = app.state::<Sandboxes>();
    let (changed, line) = {
        let mut held = sandboxes.held();
        let before = held.paired.clone();
        let changed = make(&mut held);
        if changed {
            if let Err(error) = write(&sandboxes.file, &held.paired) {
                held.paired = before;
                return Err(error);
            }
        }
        (changed, list_line(&held.paired))
    };
    if changed && crate::sidecar::send(app, &line).is_err() && any(app) {
        start(app, None);
    }
    agent_access::tell(app);
    Ok(changed)
}

/// The file server up, told the pairings as it starts, and then `line`.
fn start(app: &AppHandle, pairing: Option<Paired>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let up = crate::sidecar::ensure(&app).map_err(|trouble| trouble.detail().to_string());
        let Some(offered) = pairing else {
            if let Err(error) = up {
                eprintln!(
                    "intentic: the file server is not up for the browser's sandboxes: {error}"
                );
            }
            return;
        };
        if let Err(error) = up.and_then(|_| crate::sidecar::send(&app, &pair_line(&offered))) {
            eprintln!("intentic: a sandbox could not be connected to the browser: {error}");
            not_paired(&app, &offered.url, "app");
        }
    });
}

/// The person's yes to a sandbox: its code is redeemed.
pub fn join(app: &AppHandle, offered: Paired) {
    {
        let sandboxes = app.state::<Sandboxes>();
        let mut held = sandboxes.held();
        held.joining.retain(|new| new.offered.url != offered.url);
        held.joining.push(Joining {
            offered: offered.clone(),
            failed: None,
        });
    }
    agent_access::tell(app);
    start(app, Some(offered));
}

/// Its code was redeemed: `enrolled` carries the token it is known by from here on.
pub fn paired(app: &AppHandle, enrolled: Paired) -> Result<(), String> {
    let origin = enrolled.origin();
    if change(app, |held| held.keep(enrolled))? {
        // Allowed before it was known to be a sandbox's own.
        if let Some(origin) = origin {
            agent_access::set(app, &origin, None)?;
        }
    }
    Ok(())
}

pub fn not_paired(app: &AppHandle, url: &str, why: &str) {
    if let Some(new) = app
        .state::<Sandboxes>()
        .held()
        .joining
        .iter_mut()
        .find(|new| new.offered.url == url)
    {
        new.failed = Some(why.to_string());
    }
    agent_access::tell(app);
}

/// Lets go of a sandbox: the person's Disconnect, or the sandbox's own. What it was asking goes with it.
pub fn forget(app: &AppHandle, url: &str) -> Result<(), String> {
    asking::gone(app, url);
    change(app, |held| held.drop(url)).map(|_| ())
}

/// How the connection to it stands, and what its owner calls it once it has said.
pub fn link(app: &AppHandle, url: &str, open: bool, name: Option<String>) -> Result<(), String> {
    change(app, |held| {
        let Some(sandbox) = held.paired.iter_mut().find(|sandbox| sandbox.url == url) else {
            return false;
        };
        let renamed = name.is_some() && sandbox.name != name;
        if renamed {
            sandbox.name = name;
        }
        if open {
            held.open.insert(url.to_string());
        } else {
            held.open.remove(url);
        }
        renamed
    })
    .map(|_| ())
}

/* WHAT A HOST ASKS. */

#[tauri::command]
pub async fn browser_disconnect_sandbox(webview: Webview, url: String) -> Result<(), String> {
    refused(&webview)?;
    forget(webview.app_handle(), &url)
}

/// The workspace, where a sandbox is connected to this browser: the page of its Connections that adds a browser.
#[tauri::command]
pub async fn browser_connect_sandbox(webview: Webview) -> Result<(), String> {
    use crate::windows::present::{Asked, Press};
    refused(&webview)?;
    crate::windows::show_workspace_at(
        webview.app_handle(),
        Press::by(Asked::Page),
        Some("/connections/chrome"),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "pK3_x9-Qa7Zr2LmN4tYv";

    fn code(carried: &serde_json::Value) -> String {
        use base64::Engine;
        format!(
            "{CODE}{}",
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(carried.to_string())
        )
    }

    fn sandbox(url: &str, token: &str) -> Paired {
        Paired {
            url: url.into(),
            token: token.into(),
            name: None,
            id: None,
        }
    }

    #[test]
    fn reads_a_code_as_the_workspace_makes_one() {
        // `webextPairingCode({ url: "https://sandbox-1.sbx.intentic.dev", token, name: "Zażółć" })`, made by the contract.
        let made = "ixb1_eyJ1cmwiOiJodHRwczovL3NhbmRib3gtMS5zYnguaW50ZW50aWMuZGV2IiwidG9rZW4iOiJwSzNfeDktUWE3WnIyTG1ONHRZdiIsIm5hbWUiOiJaYcW8w7PFgsSHIn0";
        assert_eq!(
            offered(made, Some("box_1".into())),
            Some(Paired {
                name: Some("Zażółć".into()),
                id: Some("box_1".into()),
                ..sandbox("https://sandbox-1.sbx.intentic.dev", TOKEN)
            })
        );
    }

    #[test]
    fn a_code_that_is_not_a_sandboxs_offers_nothing() {
        for carried in [
            json!({ "url": "http://evil.test", "token": TOKEN }),
            json!({ "url": "https://x.test/?a=b", "token": TOKEN }),
            json!({ "url": "https://x.test", "token": "short" }),
            json!({ "url": "https://x.test", "token": "a token with spaces in it" }),
            json!({ "url": "https://x.test" }),
            json!([1]),
        ] {
            assert_eq!(offered(&code(&carried), None), None, "{carried}");
        }
        assert_eq!(offered("ixb1_!!!", None), None);
        assert_eq!(offered("ixb2_e30", None), None);
        let long = json!({ "url": "https://x.test/", "token": TOKEN, "name": format!("\u{7}{}", "n".repeat(400)) });
        let read = offered(&code(&long), None).unwrap();
        assert_eq!(read.url, "https://x.test");
        assert_eq!(read.name.unwrap().len(), NAME_LIMIT);
    }

    #[test]
    fn a_pairing_is_kept_only_while_the_person_still_wants_it() {
        let mut held = Held::default();
        let enrolled = sandbox("https://a.test", "durable-token-of-its-own");
        assert!(!held.keep(enrolled.clone()));
        let offer = Paired {
            name: Some("Mine".into()),
            id: Some("box_1".into()),
            ..sandbox("https://a.test", TOKEN)
        };
        held.joining.push(Joining {
            offered: offer.clone(),
            failed: None,
        });
        assert_eq!(held.shown()[0].state, State::Joining);
        assert!(held.keep(enrolled));
        assert_eq!(held.paired.len(), 1);
        assert_eq!(held.paired[0].token, "durable-token-of-its-own");
        assert_eq!(held.paired[0].called(), "Mine");
        assert_eq!(held.shown()[0].state, State::Connecting);
        held.open.insert("https://a.test".into());
        assert_eq!(held.shown()[0].state, State::Open);

        // Paired again by a code from outside the app: the new token, under the names it had.
        held.joining.push(Joining {
            offered: sandbox("https://a.test", TOKEN),
            failed: Some("expired".into()),
        });
        assert_eq!(held.shown().len(), 1);
        assert_eq!(held.shown()[0].why.as_deref(), Some("expired"));
        assert!(held.keep(sandbox("https://a.test", "another-durable-token")));
        assert_eq!(held.paired[0].id.as_deref(), Some("box_1"));
        assert_eq!(held.paired[0].called(), "Mine");

        assert!(held.drop("https://a.test"));
        assert!(!held.drop("https://a.test"));
        assert!(held.shown().is_empty());
    }

    #[test]
    fn a_token_is_written_for_its_owner_and_printed_nowhere() {
        let folder = std::env::temp_dir().join(format!("intentic-paired-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("sandboxes.json");
        let paired = vec![sandbox("https://a.test", TOKEN)];
        write(&file, &paired).unwrap();
        assert_eq!(read(&file), paired);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(!format!("{paired:?}").contains(TOKEN));
        let held = Held {
            paired,
            ..Held::default()
        };
        assert!(!serde_json::to_string(&held.shown())
            .unwrap()
            .contains(TOKEN));
        std::fs::write(&file, "[{]").unwrap();
        assert_eq!(read(&file), Vec::new());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
