/* THIS MACHINE'S SANDBOXES WITH NO INTERNET — the sandbox face, the app's own copy of the editor (2026-10-16).

The workspace window shows the editor from app.intentic.dev, which needs the internet twice before it draws anything:
to load, and to ask the platform who is signed in and which sandboxes there are. Intentic OS has to work offline with
its own sandboxes, so when that address does not answer, the window shows `files/sandbox` from the app's bundle
instead (local/sandbox.ts): the same editor, every route and extension, its platform questions answered in the page
from what this machine knows, and each sandbox reached on its loopback port with a session the machine minted for its
owner (`ic sandbox session`, which `docker exec`s the daemon's own mint; the daemon's auth/host/host-session.ts says why the
machine is a proof). Nothing about the hosted workspace changes: when its address answers again the face offers it,
and never takes a page somebody is using away from them.

The page is the app's own bundle in the workspace window, granted the three commands below and nothing else
(capabilities/machine-face.json); the hosted page in the same window is remote content and is granted none of them. */

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::state::AppState;

type CommandResult<T> = Result<T, String>;

/// The face in the app's bundle, as a window navigates to it: Tauri serves the bundle at `tauri://localhost` on Linux
/// and `http://tauri.localhost` on Windows (offline.rs pins the latter), and answers `files/sandbox` with
/// `files/sandbox.html` as it does the folder face's `files/local`.
#[cfg(windows)]
pub const FACE_URL: &str = "http://tauri.localhost/files/sandbox";
#[cfg(not(windows))]
pub const FACE_URL: &str = "tauri://localhost/files/sandbox";

/// Whether this build ships the face: the bundle's copy of the editor is built for, and offline.rs watches on, Windows
/// and Linux. Elsewhere there is nothing to open, so nothing offers it (the hosted page's `machineFace`, Devices' Open).
pub const FACE_BUILT: bool = cfg!(any(windows, target_os = "linux"));

/// The face's origin, as `location.origin` sees it in the workspace webview (windows/scripts.rs `open_in_place`): its
/// scheme and host, written out, since the URL standard calls a custom scheme's origin (`tauri://`) opaque. Pure.
pub fn face_origin() -> String {
    url::Url::parse(FACE_URL)
        .map(|url| format!("{}://{}", url.scheme(), url.host_str().unwrap_or_default()))
        .unwrap_or_default()
}

/// A path the face may route to in its hash: rooted, never protocol-relative (`//x`, `/\x`), and single-line so it
/// stays a path inside the app. Mirrors the web's `inAppPath`. Pure.
pub fn safe_face_path(path: Option<&str>) -> Option<&str> {
    let path = path?;
    (path.starts_with('/')
        && !path.starts_with("//")
        && !path.starts_with("/\\")
        && !path.contains(['\r', '\n']))
    .then_some(path)
}

/// The face's in-app path for one sandbox (`/?sandbox=<key>`), when `sandbox` names it by a well-formed face key
/// (local/machineFace.ts `sandboxKeyOf`: the platform's id, or `machine-<id>`). Pure.
pub fn sandbox_path_for(sandbox: Option<&str>) -> Option<String> {
    sandbox
        .filter(|key| is_face_key(key))
        .map(|key| format!("/?sandbox={key}"))
}

/// The face's address at an in-app `path` (which rides in the hash, where the face's router keeps its route); a path
/// out of shape opens the face as it is. Pure.
pub fn face_url_for_path(path: Option<&str>) -> String {
    match safe_face_path(path) {
        Some(path) => format!("{FACE_URL}#{path}"),
        None => FACE_URL.to_string(),
    }
}

