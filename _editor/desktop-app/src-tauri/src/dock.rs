//! THE DOCK OF INTENTIC OS'S SCREEN (2026-12-26): glass along its bottom, with the views and the apps of whatever the reader
//! put there, each a press away from anything. The bottom of the screen is given up for it (dock/window.rs), so there is
//! none at all until something is in it, and none again once nothing is.
//!
//! What is in it is said here and nowhere else: the sandboxes the person pinned (browser/pinned.rs) are another matter, and
//! either can be without the other. A [`Resource`] is of a kind, of which there is one so far.
//!
//! What a resource has to go to its own page says (`intentic://dock`, the web's shell/dockOffer.ts), whenever that changes.
//! It is kept, so the dock is whole as the computer starts, before any page of it is up.

#[cfg(target_os = "linux")]
mod window;
/// Only Intentic OS's screen has one ([`here`]).
#[cfg(not(target_os = "linux"))]
mod window {
    use tauri::{AppHandle, WebviewWindow};
    pub(super) const STRIP: u32 = 0;
    pub(super) fn put_up(_app: &AppHandle) {}
    pub(super) fn take_down(_app: &AppHandle) {}
    pub(super) fn has_room(_has: bool) {}
    pub(crate) fn arranged(_app: &AppHandle) {}
    pub(super) fn reach(_window: &WebviewWindow, _height: u32, _holds: bool) {}
}

pub(crate) use window::arranged;
#[cfg(target_os = "linux")]
pub(crate) use window::keyboard_went;

use crate::browser::editor::Listed;
use crate::browser::{editor, screen, view};
use crate::labels::DOCK;
use crate::setup_link::dock::{Offer, Opens, Program, View};
use crate::state::{read_json, write_json, AppState};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const EVENT: &str = "desktop://dock";
const OVER_EVENT: &str = "desktop://dock-over";
#[cfg(target_os = "linux")]
const POINTER_EVENT: &str = "desktop://dock-pointer";

/// Whether this screen can have one.
pub(crate) fn here() -> bool {
    cfg!(target_os = "linux") && crate::os::kiosk() && std::env::var_os("SWAYSOCK").is_some()
}

/* WHAT IS IN IT. */

/// Something kept in the dock.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Resource {
    Sandbox { id: String },
}

/// As `dock.json` has it.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Held {
    /// In the reader's own order.
    #[serde(default, deserialize_with = "known")]
    kept: Vec<Resource>,
    /// By the sandbox it is of, in the dock or not: one put there has its views at once.
    #[serde(default)]
    offers: BTreeMap<String, Offer>,
}

/// Those of a kind this app knows: a later one may have kept others.
fn known<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<Resource>, D::Error> {
    let rows = Vec::<Value>::deserialize(from)?;
    Ok(rows
        .into_iter()
        .filter_map(|row| serde_json::from_value(row).ok())
        .collect())
}

impl Held {
    /// Has `resource` there, at place `to` or where it is, at the end where it is not yet.
    fn keep(&mut self, resource: Resource, to: Option<usize>) {
        let at = self.kept.iter().position(|kept| *kept == resource);
        if let Some(at) = at {
            self.kept.remove(at);
        }
        let to = to.or(at).unwrap_or(self.kept.len()).min(self.kept.len());
        self.kept.insert(to, resource);
    }

    /// What `sandbox` has from now on, each where it was said; whether that is another than it had.
    fn hear(
        &mut self,
        sandbox: &str,
        views: Option<Vec<View>>,
        apps: Option<Vec<Program>>,
    ) -> bool {
        let had = self.offers.get(sandbox).cloned().unwrap_or_default();
        let has = Offer {
            views: views.unwrap_or_else(|| had.views.clone()),
            apps: apps.unwrap_or_else(|| had.apps.clone()),
        };
        let is_news = had != has;
        self.offers.insert(sandbox.to_string(), has);
        is_news
    }
}

static HELD: LazyLock<Mutex<Option<Held>>> = LazyLock::new(Mutex::default);

fn file(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    Some(dir.join("dock.json"))
}

/// `work` on what is in it, read first where it has not been.
fn with_held<T>(app: &AppHandle, work: impl FnOnce(&mut Held) -> T) -> T {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    work(held.get_or_insert_with(|| {
        file(app)
            .and_then(|path| read_json(&path))
            .unwrap_or_default()
    }))
}

