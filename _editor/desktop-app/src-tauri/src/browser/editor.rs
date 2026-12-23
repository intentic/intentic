//! THE PERSON'S SANDBOXES IN THE BROWSER'S OWN WINDOW (2026-12-23): they stand at the left end of its strip, as they do on
//! Intentic OS's bar, and a press shows one under the strip, in the place of a web page.
//!
//! What is shown is the hosted editor, the page the workspace is (windows/hosted.rs), in a webview of the window's: one to a
//! window, made at the first press, which goes from sandbox to sandbox itself. The stage lays it as it lays a tab's page, and
//! it is no tab. It is on the app's own profile, signed in as the workspace is, never on the one web pages have; no
//! capability names its label, so it reaches the app only by the links every hosted page does.
//!
//! A private window has none of it, and neither has This computer, whose own rail holds the sandboxes.

use super::session::Kept;
use super::{act_on, changed, focus_front, pages, tell, Act, Browser, Host, WINDOW};
use crate::presence::Presence;
use crate::setup_link::Roster;
use crate::state::AppState;
use crate::windows::hosted::{app_origin, page_webview, watch_leaving};
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, Url, Webview};

/// The label prefix of a window's editor page.
const LABEL: &str = "editor-";

const EVENT: &str = "browser://roster";

/// How long the page before it may be gone before the editor's is shown as it is, drawn or not.
const DRAWS_WITHIN: Duration = Duration::from_secs(8);

/// The editor's page in one window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Editor {
    /// Its page's, from the count the tabs' come from: the stage tells pages apart by it.
    pub id: u32,
    /// The sandbox it is on, by its own word or by where it was last sent.
    pub sandbox: Option<String>,
    /// In front of the tabs.
    pub front: bool,
    /// Where its page is made.
    path: String,
}

/// What a host is told of the editor while it is in front.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(super) struct Shown {
    page: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    sandbox: Option<String>,
}

pub(super) fn label(id: u32) -> String {
    format!("{LABEL}{id}")
}

/// Whether `label` is an editor's page.
pub fn is(label: &str) -> bool {
    id_of(label).is_some()
}

fn id_of(label: &str) -> Option<u32> {
    label.strip_prefix(LABEL)?.parse().ok()
}

/// The path of a sandbox on the editor, which opens it on the view the last one was left on (the web's shellGates.ts).
pub(super) fn path_of(sandbox: &str) -> String {
    format!("/?sandbox={sandbox}")
}

/// The sandbox `path` names. Pure.
fn sandbox_in(path: &str) -> Option<String> {
    let url = Url::parse("http://editor.invalid").ok()?.join(path).ok()?;
    url.query_pairs()
        .find(|(key, _)| key == "sandbox")
        .map(|(_, id)| id.into_owned())
        .filter(|id| crate::setup_link::is_sandbox_id(id))
}

impl Editor {
    fn new(id: u32) -> Self {
        Editor {
            id,
            sandbox: None,
            front: false,
            path: "/".to_string(),
        }
    }

    /// Sent to `path` and in front, its page `up` or not: whether that page is to be told. One already on the sandbox asked
    /// for is left where the person left it.
    fn sent(&mut self, path: &str, up: bool) -> bool {
        self.front = true;
        let sandbox = sandbox_in(path);
        let there = up
            && self.sandbox == sandbox
            && sandbox.as_deref().is_some_and(|id| path == path_of(id));
        if there {
            return false;
        }
        self.path = path.to_string();
        self.sandbox = sandbox.or_else(|| self.sandbox.take());
        up
    }

    pub fn shown(&self) -> Shown {
        Shown {
            page: self.id,
            sandbox: self.sandbox.clone(),
        }
    }
}

/// The editor of a window that comes back with one in front, on the sandbox it was on.
pub(super) fn restored(kept: &Kept, id: impl FnOnce() -> u32) -> Option<Editor> {
    let sandbox = kept.sandbox.as_ref()?;
    let mut editor = Editor::new(id());
    editor.sent(&path_of(sandbox), false);
    Some(editor)
}

/* WHAT A HOST ASKS. */

/// The editor in front in window `host`, at `path`: a sandbox, one's settings, or the way to a new one.
pub(super) fn open(app: &AppHandle, host: &str, path: &str) {
    let Some(path) = crate::machine_face::safe_face_path(Some(path)) else {
        return;
    };
    let browser = app.state::<Browser>();
    let tell = {
        let mut hosts = browser.hosts();
        let Some(held) = hosts
            .get_mut(host)
            .filter(|held| host.starts_with(WINDOW) && held.private.is_none())
        else {
            return;
        };
        let was = held.front();
        let editor = held.editor.get_or_insert_with(|| Editor::new(browser.id()));
        let page = app.get_webview(&label(editor.id));
        let tell = editor.sent(path, page.is_some()).then_some(page).flatten();
        if held.front() != was {
            held.stage.turned();
        }
        tell
    };
    if let Some(page) = tell {
        go(&page, path);
    }
    changed(app, host);
}

