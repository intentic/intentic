//! WHERE THE PERSON TALKS TO THEIR ASSISTANT ON INTENTIC OS (2026-12-31), which is an OS to write or talk to. Its desktop is
//! that place, with the apps under it, and Super+Space has the same over whatever is in front ([`super::screen::room`]).
//!
//! WHAT IS WRITTEN IN IS THE HOSTED EDITOR'S: the home conversation of the sandbox this PC came with, in a page that each
//! strip has of its own beside its tabs (the web's `/s/<id>/floating/assistant`). It is no tab: the desktop goes each time
//! something else is in front, and this stays, with what was half written in it.
//!
//! EVERYTHING ELSE THE STRIP'S OWN PAGE DRAWS (web, local/browser/desk/): the picture, the apps, and why the assistant is not
//! there. So a PC with no network, or whose sandbox is still being made, has a desktop. That page says where it has room for
//! this one (stage.rs `RoomPlace`), and this one is told where on the picture that is, and draws its own part of it.

use super::stage::Place;
use super::view::View;
use super::{ask, draw, editor, forget, screen, tell, view, view_of, Ask, Browser, Host};
use crate::own_sandbox;
pub use crate::setup_link::RoomWord;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};

/// Whether its page is there to be seen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Is {
    Coming,
    There,
    /// Nothing came of it: no network, most often. It is tried again by itself.
    Failed,
}

#[derive(Debug)]
pub struct Room {
    page: u32,
    /// The sandbox it was opened for. The person may have gone to another of theirs in it.
    of: String,
    is: Is,
    /// Since it set out for its page last, or that failed, and how long until it is tried again.
    since: Instant,
    within: Duration,
    /// What is being written there, while that is short enough to be the name of something.
    typed: String,
    /// Where it was told that it is.
    told: Option<Place>,
}

/// The same as the strip's page is told of it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shown {
    is: Is,
    /// It is on screen.
    laid: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    typed: String,
}

/// What the strip's page has done with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Does {
    /// It has the keyboard.
    Keys,
    /// It came, and nobody writes on the strip's own page: it has the keyboard, if the person is at that strip.
    Comes,
    /// It is tried again at once.
    Again,
    /// What was written there was the name of something, and that was opened.
    Took,
}

/// Which of the person's sandboxes it can be, the one to open first; none where there is nobody to talk to yet, or the strip
/// of `label` is no monitor's.
pub(super) fn whose(app: &AppHandle, label: &str) -> Vec<String> {
    if !screen::stays(label) {
        return Vec::new();
    }
    let roster = app.state::<AppState>().roster();
    if roster.account.is_none() {
        return Vec::new();
    }
    match own_sandbox::own(app) {
        Some(own) if own.making.is_some() => Vec::new(),
        Some(own) => vec![own.id],
        None => roster.sandboxes.into_iter().map(|entry| entry.id).collect(),
    }
}

/// What `held` is to have now: a page for the first of `whose` once there is room for one, and none for a sandbox that is no
/// longer among them. The page that goes. Pure.
pub(super) fn settle(held: &mut Host, whose: &[String], id: impl FnOnce() -> u32) -> Option<u32> {
    let stays = |room: &Room| whose.contains(&room.of);
    let gone = held.room.take_if(|room| !stays(room)).map(|room| room.page);
    let is_wanted = held.tabs.on_desktop() || held.stage.has_room();
    if let (None, true, Some(of)) = (&held.room, is_wanted, whose.first()) {
        held.room = Some(Room {
            page: id(),
            of: of.clone(),
            is: Is::Coming,
            since: Instant::now(),
            within: COMES_WITHIN,
            typed: String::new(),
            told: None,
        });
    }
    let room = held.room.as_ref();
    let is_there = room.is_some_and(|room| room.is == Is::There);
    held.stage.room_in(room.map(|room| room.page), is_there);
    gone
}

/// Whether the strip of `label` has it otherwise than it is to have now: somebody signed in, or out, or their first sandbox is
/// there.
pub(super) fn is_due(app: &AppHandle, label: &str) -> bool {
    let whose = whose(app, label);
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    hosts.get(label).is_some_and(|host| match &host.room {
        Some(room) => !whose.contains(&room.of),
        None => !whose.is_empty() && host.tabs.on_desktop(),
    })
}

impl Host {
    /// The page the assistant is in here.
    pub(super) fn room_page(&self) -> Option<u32> {
        self.room.as_ref().map(|room| room.page)
    }

    pub(super) fn room_shown(&self) -> Option<Shown> {
        let room = self.room.as_ref()?;
        Some(Shown {
            is: room.is,
            laid: self.stage.shows_room(),
            typed: room.typed.clone(),
        })
    }