/// A key the face lists a sandbox by: a platform id (a cuid) or `machine-` and a 12-hex id or a slug. Letters, digits,
/// dashes and underscores only, so it can never end the route it rides in. Pure.
fn is_face_key(key: &str) -> bool {
    (1..=80).contains(&key.len())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Whether `url` is the face: the one page of the bundle the workspace window may show besides the offline page.
pub fn is_face_page(url: &url::Url) -> bool {
    let Ok(face) = url::Url::parse(FACE_URL) else {
        return false;
    };
    url.scheme() == face.scheme()
        && url.host_str() == face.host_str()
        && url.path().trim_end_matches(".html") == face.path()
}

/// What the page is handed (local/machineFace.ts `MachineFace`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineFace {
    pub account: Option<Account>,
    pub sandboxes: Vec<MachineSandbox>,
    pub app_url: String,
    /// This computer's name, for host reports built in the page (waking a sleeping sandbox locally).
    pub machine: String,
    /// This computer's OS (`windows`, `linux`, `macos`), matching the contract's `HostReport.os`.
    pub os: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub email: String,
    pub name: Option<String>,
    pub image: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineSandbox {
    pub slug: String,
    pub name: String,
    /// Its logo, a `data:image/…` URL the page draws with no network ([`names_of`]); none where nothing here holds one.
    pub image: Option<String>,
    pub platform_id: Option<String>,
    pub sandbox_id: Option<String>,
    pub local_port: Option<u16>,
    pub running: bool,
    pub asleep: bool,
    pub session: Option<Session>,
    pub why: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub token: String,
    pub expires_at: u64,
    pub email: String,
}

/* WHAT A SANDBOX IS CALLED, AND ITS LOGO, with the platform out of reach (2026-11-09). The platform holds both, and
 * the face is up exactly when it cannot be asked. Before, a sandbox here was named by what this app remembered for its
 * slug (`sandboxes.json`, only the ones it made or renamed) or by the slug itself, with no logo, so an outage turned the
 * owner's sandboxes into hex. Now each is told by the nearest copy that has it: the sandbox's own copy of its
 * owner-given name and logo (`ic sandbox list --json`'s `displayName` and `logo`, absent from an older ic), then this
 * app's, then the workspace's last roster for its platform row (`roster.json`, whose rows carry a thumbnail of the
 * logo), then the slug and no logo. */

/// The name and logo of the sandbox `row` lists, from the nearest copy that has each (above): `known` is what this app
/// remembers for its slug, `roster` the workspace's last rows. A logo is taken only as an inline image, which the page
/// draws without fetching anyone's address. Pure.
pub fn names_of(
    row: &Value,
    known: Option<String>,
    roster: &[crate::setup_link::RosterEntry],
) -> (Option<String>, Option<String>) {
    let own_text = |key: &str| {
        row[key]
            .as_str()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    };
    let listed = row["platformId"]
        .as_str()
        .and_then(|id| roster.iter().find(|entry| entry.id == id));
    let name = own_text("displayName")
        .or_else(|| known.filter(|name| !name.trim().is_empty()))
        .or_else(|| listed.map(|entry| entry.name.clone()));
    let image = own_text("logo")
        .filter(|logo| logo.starts_with("data:image/"))
        .or_else(|| listed.and_then(|entry| entry.image.clone()));
    (name, image)
}

/// One `ic sandbox list --json` row as the face lists it, before any session: its name and logo ([`names_of`], else its
/// slug and none) and where it answers. A row from an ic too old to say where it answers has no port, and the page
/// leaves it out. Pure.
pub fn sandbox_of(
    row: &Value,
    known: Option<String>,
    roster: &[crate::setup_link::RosterEntry],
) -> Option<MachineSandbox> {
    let slug = row["slug"].as_str()?.to_string();
    let text = |key: &str| row[key].as_str().map(str::to_string);
    let (name, image) = names_of(row, known, roster);
    Some(MachineSandbox {
        name: name.unwrap_or_else(|| slug.clone()),
        image,
        platform_id: text("platformId"),
        sandbox_id: text("sandboxId"),
        local_port: row["localPort"]
            .as_u64()
            .and_then(|port| u16::try_from(port).ok()),
        running: row["running"] == true,
        asleep: row["asleep"] == true,
        session: None,
        why: None,
        slug,
    })
}

/// `ic sandbox session <slug> --json`'s one line: the session, and the platform id it may know better than the listing
/// did. Pure.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Minted {
    email: String,
    token: String,
    expires_at: u64,
    platform_id: Option<String>,
}

fn minted_from(stdout: &str) -> Option<Minted> {
    stdout
        .lines()
        .map(str::trim)
        .rfind(|line| line.starts_with('{'))
        .and_then(|line| serde_json::from_str(line).ok())
}

/// A session is minted again this long before it ends, so the page never holds one that dies mid-call.
const RENEW_AHEAD_MS: u64 = 24 * 60 * 60 * 1000;

/// A mint is a `docker exec` of a second or so; past this the container is in trouble.
const MINT_LIMIT: Duration = Duration::from_secs(30);