/// The page `editor` is drawn in, taken to `path` where it stands.
fn go(page: &Webview, path: &str) {
    let base = page.state::<AppState>().app_url();
    let origin = Url::parse(&base)
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    let target = format!("{}{path}", base.trim_end_matches('/'));
    let script = crate::windows::scripts::open_in_place(&origin, path, &target);
    if let Err(error) = page.eval(script) {
        eprintln!("intentic: the sandbox's page could not be told where to go: {error}");
    }
}

/* ITS PAGE. */

/// The editor's page in `host`'s window, made out of sight as large as `size`. On the main thread.
pub(super) fn build(
    app: &AppHandle,
    host: &Webview,
    editor: &Editor,
    size: LogicalSize<f64>,
) -> tauri::Result<Webview> {
    let origin = app_origin(&app.state::<AppState>());
    let base = app.state::<AppState>().app_url();
    let url = format!("{}{}", base.trim_end_matches('/'), editor.path)
        .parse()
        .unwrap_or_else(|_| origin.clone());
    let window = host.window();
    let page = window.add_child(
        page_webview(app, &label(editor.id), url).focused(false),
        LogicalPosition::new(0.0, 0.0),
        size,
    )?;
    let _ = page.hide();
    pages::lay_over(app, host, &page, editor.id);
    crate::frame::borders(&window, &page);
    // As the workspace's page has them (windows.rs `build_workspace`).
    crate::offline::watch(&page, &origin);
    watch_leaving(&page, &origin);
    crate::drop_copy::watch(&page, &origin);
    crate::microphone::allow(&page, &origin);
    Ok(page)
}

/// Answers once `page` has drawn what it is to be seen with: a page just made has its whole screen to load first.
pub(super) async fn has_drawn(page: &Webview) {
    crate::windows::chrome::screen_drawn_within(page.label(), DRAWS_WITHIN).await;
    pages::has_drawn(page).await;
}

/// Whether `page` is on screen in its window: any but an editor's that is behind a tab.
pub fn drawn(page: &Webview) -> bool {
    let Some(id) = id_of(page.label()) else {
        return true;
    };
    page.state::<Browser>()
        .with_host_of(id, |_, host| host.front() == Some(id))
        .unwrap_or_default()
}

/// Its window went, or its page is built anew: nothing said of it holds for another.
pub(super) fn gone(editor: &Editor) {
    let label = label(editor.id);
    crate::windows::chrome::forget_chrome(&label);
    crate::shown::forget(&label);
}

/* WHAT ITS PAGE SAYS. */

/// The page `label` is on `sandbox` now, wherever it went from: its own menus and keys move it too.
pub fn at(app: &AppHandle, label: &str, sandbox: Option<String>) {
    let Some(id) = id_of(label) else {
        return;
    };
    let host = app.state::<Browser>().with_host_of(id, |label, host| {
        let editor = host.editor.as_mut()?;
        let moved = std::mem::replace(&mut editor.sandbox, sandbox.clone()) != sandbox;
        moved.then(|| label.to_string())
    });
    if let Some(host) = host.flatten() {
        tell(app, &host);
        super::save_soon(app);
    }
}

/// A link out of page `label` opens as a tab beside it, and another of the editor's own pages in a window of its own.
/// Whether it did: a page that is no editor's, and mail or a call, go where they always have.
pub fn leaves(app: &AppHandle, label: &str, url: &Url) -> bool {
    let Some(id) = id_of(label) else {
        return false;
    };
    let host = app
        .state::<Browser>()
        .with_host_of(id, |label, _| label.to_string());
    let (Some(host), "http" | "https") = (host, url.scheme()) else {
        return false;
    };
    // Off the page's own event: each of these builds a webview.
    let (app, url) = (app.clone(), url.clone());
    tauri::async_runtime::spawn(async move {
        let origin = app_origin(&app.state::<AppState>());
        if url.origin() == origin.origin() {
            open_window(&app, &path_under(&url, &origin));
        } else {
            let url = Some(url.to_string());
            act_on(&app, &host, Act::Open { url });
        }
    });
    true
}

/// `url` as a path of the editor served at `base`. Pure.
fn path_under(url: &Url, base: &Url) -> String {
    let path = url.path();
    let path = path
        .strip_prefix(base.path().trim_end_matches('/'))
        .unwrap_or(path);
    format!("{path}{}", &url[url::Position::AfterPath..])
}