    /// Whether that is page `id`, and on screen.
    pub(super) fn shows_room(&self, id: u32) -> bool {
        self.room_page() == Some(id) && self.stage.shows_room()
    }

    /// Where it is on the picture, where it has not heard that yet.
    pub(super) fn tell_room(&mut self) -> Option<(u32, String)> {
        let on = self.stage.room_on();
        let room = self.room.as_mut().filter(|room| room.is == Is::There)?;
        let on = on.filter(|on| room.told != Some(*on))?;
        room.told = Some(on);
        Some((room.page, stands(on)))
    }
}

/// What tells the page where it is on the strip's, by which both draw one picture. Pure.
fn stands(on: Place) -> String {
    let detail = serde_json::json!({
        "is": "stands",
        "x": on.x,
        "y": on.y,
        "width": on.viewport,
        "height": on.tall,
    });
    event(&detail)
}

fn event(detail: &serde_json::Value) -> String {
    format!("window.dispatchEvent(new CustomEvent('intentic-room', {{ detail: {detail} }}));")
}

/* ITS PAGE. */

/// The room of `host`'s, its page made where there is none. On the main thread.
pub(super) fn page(app: &AppHandle, host: &View, place: Option<Place>) -> Option<(u32, View)> {
    let (id, of) = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let room = hosts.get(host.label())?.room.as_ref()?;
        (room.page, room.of.clone())
    };
    if let Some(page) = view_of(app, id) {
        return Some((id, page));
    }
    let page = editor::build(
        app,
        host,
        id,
        address(app, &of)?,
        super::pages::size_at(place),
    )
    .map_err(|error| eprintln!("intentic: the assistant could not be opened: {error}"))
    .ok()?;
    look_after(app, id);
    Some((id, page))
}

fn address(app: &AppHandle, of: &str) -> Option<Url> {
    let base = app.state::<AppState>().app_url();
    Url::parse(&editor::url_at(&base, &path_of(of))).ok()
}

/// The page of sandbox `id` that is nothing but its assistant (the web's `assistantTabPath`). Pure.
fn path_of(id: &str) -> String {
    format!("/s/{id}/floating/assistant")
}

/// How long its page may take to have something to show.
const COMES_WITHIN: Duration = Duration::from_secs(30);
/// How soon one that failed is tried again.
const AGAIN_AFTER: Duration = Duration::from_secs(10);

impl Room {
    /// It sets out for its page now, and has as long as `within` until it is tried again.
    fn sets_out(&mut self, within: Duration) {
        (self.since, self.within) = (Instant::now(), within);
    }

    /// When it is tried again, unless it is there by then.
    fn due(&self) -> Option<Instant> {
        (self.is != Is::There).then(|| self.since + self.within)
    }

    /// The try that was to be over at `due` is, with nothing to show for it: whether it is the last one begun, and another is
    /// to begin.
    fn is_late(&mut self, due: Instant) -> bool {
        let is_last = self.due() == Some(due);
        if is_last {
            self.is = Is::Failed;
            self.sets_out(COMES_WITHIN);
        }
        is_last
    }
}

/// Has page `id` come, by trying again where it did not: a laptop is at its desktop before it is on its network. For the try
/// that began just now, and each of the next ones asks for itself.
fn look_after(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    let due = browser.with_host_of(id, |_, host| host.room.as_ref()?.due());
    let Some(due) = due.flatten() else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep_until(due.into()).await;
        let late = app.state::<Browser>().with_host_of(id, |label, host| {
            let room = host.room.as_mut().filter(|room| room.page == id)?;
            room.is_late(due).then(|| label.to_string())
        });
        if let Some(label) = late.flatten() {
            load(&app, id);
            look_after(&app, id);
            tell(&app, &label);
        }
    });
}

fn load(app: &AppHandle, id: u32) {
    let of = app
        .state::<Browser>()
        .with_host_of(id, |_, host| host.room.as_ref().map(|room| room.of.clone()));
    let (Some(of), Some(page)) = (of.flatten(), view_of(app, id)) else {
        return;
    };
    if let Some(url) = address(app, &of) {
        page.navigate(url);
    }
}

