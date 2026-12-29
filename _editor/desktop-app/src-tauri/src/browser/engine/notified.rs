//! A SITE'S NOTIFICATION, PRESSED, brings the site up. The system draws it and hands the press to the engine, which knows of
//! no tabs: it tells the page that put it up, and what that page does about it (`focus()`) goes nowhere. So whose it was is
//! heard here, in one of three ways:
//!
//! - its page is there: each document says so of its own ([`PUTS_UP`]);
//! - a worker of the site's asks for one of its pages (`Word::Wants`);
//! - the page is gone, or the worker opens another (`Word::Stray`), for which the engine had a window of Chrome's own.

use super::super::tabs::{Tab, Tabs};
use super::super::{accounts, act_on, address, asking, moving, open_link, screen, Act, Browser};
use super::protocol::{bind, call, world};
use intentic_browser_wire::Profile;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url};

/// The world of a document's own that says it, and what it says it by.
const WORLD: &str = "intentic-notified";
pub const SAY: &str = "intenticNotified";

/// What a document begins with in that world: it is handed something by the page's ([`PUTS_UP`]) that nobody else has, and
/// hears the presses on it. What it says them by it is given once the document is there ([`hears`]).
const HEARS: &str = "addEventListener('intentic-notified', (event) => {
    event.stopImmediatePropagation();
    event.relatedTarget.addEventListener('press', () => globalThis.intenticNotified?.(''));
}, { capture: true, once: true });";

/// And in the page's, which alone has the notifications the site puts up. A site finds nothing of this that it could press by
/// itself, nor anything that would tell this browser from another of the same. It is said before the site hears of the
/// press, whose own answer may be another tab in front of this one.
const PUTS_UP: &str = "(() => {
    const own = globalThis.Notification;
    if (own === undefined || !isSecureContext) return;
    const { apply, construct } = Reflect;
    const { addEventListener: listen, dispatchEvent: send } = EventTarget.prototype;
    const Said = Event;
    const between = document.createComment('');
    dispatchEvent(new MouseEvent('intentic-notified', { relatedTarget: between }));
    const pressed = (event) => { if (event.isTrusted) apply(send, between, [new Said('press')]); };
    const value = new Proxy(own, { construct(of, given, by) {
        const made = construct(of, given, by);
        apply(listen, made, ['click', pressed]);
        return made;
    } });
    const as = { value, writable: true, enumerable: false, configurable: true };
    Object.defineProperty(own.prototype, 'constructor', as);
    Object.defineProperty(globalThis, 'Notification', as);
})();";

/// Has the documents of `session` say it: in this order, for the first has to be there for what the second hands over.
pub fn begin(app: &AppHandle, id: u32, session: &str) {
    for given in [
        json!({ "source": HEARS, "worldName": WORLD }),
        json!({ "source": PUTS_UP }),
    ] {
        let method = "Page.addScriptToEvaluateOnNewDocument";
        call(app, id, session, method, given);
    }
}

/// Hears `frame`'s document, which `session` has now.
pub fn hears(app: &AppHandle, id: u32, session: &str, frame: Value) {
    let (app, session) = (app.clone(), session.to_string());
    tauri::async_runtime::spawn(async move {
        if let Ok(world) = world(&app, id, &session, frame, WORLD).await {
            bind(&app, id, &session, &world, SAY);
        }
    });
}

/// Tab `id` in front, in its window, which comes before every other.
pub fn come(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    let label = browser.with_host_of(id, |label, _| label.to_string());
    if let Some(label) = label {
        act_on(app, &label, Act::Select { id });
        moving::raise(app, &label);
    }
}

/// `url` was to have a window of Chrome's own, with `profile`: it is a tab's here. No page is Chrome's own list of who may
/// notify, which a press on a notification's Settings leads to: that is on the address bar of the site's tab.
pub fn stray(app: &AppHandle, profile: Option<Profile>, url: &str) {
    let Some(url) = address::web(url) else {
        if let Some(label) = asking::newest_window(app) {
            moving::raise(app, &label);
        }
        return;
    };
    let is_private = profile == Some(Profile::Private);
    let account = match profile {
        Some(Profile::Account(id)) => Some(id),
        _ => None,
    };
    let (there, window) = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let its = hosts
            .iter()
            .filter(|(_, host)| host.private.is_some() == is_private);
        let there = its
            .clone()
            .find_map(|(_, host)| tab_of(&host.tabs, &url, account).map(|tab| tab.id));
        (there, its.map(|(label, _)| label.clone()).next())
    };
    match (there, window) {
        (Some(id), _) => come(app, id),
        // Nowhere else, for the page would be told who is signed in outside.
        (None, Some(label)) if is_private || account.is_some() => {
            let act = Act::Open {
                url: Some(url.to_string()),
                beside: None,
                account: Some(account.unwrap_or(accounts::USUAL)),
            };
            act_on(app, &label, act);
            moving::raise(app, &label);
        }
        (None, None) if is_private || account.is_some() => {}
        _ if crate::machine::kiosk() => screen::open_page(app, &url),
        _ => open_link(app, url),
    }
}

/// The tab of `tabs` that is on the site `url` names, where it names no more than the site: the one in front, or else the
/// last; signed in with `account` as whoever put the notification up. Pure.
fn tab_of<'a>(tabs: &'a Tabs, url: &Url, account: Option<u32>) -> Option<&'a Tab> {
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    let is_on = |tab: &&Tab| {
        let is_there = Url::parse(&tab.url).is_ok_and(|at| at.origin() == url.origin());
        tab.is_site() && tab.account == account && is_there
    };
    let front = tabs.active().and_then(|id| tabs.get(id)).filter(is_on);
    front.or_else(|| tabs.list().iter().rfind(is_on))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_two_worlds_of_a_document_know_each_other_by_the_same_names() {
        for script in [HEARS, PUTS_UP] {
            assert_eq!(script.matches("'intentic-notified'").count(), 1);
            assert_eq!(script.matches("'press'").count(), 1);
        }
        assert!(HEARS.contains(&format!("globalThis.{SAY}?.")));
        assert!(!PUTS_UP.contains(SAY), "the page has no way to say it");
    }

    #[test]
    fn a_site_is_gone_back_to_where_it_has_a_tab_and_a_page_of_it_is_opened() {
        let mut tabs = Tabs::default();
        for (id, url) in [
            (1, "https://mail.test/inbox#1"),
            (2, "https://mail.test/sent"),
            (3, "http://mail.test/"),
            (4, "https://news.test/"),
        ] {
            tabs.open(Tab::new(id, url));
        }
        let at = |tabs: &Tabs, url: &str, account: Option<u32>| {
            tab_of(tabs, &Url::parse(url).unwrap(), account).map(|tab| tab.id)
        };
        let on = |tabs: &Tabs, url: &str| at(tabs, url, None);
        assert_eq!(on(&tabs, "https://mail.test"), Some(2), "the last");
        tabs.select(1);
        assert_eq!(on(&tabs, "https://mail.test/"), Some(1), "the one in front");
        assert_eq!(on(&tabs, "https://mail.test:8443/"), None);
        assert_eq!(on(&tabs, "https://mail.test/letter/7"), None);
        assert_eq!(on(&tabs, "https://mail.test/?letter=7"), None);
        let work = Tab {
            account: Some(3),
            ..Tab::new(5, "https://mail.test/")
        };
        tabs.open(work);
        assert_eq!(at(&tabs, "https://mail.test", Some(3)), Some(5));
        assert_ne!(on(&tabs, "https://mail.test"), Some(5), "another account's");
        assert_eq!(at(&tabs, "https://mail.test", Some(4)), None);
    }
}