/// Another window of the browser's with the editor in front at `path`.
fn open_window(app: &AppHandle, path: &str) {
    let mut editor = Editor::new(app.state::<Browser>().id());
    editor.sent(path, false);
    super::open_host(
        app,
        Host {
            editor: Some(editor),
            ..Host::default()
        },
    );
}

/* WHOSE SANDBOXES THEY ARE. */

/// A sign-in asked for on page `label` came back: that page redeems it at `path` and is in front again. Not where its window
/// has gone meanwhile.
pub fn signed_in(app: &AppHandle, label: &str, path: &str) -> bool {
    let Some((id, page)) = id_of(label).zip(app.get_webview(label)) else {
        return false;
    };
    let host = app.state::<Browser>().with_host_of(id, |label, host| {
        let editor = host.editor.as_mut()?;
        if !std::mem::replace(&mut editor.front, true) {
            host.stage.turned();
        }
        Some(label.to_string())
    });
    let Some(host) = host.flatten() else {
        return false;
    };
    go(&page, path);
    changed(app, &host);
    focus_front(app, &host);
    true
}

/// Somebody else is signed in, or nobody: every editor's page but the one that said so finds out now rather than at its next
/// call, which would be refused.
pub fn account_changed(app: &AppHandle, said_by: Option<&str>) {
    for page in pages_up(app) {
        if Some(page.label()) != said_by {
            let _ = page.eval("location.reload()");
        }
    }
}

/// Every editor's page there is.
pub fn pages_up(app: &AppHandle) -> Vec<Webview> {
    let mut up = app.webviews().into_values().collect::<Vec<_>>();
    up.retain(|page| is(page.label()));
    up
}

/// One of the person's sandboxes, as the strip draws it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    presence: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    needs_you: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    working: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sandboxes {
    signed_in: bool,
    /// In the person's own order, which Alt+1–9 counts.
    sandboxes: Vec<Listed>,
}

/// The list the workspace told last, each row as its sandbox stands. Nothing else of the account's is said. Pure.
fn listed(roster: Roster, stand: Vec<Presence>) -> Sandboxes {
    let mut stand: HashMap<String, Presence> = stand
        .into_iter()
        .map(|presence| (presence.id.clone(), presence))
        .collect();
    Sandboxes {
        signed_in: roster.account.is_some(),
        sandboxes: roster
            .sandboxes
            .into_iter()
            .map(|entry| {
                let stands = stand.remove(&entry.id);
                Listed {
                    presence: stands.as_ref().map(|stands| stands.presence.clone()),
                    needs_you: stands.as_ref().and_then(|stands| stands.needs_you),
                    working: stands.and_then(|stands| stands.working),
                    id: entry.id,
                    name: entry.name,
                    image: entry.image,
                }
            })
            .collect(),
    }
}

fn now(app: &AppHandle) -> Sandboxes {
    listed(
        app.state::<AppState>().roster(),
        crate::presence::local_presence(),
    )
}

/// The browser's windows that have the sandboxes on their strips.
fn windows(app: &AppHandle) -> Vec<String> {
    app.state::<Browser>()
        .hosts()
        .iter()
        .filter(|(label, host)| label.starts_with(WINDOW) && host.private.is_none())
        .map(|(label, _)| label.clone())
        .collect()
}

/// Every such window hears the list as it is now, and is named after the sandbox in front as that is called now.
pub fn retell(app: &AppHandle) {
    if app.try_state::<Browser>().is_none() {
        return;
    }
    for label in windows(app) {
        let _ = app.emit_to(EventTarget::webview(&label), EVENT, now(app));
        super::entitle(app, &label);
    }
}

/// The person's sandboxes, for the strip of a window of the browser's own; none in a private one.
#[tauri::command]
pub async fn browser_roster(webview: Webview) -> Result<Option<Sandboxes>, String> {
    super::refused(&webview)?;
    let app = webview.app_handle();
    let has_them = windows(app).iter().any(|label| label == webview.label());
    Ok(has_them.then(|| now(app)))
}

/// The person's `digit`th sandbox, as the strip counts them, for its key.
pub(super) fn nth(app: &AppHandle, host: &str, digit: u8) -> Option<String> {
    let at = usize::from(digit).checked_sub(1)?;
    let has_them = windows(app).iter().any(|label| label == host);
    app.state::<AppState>()
        .roster()
        .sandboxes
        .into_iter()
        .nth(at)
        .filter(|_| has_them)
        .map(|entry| entry.id)
}