/// What page `id` was is gone, and what comes in its place says so itself; or none does, where it `failed`. Whether it is the
/// assistant's.
pub(super) fn begins(app: &AppHandle, id: u32, failed: bool) -> bool {
    let browser = app.state::<Browser>();
    let was_there = browser.with_host_of(id, |label, host| {
        let room = host.room.as_mut().filter(|room| room.page == id)?;
        let is = if failed { Is::Failed } else { Is::Coming };
        // One that failed is that until it is there, and not at each try.
        let is = if room.is == Is::Failed {
            Is::Failed
        } else {
            is
        };
        let was = std::mem::replace(&mut room.is, is);
        (room.told, room.typed) = (None, String::new());
        let begins_try = failed || was == Is::There;
        if begins_try {
            room.sets_out(if failed { AGAIN_AFTER } else { COMES_WITHIN });
        }
        Some((label.to_string(), begins_try, was != is))
    });
    let Some((label, begins_try, is_news)) = was_there.flatten() else {
        return false;
    };
    if begins_try {
        look_after(app, id);
    }
    if is_news {
        draw(app, &label);
        tell(app, &label);
    }
    true
}

/// Nothing of it is left: its window went, or the sandbox is not the person's any more.
pub(super) fn gone(app: &AppHandle, id: u32) {
    if let Some(page) = view_of(app, id) {
        page.close();
    }
    forget(app, id);
}

/* WHAT IS SAID OF IT. */

/// Page `label` says something of itself, which only the assistant's is heard on.
pub fn said(app: &AppHandle, label: &str, word: RoomWord) {
    let Some(id) = editor::id_of(label) else {
        return;
    };
    let browser = app.state::<Browser>();
    let heard = browser.with_host_of(id, |strip, host| {
        let is_seen = host.stage.shows_room();
        let room = host.room.as_mut().filter(|room| room.page == id)?;
        let is_news = match &word {
            RoomWord::Here => {
                // Another document than the one that was told, for all this side knows.
                (room.is, room.told) = (Is::There, None);
                true
            }
            RoomWord::Typed(text) => std::mem::replace(&mut room.typed, text.clone()) != *text,
            RoomWord::Down | RoomWord::Away => is_seen,
        };
        is_news.then(|| strip.to_string())
    });
    let Some(strip) = heard.flatten() else {
        return;
    };
    match word {
        RoomWord::Here => {
            draw(app, &strip);
            tell(app, &strip);
        }
        RoomWord::Typed(_) => tell(app, &strip),
        RoomWord::Down => ask(app, &strip, Ask::Row),
        RoomWord::Away => view::say(app, &strip, super::ASK_EVENT, Ask::RoomAway),
    }
}

/// What the strip of `label` has done with it.
pub(super) fn does(app: &AppHandle, label: &str, does: Does) {
    let browser = app.state::<Browser>();
    let page = browser.hosts().get(label).and_then(Host::room_page);
    let Some(id) = page else {
        return;
    };
    match does {
        Does::Comes if !screen::has_person(label) => {}
        Does::Keys | Does::Comes => {
            let label = label.to_string();
            super::apart(app, move |app| {
                crate::seams::screen().to_strip(app, &label);
                keys(app, &label);
            });
        }
        Does::Again => {
            let mut hosts = browser.hosts();
            if let Some(room) = hosts.get_mut(label).and_then(|host| host.room.as_mut()) {
                room.sets_out(COMES_WITHIN);
            }
            drop(hosts);
            load(app, id);
            look_after(app, id);
        }
        Does::Took => {
            let mut hosts = browser.hosts();
            if let Some(room) = hosts.get_mut(label).and_then(|host| host.room.as_mut()) {
                room.typed.clear();
            }
            drop(hosts);
            if let Some(page) = view_of(app, id) {
                page.eval(&event(&serde_json::json!({ "is": "took" })));
            }
        }
    }
}

/// The keyboard to where the person writes there, while it is on screen. Whether it is. On the main thread.
pub(super) fn keys(app: &AppHandle, label: &str) -> bool {
    let id = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = hosts.get(label);
        host.filter(|host| host.stage.shows_room())
            .and_then(Host::room_page)
    };
    let Some(page) = id.and_then(|id| view_of(app, id)) else {
        return false;
    };
    page.eval(&event(&serde_json::json!({ "is": "keys" })));
    page.set_focus()
}

/// Whether the assistant is on its way to the desktop of `label` with all it has to show, and has the keyboard once it is
/// there (the web's local/browser/desk/useDesk.ts), so that nothing else is to have it until then.
pub(super) fn comes(app: &AppHandle, label: &str) -> bool {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let room = hosts.get(label).and_then(|host| host.room.as_ref());
    room.is_some_and(|room| room.is == Is::There)
}

#[cfg(test)]
mod tests {
    use super::super::stage::RoomPlace;
    use super::super::tabs::Tab;
    use super::*;