/// [`with_held`], and kept as it is then.
fn change<T>(app: &AppHandle, work: impl FnOnce(&mut Held) -> T) -> T {
    with_held(app, |held| {
        let did = work(held);
        if let Some(path) = file(app) {
            write_json(&path, held);
        }
        did
    })
}

/// Whether sandbox `id` is in it.
pub(crate) fn has(app: &AppHandle, id: &str) -> bool {
    with_held(app, |held| {
        held.kept
            .iter()
            .any(|Resource::Sandbox { id: kept }| kept == id)
    })
}

/// Has sandbox `id` there, where the pointer that let go of it was, or at the end; or no longer.
pub(crate) fn turn(app: &AppHandle, id: String, on: bool) {
    let to = over().take().and_then(|over| over.to);
    let _ = app.emit_to(DOCK, OVER_EVENT, Value::Null);
    let listed = editor::rows(app).iter().any(|row| row.id == id);
    if !here() || (on && !listed) {
        return;
    }
    let resource = Resource::Sandbox { id };
    let docked = change(app, |held| {
        if on {
            held.keep(resource, to);
        } else {
            held.kept.retain(|kept| *kept != resource);
        }
        docked_script(&held.kept)
    });
    for page in editor::pages_up(app) {
        page.eval(&docked);
    }
    // Each new tab and each strip offers the other of the two from now on; and that tells the dock itself.
    editor::retell(app);
}

/// What the pages of the sandboxes hear of which are in it: only of those are the apps read. Pure.
fn docked_script(kept: &[Resource]) -> String {
    let ids: Vec<&str> = kept
        .iter()
        .map(|Resource::Sandbox { id }| id.as_str())
        .collect();
    let detail = serde_json::json!(ids);
    format!("window.dispatchEvent(new CustomEvent('intentic-docked', {{ detail: {detail} }}));")
}

/// The page `from` says what `sandbox` has to go to, and hears which sandboxes are in it.
pub(crate) fn heard(
    app: &AppHandle,
    from: Option<&str>,
    sandbox: &str,
    views: Option<Vec<View>>,
    apps: Option<Vec<Program>>,
) {
    let sandboxes = app.state::<AppState>().roster().sandboxes;
    let is_listed = |id: &str| sandboxes.iter().any(|entry| entry.id == id);
    if !here() || !is_listed(sandbox) {
        return;
    }
    // Written only where it says something new: a page says it all again each time it loads.
    if with_held(app, |held| held.hear(sandbox, views, apps)) {
        change(app, |held| held.offers.retain(|id, _| is_listed(id)));
        changed(app);
    }
    if let Some(page) = from.and_then(|label| view::of(app, label)) {
        page.eval(&with_held(app, |held| docked_script(&held.kept)));
    }
}

/* CARRIED OVER IT: a sandbox on its way there under a pointer that another window's page has. */

struct Over {
    id: String,
    /// The place it would have, as the dock's own page says of where the pointer is.
    to: Option<usize>,
}

static OVER: Mutex<Option<Over>> = Mutex::new(None);

fn over() -> MutexGuard<'static, Option<Over>> {
    OVER.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Sandbox `id` is over it at `x` of the screen's width, or nothing is any more.
pub(crate) fn carried(app: &AppHandle, id: Option<String>, x: f64) {
    let row = id.and_then(|id| editor::rows(app).into_iter().find(|row| row.id == id));
    let was = {
        let mut over = over();
        let was = over.take();
        *over = row.as_ref().map(|row| Over {
            to: was
                .as_ref()
                .filter(|was| was.id == row.id)
                .and_then(|was| was.to),
            id: row.id.clone(),
        });
        was
    };
    if was.is_none() && row.is_none() {
        return;
    }
    let said = row.map(
        |row| serde_json::json!({ "id": row.id, "name": row.name, "image": row.image, "x": x }),
    );
    let _ = app.emit_to(DOCK, OVER_EVENT, said);
}

/* AS IT IS DRAWN. */

/// One resource with all it has.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct Shown {
    resource: Resource,
    #[serde(flatten)]
    listed: Listed,
    /// It has a tab on the screen's strip, and that is the one in front.
    open: bool,
    front: bool,
    #[serde(flatten)]
    offer: Offer,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Drawn {
    /// How high the strip along the bottom of its window is, over which it is seen through.
    strip: u32,
    resources: Vec<Shown>,
}