/// This computer's name as the OS knows it, for the face's own host reports when waking a sleeping sandbox locally.
fn machine_name() -> String {
    #[cfg(windows)]
    let found = std::env::var("COMPUTERNAME").ok();
    #[cfg(not(windows))]
    let found = std::fs::read_to_string("/etc/hostname")
        .ok()
        .or_else(|| std::env::var("HOSTNAME").ok());
    // Windows keeps its NetBIOS name in capitals; the computer's own screens (and ic's reports) say it as written here.
    found
        .map(|name| name.trim().to_lowercase())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "this computer".to_string())
}

fn machine_os() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

/// The sessions this run of the app minted, by slug: the face asks again every time the page loads, and a mint per
/// sandbox per load would be seconds of waiting for nothing. In memory only: the token is the owner's credential.
static SESSIONS: LazyLock<Mutex<HashMap<String, Minted>>> = LazyLock::new(Mutex::default);

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_millis() as u64)
        .unwrap_or(0)
}

/// A session for `slug`, the one minted earlier while it is still good, else a fresh one, with the platform id the mint
/// knew. BLOCKING.
fn session_for(slug: &str) -> Result<(Session, Option<String>), String> {
    let kept = SESSIONS.lock().unwrap().get(slug).cloned();
    let minted = match kept {
        Some(minted) if minted.expires_at > now_ms().saturating_add(RENEW_AHEAD_MS) => minted,
        _ => {
            let stdout =
                crate::scripts::ic_answer(&["sandbox", "session", slug, "--json"], MINT_LIMIT)?;
            let minted = minted_from(&stdout).ok_or_else(|| {
                format!("ic made no session for {slug}: it may be older than this app")
            })?;
            SESSIONS
                .lock()
                .unwrap()
                .insert(slug.to_string(), minted.clone());
            minted
        }
    };
    Ok((
        Session {
            token: minted.token,
            expires_at: minted.expires_at,
            email: minted.email,
        },
        minted.platform_id,
    ))
}

/// The sandbox with its session, when it runs and answers on a loopback port; otherwise as listed. BLOCKING.
fn with_session(mut sandbox: MachineSandbox) -> MachineSandbox {
    if !sandbox.running || sandbox.local_port.is_none() {
        return sandbox;
    }
    match session_for(&sandbox.slug) {
        Ok((session, platform_id)) => {
            sandbox.session = Some(session);
            sandbox.platform_id = sandbox.platform_id.or(platform_id);
        }
        // ic's own sentence, written for a person: nobody signed in yet, an image too old, a container in trouble.
        Err(why) => sandbox.why = Some(why),
    }
    sandbox
}

/// Everything the page is handed. BLOCKING: one listing, then a mint for each running sandbox that has none.
fn facts(app: &AppHandle) -> Result<MachineFace, String> {
    let rows = crate::scripts::ic_listing(
        app,
        crate::commands::list_script(crate::scripts::Host::current(), crate::commands::VERSION),
    )?;
    let state = app.state::<AppState>();
    let roster = state.roster();
    let sandboxes = std::thread::scope(|scope| {
        let minting: Vec<_> = rows
            .iter()
            .filter_map(|row| {
                let known = row["slug"].as_str().and_then(|slug| state.name_of(slug));
                sandbox_of(row, known, &roster.sandboxes)
            })
            .map(|sandbox| scope.spawn(move || with_session(sandbox)))
            .collect();
        minting
            .into_iter()
            .filter_map(|minted| minted.join().ok())
            .collect()
    });
    let account = roster.account.map(|account| Account {
        email: account.email,
        name: account.name,
        image: account.image,
    });
    Ok(MachineFace {
        account,
        sandboxes,
        app_url: state.app_url(),
        machine: machine_name(),
        os: machine_os(),
    })
}

/// The face's facts: this machine's sandboxes, a session for each that runs, and who the workspace last said is signed
/// in.
#[tauri::command]
pub async fn machine_face(app: AppHandle) -> CommandResult<MachineFace> {
    tauri::async_runtime::spawn_blocking(move || facts(&app))
        .await
        .map_err(|error| error.to_string())?
}

