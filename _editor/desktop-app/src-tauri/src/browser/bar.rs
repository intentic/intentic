//! WHAT A PAGE HAS ON THE BROWSER'S BAR (2026-12-25), after its address: a sandbox says what is to be pressed there for it,
//! and hears the press; a website has the shortcuts its web app manifest names, each an address of its own. A page says
//! which things, never how they look: the browser draws them with controls of its own, so nothing on the bar can pass for
//! what the browser says itself.

use super::stands::same;
use super::tabs::Tab;
use super::{act_on, address, editor, focus_front, tell, view, Act, Browser};
pub use crate::setup_link::bar::Item;
use crate::setup_link::bar::{is_label, MOST};
use serde::Deserialize;
use tauri::{AppHandle, Manager};

/// One of a site's, as its page read it (`@intentic/page-looks`, bar/shortcuts.ts).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Shortcut {
    label: String,
    url: String,
}

/// A site's for its page at `page`: each somewhere on that same site. Pure.
fn items_for(page: &str, shortcuts: Vec<Shortcut>) -> Vec<Item> {
    let site = address::origin(page);
    let own = shortcuts.into_iter().filter(|shortcut| {
        site.is_some() && address::origin(&shortcut.url) == site && is_label(&shortcut.label)
    });
    own.take(MOST)
        .enumerate()
        .map(|(at, Shortcut { label, url })| Item {
            id: format!("shortcut-{at}"),
            label,
            to: Some(url),
            ..Item::default()
        })
        .collect()
}

/// Has `items` on the bar of `tab`, where that is another than it had: whether it is.
pub(super) fn put(tab: &mut Tab, items: Vec<Item>) -> bool {
    let is_news = tab.bar != items;
    tab.bar = items;
    is_news
}

/// Tab `id`'s page, at `page`, says which shortcuts its site has.
pub(super) fn named(app: &AppHandle, id: u32, page: &str, shortcuts: Vec<Shortcut>) {
    let told = app.state::<Browser>().with_host_of(id, |label, host| {
        let tab = host
            .tabs
            .get_mut(id)
            .filter(|tab| tab.drawn.is_none() && same(&tab.url, page))?;
        put(tab, items_for(page, shortcuts)).then(|| label.to_string())
    });
    if let Some(label) = told.flatten() {
        tell(app, &label);
    }
}

/// What tab `id` of window `host` has there as `item` was pressed: a site's leads there, and a sandbox's page hears of it
/// and has the keyboard.
pub(super) fn press(app: &AppHandle, host: &str, id: u32, item: &str) {
    let pressed = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let tab = hosts.get(host).and_then(|host| host.tabs.get(id));
        tab.and_then(|tab| tab.bar.iter().find(|own| own.id == item).cloned())
    };
    let Some(pressed) = pressed else {
        return;
    };
    if let Some(url) = pressed.to {
        act_on(app, host, Act::Navigate { id, url });
    } else if let Some(page) = view::of(app, &editor::label(id)) {
        page.eval(&script_of(&pressed.id));
        focus_front(app, host);
    }
}

/// What tells a sandbox's page that `id`, a word (setup_link/bar.rs `is_word`), was pressed. Pure.
fn script_of(id: &str) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent('intentic-bar-press', {{ detail: {{ id: '{id}' }} }}));"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setup_link::bar::items_of;

    #[test]
    fn a_sites_lead_nowhere_but_to_itself() {
        let named = |label: &str, url: &str| Shortcut {
            label: label.into(),
            url: url.into(),
        };
        let items = items_for(
            "https://a.test/home",
            vec![
                named("New post", "https://a.test/compose"),
                named("Elsewhere", "https://b.test/"),
                named("App", "intentic://shell"),
                named("two\nlines", "https://a.test/x"),
                named("Search", "https://a.test/search"),
            ],
        );
        let to: Vec<_> = items
            .iter()
            .map(|item| (item.id.as_str(), item.label.as_str(), item.to.as_deref()))
            .collect();
        assert_eq!(
            to,
            [
                ("shortcut-0", "New post", Some("https://a.test/compose")),
                ("shortcut-1", "Search", Some("https://a.test/search")),
            ]
        );
        // Where it leads is for the app to know.
        assert_eq!(
            serde_json::to_string(&items[0]).unwrap(),
            r#"{"id":"shortcut-0","label":"New post"}"#
        );
        // And a page cannot say it of one of a sandbox's.
        let said = r#"[{"id":"a","label":"A","to":"https://b.test/"}]"#;
        assert_eq!(items_of(said).unwrap()[0].to, None);
        assert_eq!(
            items_for("about:blank", vec![named("A", "about:blank")]),
            []
        );
    }

    #[test]
    fn a_press_is_said_by_the_items_word() {
        assert!(script_of("agents").contains("id: 'agents'"));
    }
}