/// What the sandbox `id` is called, where the account still lists it.
pub(super) fn name_of(app: &AppHandle, id: &str) -> Option<String> {
    let mut sandboxes = app.state::<AppState>().roster().sandboxes.into_iter();
    sandboxes
        .find(|entry| entry.id == id)
        .map(|entry| entry.name)
}

/// Whether a press on something of the workspace's (a notification) opens here: a sandbox is up in one of the browser's
/// windows, and there is no workspace to open it in.
pub fn takes(app: &AppHandle, path: &str) -> bool {
    if crate::frame::face(app, crate::windows::WORKSPACE).is_some() {
        return false;
    }
    let host = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let mut up: Vec<&String> = hosts
            .iter()
            .filter(|(_, host)| host.editor.is_some())
            .map(|(label, _)| label)
            .collect();
        // The newest: labels count up.
        up.sort_by_key(|label| (label.len(), label.as_str().to_string()));
        up.last().map(|label| (*label).clone())
    };
    let Some(host) = host else {
        return false;
    };
    act_on(
        app,
        &host,
        Act::Sandbox {
            path: path.to_string(),
        },
    );
    if let Some(window) = app.get_window(&host) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setup_link::{RosterAccount, RosterEntry};

    #[test]
    fn a_page_is_told_only_where_it_is_not_yet() {
        let mut editor = Editor::new(4);
        assert!(!editor.sent("/?sandbox=a", false), "made there instead");
        assert_eq!(editor.path, "/?sandbox=a");
        assert_eq!(editor.sandbox.as_deref(), Some("a"));
        editor.front = false;
        assert!(!editor.sent("/?sandbox=a", true), "back as it was left");
        assert!(editor.front);
        assert!(editor.sent("/?sandbox=b", true));
        assert_eq!(editor.sandbox.as_deref(), Some("b"));
        assert!(
            editor.sent("/settings?sandbox=b", true),
            "a page of the same sandbox is somewhere else"
        );
        assert!(editor.sent("/?add=sandbox", true));
        assert_eq!(
            editor.sandbox.as_deref(),
            Some("b"),
            "a way to a new sandbox leaves the one it is on lit until it says otherwise"
        );
    }

    #[test]
    fn only_an_editors_own_label_is_one() {
        assert!(is(&label(7)));
        for other in [
            "page-7",
            "browser-7",
            "workspace",
            "editor-",
            "editor-x",
            "home",
        ] {
            assert!(!is(other), "{other}");
        }
    }

    #[test]
    fn a_path_names_a_sandbox_only_by_a_well_formed_id() {
        assert_eq!(sandbox_in("/?sandbox=a1_b-2").as_deref(), Some("a1_b-2"));
        assert_eq!(
            sandbox_in("/settings/people?x=1&sandbox=b").as_deref(),
            Some("b")
        );
        assert_eq!(sandbox_in("/?sandbox=../x"), None);
        assert_eq!(sandbox_in("/home"), None);
    }

    #[test]
    fn a_page_of_the_editors_is_a_path_of_it_wherever_it_is_served() {
        let path =
            |url: &str, base: &str| path_under(&url.parse().unwrap(), &base.parse().unwrap());
        let base = "https://app.intentic.dev";
        assert_eq!(
            path("https://app.intentic.dev/s/a/board?x=1#y", base),
            "/s/a/board?x=1#y"
        );
        assert_eq!(
            path("https://a.test/demo/s/a", "https://a.test/demo/"),
            "/s/a"
        );
    }

    #[test]
    fn the_strip_hears_the_sandboxes_as_they_stand_and_nothing_of_the_account() {
        let entry = |id: &str, name: &str| RosterEntry {
            id: id.into(),
            name: name.into(),
            place: "cloud".into(),
            shared: false,
            image: None,
        };
        let roster = Roster {
            account: Some(RosterAccount {
                email: "me@a.test".into(),
                name: None,
                image: None,
            }),
            sandboxes: vec![entry("b", "Bright Harbor"), entry("a", "Quiet Meadow")],
            docked: None,
        };
        let stand = vec![Presence {
            id: "a".into(),
            presence: "working".into(),
            needs_you: Some(2),
            working: Some(1),
        }];
        assert_eq!(
            serde_json::to_value(listed(roster, stand)).unwrap(),
            serde_json::json!({
                "signedIn": true,
                "sandboxes": [
                    { "id": "b", "name": "Bright Harbor" },
                    { "id": "a", "name": "Quiet Meadow", "presence": "working", "needsYou": 2, "working": 1 },
                ],
            })
        );
        assert_eq!(
            listed(Roster::default(), Vec::new()),
            Sandboxes {
                signed_in: false,
                sandboxes: Vec::new()
            }
        );
    }
}
