//! WHAT A PAGE HAS ON THE BROWSER'S BAR (2026-12-25), beside its address: a sandbox says what is pressed, written in, read
//! and chosen from there for it, and hears what the person does with it; a website has the shortcuts its web app manifest
//! names, each an address of its own; and a program's window has what else that is opened with (programs.rs). A page says
//! which things, never how they look: the browser draws them with controls of its own, so nothing on the bar can pass for
//! what the browser says itself.
//!
//! WHO MAY SAY WHAT. A sandbox's page says it by a link only Intentic's own pages are heard on (setup_link.rs), and its tab
//! alone has it. A website never has a field there: what is typed in the browser's own bar is typed to the browser, and a
//! site that could draw one would be asking for a password in the browser's name. What a page is told is what was done to a
//! thing it has there now, each word of it checked against that thing, and never a key typed anywhere else on the bar.
//! What a thing opens is drawn in the page, under where it was pressed ([`Under`]).

use super::stands::same;
use super::tabs::Tab;
use super::{
    act_on, address, editor, focus_front, programs, tell, view, Act, Ask, Browser, ASK_EVENT,
};
pub use crate::setup_link::bar::Item;
use crate::setup_link::bar::{is_label, is_text, Choice};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// The most of a site's: its shortcuts are after its address, never a bar of its own.
const MOST_OF_A_SITE: usize = 6;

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
    own.take(MOST_OF_A_SITE)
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
    let browser = app.state::<Browser>();
    let told = browser.with_host_of(id, |label, host| {
        let tab = host
            .tabs
            .get_mut(id)
            .filter(|tab| tab.drawn.is_none() && same(&tab.url, page))?;
        let is_news = put(tab, items_for(page, shortcuts));
        if host.private.is_none() {
            browser.folds().sees(tab);
        }
        is_news.then(|| label.to_string())
    });
    if let Some(label) = told.flatten() {
        tell(app, &label);
    }
}

/// What the person did with one of them, where it is more than a press.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Said {
    /// Its field reads this now, the `nth` thing written in it.
    Text { text: String, nth: u32 },
    /// A key of a list was pressed in its field, with Shift where `back`.
    Key {
        key: ListKey,
        #[serde(default)]
        back: bool,
    },
    /// One of its choices, or of the switches in its field.
    Choice { choice: String },
    /// Its field has the keyboard, which the page asked for ([`wants_keys`]).
    Keys,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ListKey {
    Enter,
    Up,
    Down,
}

/// Where what was pressed stands over the page, as parts of the page's own width: the page has a scale of its own.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
pub struct Under {
    from: f64,
    to: f64,
}

impl Under {
    fn within(self) -> Option<Under> {
        let part = |at: f64| at.is_finite().then(|| at.clamp(0.0, 1.0));
        let (from, to) = (part(self.from)?, part(self.to)?);
        (from <= to).then_some(Under { from, to })
    }
}

/// Whether `said` is something that can be done with `item`. Pure.
fn is_of(item: &Item, said: Option<&Said>) -> bool {
    let has = |choices: &[Choice], id: &str| choices.iter().any(|choice| choice.id == id);
    match (said, &item.field) {
        _ if item.off => false,
        (None, field) => field.is_none(),
        (Some(Said::Text { text, .. }), Some(_)) => is_text(text),
        (Some(Said::Key { .. } | Said::Keys), Some(_)) => true,
        (Some(Said::Choice { choice }), Some(field)) => has(&field.toggles, choice),
        (Some(Said::Choice { choice }), None) => has(&item.choices, choice),
        _ => false,
    }
}

/// What tab `id` of window `host` has there as `item` was pressed, or as something else was `said` with it: a site's leads
/// there, a program's to a tab beside it, and a sandbox's page hears of it, and has the keyboard where nothing is being
/// written.
pub(super) fn press(
    app: &AppHandle,
    host: &str,
    id: u32,
    item: &str,
    said: Option<&Said>,
    under: Option<Under>,
) {
    let tab = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        hosts.get(host).and_then(|host| host.tabs.get(id)).cloned()
    };
    let Some(mut tab) = tab else {
        return;
    };
    programs::equip(app, std::slice::from_mut(&mut tab));
    let mut own = tab.bar.into_iter();
    let Some(pressed) = own.find(|own| own.id == item && is_of(own, said)) else {
        return;
    };
    if let Some(url) = pressed.to {
        if tab.program.is_some() {
            return editor::open_next_to(app, id, &url);
        }
        act_on(app, host, Act::Navigate { id, url });
        return;
    }
    if said == Some(&Said::Keys) {
        if let Some(strip) = view::of(app, host) {
            strip.set_focus();
        }
        return;
    }
    if let Some(page) = view::of(app, &editor::label(id)) {
        page.eval(&script_of(&pressed.id, said, under.and_then(Under::within)));
        if pressed.field.is_none() {
            focus_front(app, host);
        }
    }
}