/// What is in it that the account still lists: the rest stays kept, and is there again with whose it is.
fn now(app: &AppHandle) -> Drawn {
    let (open, front) = screen::sandboxes_up(app);
    let mut rows = editor::rows(app);
    let resources = with_held(app, |held| {
        held.kept
            .iter()
            .filter_map(|resource| {
                let Resource::Sandbox { id } = resource;
                let at = rows.iter().position(|row| row.id == *id)?;
                let open = open.contains(id);
                let mut offer = held.offers.get(id).cloned().unwrap_or_default();
                // Nobody has said since its page went.
                offer.apps.iter_mut().for_each(|app| app.running &= open);
                let mut listed = rows.swap_remove(at);
                // Those a new tab offers of one the person pinned: here its own page says which.
                listed.apps.clear();
                Some(Shown {
                    resource: resource.clone(),
                    listed,
                    open,
                    front: front.as_deref() == Some(id),
                    offer,
                })
            })
            .collect()
    });
    Drawn {
        strip: window::STRIP,
        resources,
    }
}

/// Its page has drawn it, so the bottom of the screen is its own.
static UP: AtomicBool = AtomicBool::new(false);

/// How much of the screen's bottom it has now; none where a screen has no dock.
pub(crate) fn room() -> Option<u32> {
    let room = if UP.load(Ordering::SeqCst) {
        window::STRIP
    } else {
        0
    };
    here().then_some(room)
}

/// Something it draws may be another now: it is drawn again, once for whatever changed together.
pub(crate) fn changed(app: &AppHandle) {
    static DUE: AtomicBool = AtomicBool::new(false);
    if !here() || DUE.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    // Never at once: whoever says so may be holding what this reads.
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            DUE.store(false, Ordering::SeqCst);
            draw(&handle);
        });
    });
}

/// On the main thread.
fn draw(app: &AppHandle) {
    static LAST: Mutex<Option<Drawn>> = Mutex::new(None);
    let drawn = now(app);
    if drawn.resources.is_empty() {
        window::take_down(app);
        takes_room(app, false);
    } else {
        window::put_up(app);
    }
    let mut last = LAST.lock().unwrap_or_else(PoisonError::into_inner);
    if last.as_ref() != Some(&drawn) {
        let _ = app.emit_to(DOCK, EVENT, &drawn);
        *last = Some(drawn);
    }
}

fn takes_room(app: &AppHandle, takes: bool) {
    if UP.swap(takes, Ordering::SeqCst) != takes {
        window::has_room(takes);
        // The pictures behind the new tab and This computer go on under it.
        editor::retell(app);
    }
}

/// Before the first window is up: whatever is in it has its room from the start, so nothing over it moves as it comes.
pub(crate) fn start(app: &AppHandle) {
    if !here() {
        return;
    }
    if !now(app).resources.is_empty() {
        UP.store(true, Ordering::SeqCst);
        window::has_room(true);
    }
    changed(app);
}

/* WHAT ITS PAGE ASKS. */

fn is_its(window: &WebviewWindow) -> Result<(), String> {
    (window.label() == DOCK)
        .then_some(())
        .ok_or_else(|| "Only the dock asks this.".to_string())
}

#[tauri::command]
pub async fn dock_state(window: WebviewWindow) -> Result<Drawn, String> {
    is_its(&window)?;
    Ok(now(window.app_handle()))
}

/// It is drawn: the screen makes room for it.
#[tauri::command]
pub async fn dock_drawn(window: WebviewWindow) -> Result<(), String> {
    is_its(&window)?;
    let app = window.app_handle();
    if !now(app).resources.is_empty() {
        takes_room(app, true);
    }
    Ok(())
}