/// A fresh session for one sandbox, after its daemon refused the one the page held (signed out everywhere, a new
/// owner) or it woke up: the kept one is dropped first.
#[tauri::command]
pub async fn machine_face_renew(slug: String) -> CommandResult<Session> {
    if !crate::setup_link::is_slug(&slug) {
        return Err(format!("not a sandbox name: {slug}"));
    }
    SESSIONS.lock().unwrap().remove(&slug);
    tauri::async_runtime::spawn_blocking(move || session_for(&slug).map(|(session, _)| session))
        .await
        .map_err(|error| error.to_string())?
}

/// Wakes a sandbox asleep on THIS computer, for the face's answer to the editor's own wake (local/machineFace.ts): what
/// the platform does online, by asking this machine's keeper, which an outage leaves nobody to ask (2026-12-18: every
/// sleeping sandbox read "Nothing answers at 127.0.0.1:…" in the face, with no way to start it). The same start as
/// This computer's Start (`sandbox_power`, under its power id, so that pane shows it too), then a session for its owner.
/// Only a sandbox this machine's list says is asleep here: a stopped copy kept for another computer is never started by
/// a press in the face.
#[tauri::command]
pub async fn machine_face_wake(app: AppHandle, slug: String) -> CommandResult<Session> {
    if !crate::setup_link::is_slug(&slug) {
        return Err(format!("not a sandbox name: {slug}"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let rows = crate::scripts::ic_listing(
            &app,
            crate::commands::list_script(crate::scripts::Host::current(), crate::commands::VERSION),
        )?;
        let row = rows
            .iter()
            .find(|row| row["slug"].as_str() == Some(slug.as_str()))
            .ok_or_else(|| format!("{slug} is not on this computer"))?;
        if row["running"] != true {
            if !wakes_here(row) {
                return Err(format!("{slug} is not asleep on this computer"));
            }
            let run = crate::commands::power_script(
                &slug,
                "start",
                crate::scripts::Host::current(),
                crate::commands::VERSION,
            )?;
            crate::commands::run_sandbox_verb(&app, &format!("power:{slug}"), run)?;
        }
        // One mint, never a wait for one: a daemon not up to it yet fails this wake, and the editor asks again on its next
        // failed dial (useSandbox.ts `WAKE_RETRY_MS`), when the sandbox runs and this only mints.
        SESSIONS.lock().unwrap().remove(&slug);
        session_for(&slug).map(|(session, _)| session)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Whether a press in the face may start this listed sandbox: its keeper put it to sleep here, and no other computer
/// keeps it. Pure.
pub fn wakes_here(row: &Value) -> bool {
    row["asleep"] == true && row["keptElsewhere"].is_null() && row["parked"] != true
}

/// Whether the online workspace answers again, for the face's offer to go back to it.
#[tauri::command]
pub async fn machine_face_online(app: AppHandle) -> bool {
    answers(&app.state::<AppState>().app_url(), PROBE_LIMIT).await
}

/// Devices' Open on a sandbox of THIS computer (src/device/face.ts `openSandbox`): the workspace on it at `path`
/// (`/?sandbox=<platform id>`) while the workspace answers usably, as Open always did, and otherwise the face on it
/// (`sandbox`, its key there), which needs nothing from the internet: loading the hosted page into an outage only to be
/// sent on to the offline page, and from there to the face, was two screens and a press in the way of a sandbox that
/// is running on this very computer. When the workspace window is already showing the face (the reader already chose
/// this computer's sandboxes), stay on it immediately without waiting on a network probe. A sandbox the platform never
/// named has no workspace row to open, so it opens in the face whatever the network does. ASYNC for the reason
/// `workspace_open` is (commands.rs).
#[tauri::command]
pub async fn local_sandbox_open(
    app: AppHandle,
    window: tauri::Webview,
    path: Option<String>,
    sandbox: String,
) {
    // Devices' Open, the reader's press on one sandbox.
    let press = crate::windows::present::Press::by(crate::windows::present::Asked::Page);
    if FACE_BUILT && crate::windows::workspace_is_machine_face(&app) {
        crate::windows::show_machine_face_from(&app, press, Some(&sandbox), Some(&window));
        return;
    }
    let online = match &path {
        Some(_) if FACE_BUILT => answers(&app.state::<AppState>().app_url(), PROBE_LIMIT).await,
        Some(_) => true,
        None => false,
    };
    match path.filter(|_| online) {
        Some(path) => {
            crate::windows::show_workspace_from(&app, press, Some(path.as_str()), &window)
        }
        None if FACE_BUILT => {
            crate::windows::show_machine_face_from(&app, press, Some(&sandbox), Some(&window))
        }
        None => {}
    }
}

/* IS THE WORKSPACE THERE? */

/// A page that has not started answering by now will not open for anyone waiting at a screen.
pub const PROBE_LIMIT: Duration = Duration::from_secs(4);

/// Whether `url` answers with something the workspace can be used through, within `limit`: no answer is none, and
/// neither is one [`crate::offline::unusable_status`] calls unusable. The same question the offline page asks, from the
/// app. _(2026-10-26) Any HTTP status used to count, so that a 503 from a platform mid-deploy read as the internet
/// working. But the platform's editor and API sit behind one Cloudflare tunnel, and a dead platform host answers with
/// Cloudflare's 530 or 52x: the window was left on that page for good, with no way to this computer's sandboxes and no
/// retry. A deploy's brief 503 now sends the window to the offline page, which comes back by itself once this answers._
pub async fn answers(url: &str, limit: Duration) -> bool {
    status_at(url, limit)
        .await
        .is_some_and(|status| !crate::offline::unusable_status(status))
}

/// Whether anything at all answers at `url` within `limit`, whatever its status: the question offline.rs's start probe
/// asks, which only cuts short a load that will get no answer. An answer with an unusable status is left to the load
/// itself, judged as it commits: the hosted editor's service worker serves its cached copy in place of a dead platform's
/// page (the web's `public/sw.js`), and that copy is a workspace, where the probe's own request saw only the 530.
pub async fn reached(url: &str, limit: Duration) -> bool {
    status_at(url, limit).await.is_some()
}

/// The HTTP status a HEAD of `url` gets within `limit`; none when nothing answers.
async fn status_at(url: &str, limit: Duration) -> Option<u16> {
    crate::tls::install_provider();
    let client = reqwest::Client::builder()
        .timeout(limit)
        .connect_timeout(limit)
        .user_agent(format!("intentic-desktop/{}", crate::commands::VERSION))
        .build()
        .ok()?;
    let answer = client.head(url).send().await.ok()?;
    Some(answer.status().as_u16())
}

/// What a workspace window that could not reach its page shows: the face, when this computer may have sandboxes of
/// its own to open, else the offline page, which keeps trying. Pure.
pub fn fallback_for(hosts_sandboxes: bool, app_url: &str, status: &str) -> String {
    if hosts_sandboxes {
        FACE_URL.to_string()
    } else {
        crate::offline::page_for(app_url, status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_listing_row_becomes_a_sandbox_the_face_can_dial() {
        let row = json!({ "slug": "3c469e9d6c58", "running": true, "asleep": false, "sandboxId": "3c469e9d6c58", "localPort": 30238, "platformId": "cm1" });
        assert_eq!(
            sandbox_of(&row, Some("Lab".to_string()), &[]),
            Some(MachineSandbox {
                slug: "3c469e9d6c58".to_string(),
                name: "Lab".to_string(),
                image: None,
                platform_id: Some("cm1".to_string()),
                sandbox_id: Some("3c469e9d6c58".to_string()),
                local_port: Some(30238),
                running: true,
                asleep: false,
                session: None,
                why: None,
            })
        );
        // From an ic too old to say where it answers: listed with no port, and named by its slug when the app knows none.
        let old = sandbox_of(
            &json!({ "slug": "lab", "running": false, "asleep": true }),
            None,
            &[],
        )
        .unwrap();
        assert_eq!(
            (old.name.as_str(), old.local_port, old.asleep),
            ("lab", None, true)
        );
        assert_eq!(sandbox_of(&json!({ "running": true }), None, &[]), None);
    }

    /// (2026-11-09) With the platform out of reach, a sandbox is still called what its owner called it and wears its
    /// logo: the sandbox's own copy first, then this app's name for its slug, then the workspace's last row for its
    /// platform id, and only then its slug, with no logo.
    #[test]
    fn a_sandbox_is_named_and_pictured_by_the_nearest_copy_that_has_it() {
        let roster = vec![crate::setup_link::RosterEntry {
            id: "cm1".to_string(),
            name: "Shop (roster)".to_string(),
            place: "device".to_string(),
            shared: false,
            here: false,
            image: Some("data:image/webp;base64,ROSTER".to_string()),
            address: None,
        }];
        let named = |row: Value, known: Option<&str>| {
            let sandbox = sandbox_of(&row, known.map(str::to_string), &roster).unwrap();
            (sandbox.name, sandbox.image)
        };
        let own = json!({ "slug": "3c469e9d6c58", "platformId": "cm1", "displayName": "Shop", "logo": "data:image/png;base64,OWN" });
        assert_eq!(
            named(own, Some("Shop (app)")),
            (
                "Shop".to_string(),
                Some("data:image/png;base64,OWN".to_string())
            )
        );
        // An ic from before the sandbox kept its own copy, or a sandbox with none: null and absent alike.
        let unsaid = json!({ "slug": "3c469e9d6c58", "platformId": "cm1", "displayName": null, "logo": null });
        assert_eq!(
            named(unsaid.clone(), Some("Shop (app)")),
            (
                "Shop (app)".to_string(),
                Some("data:image/webp;base64,ROSTER".to_string())
            )
        );
        assert_eq!(
            named(unsaid, None),
            (
                "Shop (roster)".to_string(),
                Some("data:image/webp;base64,ROSTER".to_string())
            )
        );
        let older_ic = json!({ "slug": "3c469e9d6c58", "platformId": "cm1" });
        assert_eq!(
            named(older_ic, None),
            (
                "Shop (roster)".to_string(),
                Some("data:image/webp;base64,ROSTER".to_string())
            )
        );
        // A blank name is none, and a logo that is not an inline image is none: the next copy speaks.
        let blank = json!({ "slug": "3c469e9d6c58", "platformId": "cm1", "displayName": "  ", "logo": "https://cdn.example.com/a.png" });
        assert_eq!(
            named(blank, None),
            (
                "Shop (roster)".to_string(),
                Some("data:image/webp;base64,ROSTER".to_string())
            )
        );
        // Nothing anywhere: the slug, and no logo.
        let unknown = json!({ "slug": "82789f4106b4", "platformId": "cm-other" });
        assert_eq!(named(unknown, None), ("82789f4106b4".to_string(), None));
        let unannounced = json!({ "slug": "82789f4106b4" });
        assert_eq!(named(unannounced, None), ("82789f4106b4".to_string(), None));
    }

    #[test]
    fn a_stopped_sandbox_is_never_asked_for_a_session() {
        let asleep = sandbox_of(
            &json!({ "slug": "nap", "running": false, "asleep": true, "localPort": 30000 }),
            None,
            &[],
        )
        .unwrap();
        assert_eq!(with_session(asleep.clone()), asleep);
        let unpublished = sandbox_of(
            &json!({ "slug": "dev", "running": true, "localPort": null }),
            None,
            &[],
        )
        .unwrap();
        assert_eq!(with_session(unpublished.clone()), unpublished);
    }

    #[test]
    fn the_mints_line_is_read_out_of_whatever_else_was_printed() {
        let stdout = "fetching ic…\n{\"slug\":\"lab\",\"sandboxId\":null,\"platformId\":\"cm1\",\"localPort\":30238,\"email\":\"o@x.dev\",\"token\":\"t\",\"expiresAt\":5}\n";
        assert_eq!(
            minted_from(stdout),
            Some(Minted {
                email: "o@x.dev".to_string(),
                token: "t".to_string(),
                expires_at: 5,
                platform_id: Some("cm1".to_string()),
            })
        );
        assert_eq!(minted_from("Nobody has signed in to lab yet."), None);
    }

    /// Opened on one sandbox, by the key the face lists it under, in the face's own route; a key that could end the
    /// route opens the face as it is.
    #[test]
    fn the_face_opens_on_the_sandbox_named_by_its_key() {
        // Its `?sandbox=` rides in the face's route, which the face keeps in the hash, so the editor selects it as it does
        // any `/?sandbox=` (router/sandboxArrival.ts).
        fn face_url_for(sandbox: Option<&str>) -> String {
            face_url_for_path(sandbox_path_for(sandbox).as_deref())
        }
        assert_eq!(
            face_url_for(Some("cmtu1eqyv0001dawma7zi4n3i")),
            format!("{FACE_URL}#/?sandbox=cmtu1eqyv0001dawma7zi4n3i")
        );
        assert_eq!(
            face_url_for(Some("machine-82789f4106b4")),
            format!("{FACE_URL}#/?sandbox=machine-82789f4106b4")
        );
        assert_eq!(face_url_for(None), FACE_URL);
        for bad in ["", "a&b=c", "x#y", "../x", "a b", &"x".repeat(81)] {
            assert_eq!(face_url_for(Some(bad)), FACE_URL, "{bad}");
        }
        assert!(is_face_page(&face_url_for(Some("cm1")).parse().unwrap()));
    }

    #[test]
    fn the_face_routes_rooted_in_app_paths_and_rejects_protocol_relative_ones() {
        assert_eq!(
            face_url_for_path(Some("/?sandbox=cm1&rail=unrolled")),
            format!("{FACE_URL}#/?sandbox=cm1&rail=unrolled")
        );
        assert_eq!(
            face_url_for_path(Some("/home")),
            format!("{FACE_URL}#/home")
        );
        assert_eq!(face_url_for_path(None), FACE_URL);
        for bad in ["", "home", "//evil.example", "/\\evil.example", "/a\nb"] {
            assert_eq!(safe_face_path(Some(bad)), None, "{bad}");
            assert_eq!(face_url_for_path(Some(bad)), FACE_URL, "{bad}");
        }
        assert!(!face_origin().is_empty());
        assert!(FACE_URL.starts_with(&face_origin()));
        assert!(!machine_name().is_empty());
        assert!(matches!(machine_os(), "windows" | "linux" | "macos"));
    }

    #[test]
    fn only_the_face_itself_is_the_face() {
        assert!(is_face_page(&FACE_URL.parse().unwrap()));
        assert!(is_face_page(&format!("{FACE_URL}.html").parse().unwrap()));
        assert!(is_face_page(
            &format!("{FACE_URL}#/agents").parse().unwrap()
        ));
        assert!(!is_face_page(
            &FACE_URL.replace("sandbox", "local").parse().unwrap()
        ));
        assert!(!is_face_page(
            &"https://app.intentic.dev/files/sandbox".parse().unwrap()
        ));
    }

    #[test]
    fn a_computer_with_sandboxes_falls_back_to_them_and_one_without_to_the_offline_page() {
        assert_eq!(
            fallback_for(true, "https://app.intentic.dev", "timeout"),
            FACE_URL
        );
        let page = fallback_for(false, "https://app.intentic.dev", "timeout");
        assert!(
            crate::offline::is_offline_page(&page.parse().unwrap()),
            "{page}"
        );
    }

    /// A dead platform behind Cloudflare answers, with its 530: that is no workspace, and the face stays offered. A
    /// working one answers 200.
    #[test]
    fn a_dead_platforms_answer_is_not_the_workspace_answering() {
        fn serving(status: &'static str) -> String {
            use std::io::{Read, Write};
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            std::thread::spawn(move || {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut asked = [0u8; 1024];
                    let _ = stream.read(&mut asked);
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                    );
                }
            });
            format!("http://127.0.0.1:{port}/")
        }
        assert!(!tauri::async_runtime::block_on(answers(
            &serving("530 Origin Unreachable"),
            PROBE_LIMIT
        )));
        assert!(tauri::async_runtime::block_on(answers(
            &serving("200 OK"),
            PROBE_LIMIT
        )));
        // The start probe only asks whether anything answers: a 530 is left to the load, which a cached editor may win.
        assert!(tauri::async_runtime::block_on(reached(
            &serving("530 Origin Unreachable"),
            PROBE_LIMIT
        )));
    }

    /// Nothing listening is no answer, at once rather than at the deadline.
    #[test]
    fn an_address_nothing_answers_on_is_offline() {
        // Bound and never listening, so a connection is refused. _(2026-11-05) The port used to be freed by dropping a
        // listener, and the test beside this one binds its own servers on port 0: handed the freed port, one of them
        // took this probe into a backlog nobody accepted, and the probe waited out the whole limit._
        let held =
            socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
        held.bind(&std::net::SocketAddr::from(([127, 0, 0, 1], 0)).into())
            .unwrap();
        let port = held.local_addr().unwrap().as_socket().unwrap().port();
        let started = std::time::Instant::now();
        assert!(!tauri::async_runtime::block_on(answers(
            &format!("http://127.0.0.1:{port}/"),
            PROBE_LIMIT
        )));
        assert!(started.elapsed() < PROBE_LIMIT);
    }
}