    fn of(ids: &[&str]) -> Vec<String> {
        ids.iter().map(ToString::to_string).collect()
    }

    fn desktop() -> Host {
        let mut host = Host::default();
        host.tabs.with_desktop();
        host.tabs.open(Tab::new(1, ""));
        host
    }

    #[test]
    fn a_strip_has_one_once_its_desktop_was_looked_at_and_keeps_it() {
        let mut host = Host::default();
        host.tabs.with_desktop();
        host.tabs.open(Tab::new(1, "https://example.com/"));
        assert_eq!(settle(&mut host, &of(&["own"]), || 7), None);
        assert_eq!(host.room_page(), None, "nobody looked at it");
        host.tabs.open(Tab::new(2, ""));
        settle(&mut host, &of(&["own"]), || 7);
        assert_eq!(host.room_page(), Some(7));
        host.tabs.select(1);
        settle(&mut host, &of(&["own"]), || 8);
        assert_eq!(host.room_page(), Some(7), "left, it stays as it was");
    }

    #[test]
    fn super_space_makes_one_where_the_desktop_was_never_seen() {
        let mut host = Host::default();
        host.tabs.open(Tab::new(1, "https://example.com/"));
        let at: RoomPlace = serde_json::from_str(
            r#"{ "x": 1.0, "y": 2.0, "width": 300.0, "height": 200.0, "over": true }"#,
        )
        .unwrap();
        host.stage.room_at(Some(at));
        settle(&mut host, &of(&["own"]), || 7);
        assert_eq!(host.room_page(), Some(7));
    }

    #[test]
    fn it_goes_with_the_person_and_stays_for_one_who_has_others() {
        let mut host = desktop();
        settle(&mut host, &of(&["a", "b"]), || 7);
        assert_eq!(settle(&mut host, &of(&["b", "a"]), || 8), None);
        assert_eq!(host.room_page(), Some(7), "their order is no news");
        assert_eq!(settle(&mut host, &[], || 8), Some(7));
        assert_eq!(host.room_page(), None);
        settle(&mut host, &of(&["b"]), || 9);
        assert_eq!(host.room_page(), Some(9));
    }

    #[test]
    fn one_that_does_not_come_is_tried_again_until_it_does() {
        let mut host = desktop();
        settle(&mut host, &of(&["own"]), || 7);
        let room = host.room.as_mut().unwrap();
        let first = room.due().unwrap();
        assert_eq!(first, room.since + COMES_WITHIN);
        assert_eq!((room.is_late(first), room.is), (true, Is::Failed));
        // The next try has as long as the first, on a computer that is slow, and its page failing ends it at once.
        let second = room.due().unwrap();
        assert_eq!(second, room.since + COMES_WITHIN);
        room.sets_out(AGAIN_AFTER);
        assert!(!room.is_late(second), "another began since");
        let third = room.due().unwrap();
        assert!(third < second && room.is_late(third));
        room.is = Is::There;
        assert!(room.due().is_none() && !room.is_late(room.since + COMES_WITHIN));
    }

    #[test]
    fn its_page_hears_where_on_the_picture_it_is_once_for_each_place() {
        let mut host = desktop();
        settle(&mut host, &of(&["own"]), || 7);
        let place: Place = serde_json::from_str(
            r#"{ "x": 0.0, "y": 80.0, "width": 1280.0, "height": 720.0, "viewport": 1280.0, "tall": 800.0 }"#,
        )
        .unwrap();
        let at: RoomPlace =
            serde_json::from_str(r#"{ "x": 0.0, "y": 80.0, "width": 1280.0, "height": 600.0 }"#)
                .unwrap();
        host.stage
            .said(Some(place), Vec::new(), &[1], &[1], &[], &[1]);
        host.stage.room_at(Some(at));
        assert_eq!(host.tell_room(), None, "it is not there to hear it");
        host.room.as_mut().unwrap().is = Is::There;
        let (page, line) = host.tell_room().unwrap();
        assert_eq!(page, 7);
        assert_eq!(
            line,
            r#"window.dispatchEvent(new CustomEvent('intentic-room', { detail: {"height":800.0,"is":"stands","width":1280.0,"x":0.0,"y":80.0} }));"#
        );
        assert_eq!(host.tell_room(), None);
    }

    #[test]
    fn the_page_is_where_the_editor_has_it() {
        const ROUTES: &str = include_str!("../../../../web/src/lib/routes/windowPaths.ts");
        assert_eq!(path_of("abc"), "/s/abc/floating/assistant");
        assert!(ROUTES.contains("/floating/assistant`"));
    }
}