/// What tells a sandbox's page what was done with its `id`. What was typed is in it, so all of it rides as JSON, which is a
/// JavaScript literal: nothing typed can end the statement. Pure.
fn script_of(id: &str, said: Option<&Said>, under: Option<Under>) -> String {
    let mut detail = serde_json::json!({ "id": id });
    if let Some(said) = said {
        detail["said"] = serde_json::json!(said);
    }
    if let Some(under) = under {
        detail["under"] = serde_json::json!(under);
    }
    format!("window.dispatchEvent(new CustomEvent('intentic-bar-press', {{ detail: {detail} }}));")
}

/// The page `label` wants the keyboard in the field it has there as `item`: a key of its own was pressed for it. Heard only of
/// the page in front, in the window the person is at, and the strip says no while they write in the address
/// (web, local/browser/bar/barKeys.ts): no page can have what is typed for the browser typed to it.
pub fn wants_keys(app: &AppHandle, label: &str, item: &str) {
    let Some(id) = editor::id_of(label) else {
        return;
    };
    let host = app.state::<Browser>().with_host_of(id, |host_label, host| {
        let tab = host.tabs.get(id).filter(|_| host.tab() == Some(id))?;
        let mut own = tab.bar.iter();
        own.any(|own| own.id == item && own.field.is_some())
            .then(|| host_label.to_string())
    });
    if let Some(host) = host.flatten() {
        if view::sight(app, &host).is_some_and(|sight| sight.focused) {
            view::say(app, &host, ASK_EVENT, Ask::Field);
        }
    }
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
        assert_eq!(
            script_of("agents", None, None),
            r#"window.dispatchEvent(new CustomEvent('intentic-bar-press', { detail: {"id":"agents"} }));"#
        );
    }

    #[test]
    fn what_was_typed_stays_a_text_in_what_the_page_is_told() {
        let text = r#"'"}));alert(1);// \ </script>"#;
        let said = Said::Text {
            text: text.into(),
            nth: 3,
        };
        let script = script_of("find", Some(&said), None);
        let detail = script
            .strip_prefix("window.dispatchEvent(new CustomEvent('intentic-bar-press', { detail: ")
            .and_then(|rest| rest.strip_suffix(" }));"))
            .unwrap();
        let read: serde_json::Value = serde_json::from_str(detail).unwrap();
        assert_eq!(
            read,
            serde_json::json!({ "id": "find", "said": { "is": "text", "text": text, "nth": 3 } })
        );
    }

    #[test]
    fn a_page_hears_only_what_can_be_done_with_what_it_has_there() {
        let items = items_of(
            r#"[{"id":"find","label":"Find","centre":true,"field":{"toggles":[{"id":"case","label":"Aa"}]}},{"id":"whose","label":"Whose","choices":[{"id":"mine","label":"Mine"}]},{"id":"new","label":"New"},{"id":"no","label":"No","off":true}]"#,
        )
        .unwrap();
        let [find, whose, new, off] = items.as_slice() else {
            panic!("four of them");
        };
        let choice = |choice: &str| Said::Choice {
            choice: choice.into(),
        };
        let text = |text: &str| Said::Text {
            text: text.into(),
            nth: 1,
        };
        assert!(is_of(find, Some(&text("a"))) && !is_of(find, Some(&text("a\nb"))));
        assert!(is_of(find, Some(&choice("case"))) && !is_of(find, Some(&choice("mine"))));
        assert!(is_of(find, Some(&Said::Keys)) && !is_of(find, None));
        assert!(is_of(whose, Some(&choice("mine"))) && is_of(whose, None));
        assert!(is_of(new, None) && !is_of(new, Some(&text("a"))));
        assert!(!is_of(new, Some(&Said::Keys)) && !is_of(off, None));
    }

    #[test]
    fn where_it_was_pressed_is_within_the_page() {
        let under = |from, to| Under { from, to }.within();
        assert_eq!(under(-0.5, 2.0), Some(Under { from: 0.0, to: 1.0 }));
        assert_eq!(under(0.6, 0.4), None);
        assert_eq!(under(f64::NAN, 1.0), None);
    }
}
