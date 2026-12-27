//! A PAGE THAT SEES THE SCREEN (2026-12-27). It was let see it by the person (permissions.rs), and from then until it stops,
//! every window of the browser says so in a row under its address bar and can end it: the page that watches is seldom the
//! one in front.
//!
//! The engine says when a page is given a picture and when it has none any more, but the camera's and the screen's are one to
//! it. Where a page may have both, its own tracks are asked which is still going.

use super::super::permissions::{self, Permission};
use super::super::view::{self, View};
use super::super::{pages, tell, Browser};
use super::protocol::{call, PAGE};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const LOOKS_EVERY: Duration = Duration::from_secs(2);

/// How long the engine takes to say that a page has no picture any more.
const ENDS_WITHIN: Duration = Duration::from_secs(1);

/// The tracks of the screen that still go, out of all the page's.
const OF_THE_SCREEN: &str = "function () { return [...this].filter((track) => track.readyState === 'live' && /^(screen|window)/.test(track.getSettings().deviceId ?? '')); }";
const HOW_MANY: &str =
    "function () { return this.filter((track) => track.readyState === 'live').length; }";
/// The page is told as Chrome tells it where the person ends it there, which an end of the page's own making is not.
const END: &str = "function () { for (const track of this) { track.stop(); track.dispatchEvent(new Event('ended')); } }";

/// Who sees the screen, as the browser's page is told.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Sharing {
    tab: u32,
    /// The site, by its origin.
    site: String,
    /// It was let, and has begun.
    #[serde(skip)]
    is_on: bool,
}

impl Sharing {
    pub fn is_of(&self, tab: u32) -> bool {
        self.tab == tab
    }
}

#[derive(Default)]
pub struct Shares {
    now: Mutex<Vec<Sharing>>,
    /// The pages that have a picture of any kind.
    watching: Mutex<HashSet<u32>>,
}

impl Shares {
    fn now(&self) -> MutexGuard<'_, Vec<Sharing>> {
        self.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn watching(&self) -> MutexGuard<'_, HashSet<u32>> {
        self.watching.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn shown(&self) -> Vec<Sharing> {
        self.now().iter().filter(|one| one.is_on).cloned().collect()
    }
}

fn tell_all(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let labels: Vec<String> = browser.hosts().keys().cloned().collect();
    for label in labels {
        tell(app, &label);
    }
}

/// The person let `site`, in tab `id`, see the screen.
pub fn let_see(app: &AppHandle, id: u32, site: &str) {
    let browser = app.state::<Browser>();
    let shares = &browser.engine.sharing;
    // It has the camera already, so the engine will not say that it began.
    let is_on = shares.watching().contains(&id);
    {
        let mut now = shares.now();
        now.retain(|one| one.tab != id);
        now.push(Sharing {
            tab: id,
            site: site.to_string(),
            is_on,
        });
    }
    if is_on {
        begun(app, id);
    }
}

/// The page of tab `id`, or a window it opened, is given a picture, or has none any more.
pub fn watches(app: &AppHandle, id: u32, on: bool) {
    let browser = app.state::<Browser>();
    let shares = &browser.engine.sharing;
    if !on {
        shares.watching().remove(&id);
        return end(app, id);
    }
    shares.watching().insert(id);
    let has_begun = shares
        .now()
        .iter_mut()
        .find(|one| one.tab == id && !one.is_on)
        .is_some_and(|one| {
            one.is_on = true;
            true
        });
    if has_begun {
        begun(app, id);
    }
}

/// Tab `id` begins another document, or is gone.
pub fn ended(app: &AppHandle, id: u32) {
    app.state::<Browser>().engine.sharing.watching().remove(&id);
    end(app, id);
}

fn end(app: &AppHandle, id: u32) {
    let was_on = {
        let browser = app.state::<Browser>();
        let mut now = browser.engine.sharing.now();
        let was_on = now.iter().any(|one| one.tab == id && one.is_on);
        now.retain(|one| one.tab != id);
        was_on
    };
    if was_on {
        tell_all(app);
    }
}

fn is_on(app: &AppHandle, id: u32) -> bool {
    let browser = app.state::<Browser>();
    let now = browser.engine.sharing.now();
    now.iter().any(|one| one.tab == id && one.is_on)
}

fn begun(app: &AppHandle, id: u32) {
    tell_all(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LOOKS_EVERY).await;
        let site = {
            let browser = app.state::<Browser>();
            let now = browser.engine.sharing.now();
            let one = now.iter().find(|one| one.tab == id && one.is_on);
            one.map(|one| one.site.clone())
        };
        // With the screen alone, the engine says when it ends, whatever the page would have us think.
        let has_camera = site
            .is_some_and(|site| permissions::any_allowed(&app, id, &site, &[Permission::Camera]));
        let Some(tracks) = tracks(&app, id).await.filter(|_| has_camera) else {
            return;
        };
        // allow(product-polling): the engine says nothing of the end of one picture of two; only while a page has both
        while is_on(&app, id) {
            if on_each(&app, id, &tracks, HOW_MANY).await == Some(json!(0)) {
                return end(&app, id);
            }
            tokio::time::sleep(LOOKS_EVERY).await;
        }
    });
}

/// The engine's name for the page's own tracks of the screen, where it has any.
async fn tracks(app: &AppHandle, id: u32) -> Option<Value> {
    let kind = json!({ "expression": "MediaStreamTrack.prototype" });
    let mut kind = call(app, id, PAGE, "Runtime.evaluate", kind)
        .heard()
        .await
        .ok()?;
    let every = json!({ "prototypeObjectId": kind["result"]["objectId"].take() });
    let mut every = call(app, id, PAGE, "Runtime.queryObjects", every)
        .heard()
        .await
        .ok()?;
    let of = json!({
        "objectId": every["objects"]["objectId"].take(),
        "functionDeclaration": OF_THE_SCREEN,
    });
    let mut of = call(app, id, PAGE, "Runtime.callFunctionOn", of)
        .heard()
        .await
        .ok()?;
    let tracks = of["result"]["objectId"].take();
    (on_each(app, id, &tracks, HOW_MANY).await? != json!(0)).then_some(tracks)
}

/// What `code` answers of `tracks`.
async fn on_each(app: &AppHandle, id: u32, tracks: &Value, code: &str) -> Option<Value> {
    let given = json!({ "objectId": tracks, "functionDeclaration": code, "returnByValue": true });
    let mut said = call(app, id, PAGE, "Runtime.callFunctionOn", given)
        .heard()
        .await
        .ok()?;
    Some(said["result"]["value"].take())
}

/// The person ends it. A page whose tracks are not to be had is loaded again, which ends it for certain.
pub fn stop(page: &View, id: u32) {
    let app = page.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let has_ended = match tracks(&app, id).await {
            Some(tracks) => {
                on_each(&app, id, &tracks, END).await;
                on_each(&app, id, &tracks, HOW_MANY).await == Some(json!(0))
            }
            None => false,
        };
        let has_camera = has_ended && {
            let browser = app.state::<Browser>();
            let site = browser.engine.sharing.shown();
            site.iter().any(|one| {
                one.tab == id
                    && permissions::any_allowed(&app, id, &one.site, &[Permission::Camera])
            })
        };
        if has_camera {
            return end(&app, id);
        }
        tokio::time::sleep(ENDS_WITHIN).await;
        if is_on(&app, id) {
            if let Some(page) = view::of(&app, &pages::label(id)) {
                page.reload();
            }
        }
    });
}