/// The pointer is its page's up to `height` from the bottom of the screen, and over that whatever is there; the keyboard is
/// too where it `holds` it, as a menu does, and otherwise stays with the window that had it.
#[tauri::command]
pub async fn dock_reach(window: WebviewWindow, height: u32, holds: bool) -> Result<(), String> {
    is_its(&window)?;
    let app = window.app_handle().clone();
    app.run_on_main_thread(move || window::reach(&window, height, holds))
        .map_err(|error| error.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Press {
    /// The resource itself, as it was left.
    Open {
        resource: Resource,
    },
    View {
        resource: Resource,
        page: String,
    },
    App {
        resource: Resource,
        key: String,
    },
    Move {
        resource: Resource,
        to: usize,
    },
    Remove {
        resource: Resource,
    },
    /// Where what is carried over it would go.
    Slot {
        to: Option<usize>,
    },
}

#[tauri::command]
pub async fn dock_press(window: WebviewWindow, press: Press) -> Result<(), String> {
    is_its(&window)?;
    let app = window.app_handle();
    match press {
        Press::Open {
            resource: Resource::Sandbox { id },
        } => screen::show_sandbox(app, &editor::path_of(&id)),
        Press::View {
            resource: Resource::Sandbox { id },
            page,
        } => {
            if !crate::setup_link::is_page_path(&page) {
                return Err("The dock has no such view.".into());
            }
            screen::show_sandbox(app, &format!("/s/{id}/{page}"));
        }
        Press::App {
            resource: Resource::Sandbox { id },
            key,
        } => open_program(app, &id, &key)?,
        Press::Move { resource, to } => {
            change(app, |held| held.keep(resource, Some(to)));
            changed(app);
        }
        Press::Remove {
            resource: Resource::Sandbox { id },
        } => turn(app, id, false),
        Press::Slot { to } => {
            if let Some(over) = over().as_mut() {
                over.to = to;
            }
        }
    }
    Ok(())
}

/// App `key` of sandbox `id`, where it opens for whoever sits here: a window of its own on this screen, which its sandbox's
/// page asks for, or a tab. With no such page up the tab asks, and goes again (the web's features/desktop/AppWindow.vue).
fn open_program(app: &AppHandle, id: &str, key: &str) -> Result<(), String> {
    let program = with_held(app, |held| {
        let offer = held.offers.get(id)?;
        offer.apps.iter().find(|app| app.key == key).cloned()
    });
    let program = program.ok_or("The dock has no such app.")?;
    if program.opens == Opens::Screen && editor::tells(app, id, &opened_script(key)) {
        return Ok(());
    }
    screen::show_app(app, id, key, &program.path(id));
    Ok(())
}

/// What a sandbox's page hears as app `key` of it was pressed here. Pure.
fn opened_script(key: &str) -> String {
    let detail = serde_json::json!({ "key": key });
    format!("window.dispatchEvent(new CustomEvent('intentic-dock-open', {{ detail: {detail} }}));")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(id: &str) -> Resource {
        Resource::Sandbox { id: id.into() }
    }

    fn view(page: &str) -> View {
        serde_json::from_value(serde_json::json!({ "page": page, "label": page })).unwrap()
    }

    #[test]
    fn a_resource_goes_to_the_end_or_where_it_is_let_go() {
        let mut held = Held::default();
        for id in ["a", "b", "c"] {
            held.keep(sandbox(id), None);
        }
        held.keep(sandbox("d"), Some(1));
        assert_eq!(held.kept, ["a", "d", "b", "c"].map(sandbox));
        held.keep(sandbox("a"), Some(3));
        assert_eq!(held.kept, ["d", "b", "c", "a"].map(sandbox));
        held.keep(sandbox("b"), None);
        assert_eq!(held.kept, ["d", "b", "c", "a"].map(sandbox), "as it was");
        held.keep(sandbox("d"), Some(40));
        assert_eq!(held.kept, ["b", "c", "a", "d"].map(sandbox));
    }

    #[test]
    fn what_a_page_leaves_out_stays_as_it_was() {
        let mut held = Held::default();
        assert!(held.hear("a", Some(vec![view("agents")]), None));
        assert!(!held.hear("a", Some(vec![view("agents")]), None));
        assert!(!held.hear("a", None, Some(Vec::new())));
        assert_eq!(held.offers["a"].views, [view("agents")]);
        assert!(held.hear("a", Some(Vec::new()), None));
    }

    #[test]
    fn a_kind_a_later_app_kept_is_passed_over() {
        let held: Held = serde_json::from_str(
            r#"{ "kept": [{ "kind": "device", "id": "x" }, { "kind": "sandbox", "id": "a" }] }"#,
        )
        .unwrap();
        assert_eq!(held.kept, [sandbox("a")]);
        assert!(held.offers.is_empty());
    }

    #[test]
    fn an_apps_key_ends_no_script() {
        assert!(opened_script("a' }));alert(1)//\"").contains(r#"{"key":"a' }));alert(1)//\""}"#));
    }
}
