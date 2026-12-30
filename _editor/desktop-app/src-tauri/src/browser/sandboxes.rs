//! THE SANDBOXES THIS BROWSER IS PAIRED WITH: whose agents may ask for its pages, and where
//! the person may send one. A sandbox's workspace hands over a one-time code by `intentic://browser-pair`
//! (setup_link.rs), the person says yes to it in the browser (asking.rs), and the file server redeems it and keeps the
//! connection (`_devices/host-agents`, browser/sandbox-links.ts), asking here for all it does.
//!
//! What a pairing is worth is its token: it is kept in a file of the person's alone, handed to the file server on its
//! stdin, and said nowhere else. No page is told it, and what prints a pairing leaves it out.

use super::view::View;
use super::{agent_access, asking, refused};
pub use crate::setup_link::pairing::Paired;
use serde::Serialize;
use serde_json::json;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Manager};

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

/// Written for its owner's eyes alone, whole or not at all: on the disk before it has the name (history.rs `save`).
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
        .and_then(|mut to| to.write_all(&bytes).and_then(|()| to.sync_all()))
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
    /// What it is in the person's own list of them (editor.rs `Listed`), where that is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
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
            id: sandbox.id.clone(),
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

/// The one that `sandbox` is, by its address or by its id in the person's own list.
pub fn connected(app: &AppHandle, sandbox: &str) -> Option<Paired> {
    let sandboxes = app.state::<Sandboxes>();
    let held = sandboxes.held();
    let is_it = |one: &&Paired| one.url == sandbox || one.id.as_deref() == Some(sandbox);
    held.paired.iter().find(is_it).cloned()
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
pub async fn browser_disconnect_sandbox(webview: View, url: String) -> Result<(), String> {
    refused(&webview)?;
    forget(webview.app_handle(), &url)
}

/// The workspace, where a sandbox is connected to this browser: the page of its Connections that adds a browser.
#[tauri::command]
pub async fn browser_connect_sandbox(webview: View) -> Result<(), String> {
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

    fn sandbox(url: &str, token: &str) -> Paired {
        Paired {
            url: url.into(),
            token: token.into(),
            name: None,
            id: None,
        }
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
