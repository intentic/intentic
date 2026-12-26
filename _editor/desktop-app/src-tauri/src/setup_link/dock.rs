//! What a sandbox has to go to, as its page says it (`intentic://dock`): the views its rail holds, and the apps on it. The
//! dock of Intentic OS's screen keeps them (dock.rs) and draws each with a glyph of the editor's own by its name or with a
//! picture that came with it.

use super::bar::is_word;
use super::{is_page_path, is_roster_image, is_shown_text};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// The most of either one page may say.
const MOST: usize = 40;
const LONGEST: usize = 80;

/// A page of a sandbox's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct View {
    /// Its path below the sandbox: `agents`, `ext/komodo/main`.
    pub page: String,
    pub label: String,
    /// A glyph of the editor's by its name; with none, or one this app does not know, its first letters are drawn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// Where an app opens for whoever sits here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Opens {
    /// On this screen, in windows of its own.
    Screen,
    Tab,
    /// A tab too, of an app that would open on the screen of the computer it is on, where nobody is.
    Desktop,
}

/// An app on a sandbox.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Program {
    /// What its sandbox knows it by.
    pub key: String,
    pub name: String,
    pub color: String,
    /// Its picture; with none, its first letter on its colour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub running: bool,
    pub opens: Opens,
}

impl Program {
    /// Where a tab shows it, in sandbox `id` (the web's workbench/browsers/appTab.ts).
    pub(crate) fn path(&self, id: &str) -> String {
        let mut asked = url::form_urlencoded::Serializer::new(String::new());
        asked
            .append_pair("app", &self.key)
            .append_pair("name", &self.name);
        if self.opens == Opens::Desktop {
            asked.append_pair("where", "desktop");
        }
        format!("/s/{id}/floating/app?{}", asked.finish())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Offer {
    #[serde(default)]
    pub(crate) views: Vec<View>,
    #[serde(default)]
    pub(crate) apps: Vec<Program>,
}

fn is_view(view: &View) -> bool {
    is_page_path(&view.page)
        && is_shown_text(&view.label, LONGEST)
        && view.icon.as_deref().is_none_or(is_word)
}

fn is_color(color: &str) -> bool {
    color.strip_prefix('#').is_some_and(|digits| {
        digits.len() == 6 && digits.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

fn is_program(app: &Program) -> bool {
    is_shown_text(&app.key, 200)
        && is_shown_text(&app.name, LONGEST)
        && is_color(&app.color)
        && app.image.as_deref().is_none_or(is_roster_image)
}

/// The list `json` is, less the rows out of shape, which say nothing of the others. Pure.
fn list_of<T: DeserializeOwned>(json: &str, is_one: impl Fn(&T) -> bool) -> Option<Vec<T>> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(json).ok()?;
    let known = rows
        .into_iter()
        .filter_map(|row| serde_json::from_value(row).ok());
    Some(known.filter(is_one).take(MOST).collect())
}

pub(crate) fn views_of(json: &str) -> Option<Vec<View>> {
    list_of(json, is_view)
}

pub(crate) fn programs_of(json: &str) -> Option<Vec<Program>> {
    list_of(json, is_program)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_page_names_views_of_its_own_alone() {
        let said = json!([
            { "page": "agents", "label": "Agents", "icon": "robot" },
            { "page": "ext/komodo/main", "label": "Komodo" },
            { "page": "../b/agents", "label": "Out of it" },
            { "page": "https://a.test/", "label": "A site" },
            { "page": "run", "label": "Run", "icon": "<svg>" },
            { "page": "run", "label": "" },
            { "label": "Nowhere" },
        ]);
        let views = views_of(&said.to_string()).unwrap();
        let pages: Vec<_> = views.iter().map(|view| view.page.as_str()).collect();
        assert_eq!(pages, ["agents", "ext/komodo/main"]);
        assert_eq!(views_of("{}"), None);
    }

    #[test]
    fn an_app_is_drawn_with_what_it_came_with() {
        let app = |color: &str, image: Option<&str>| {
            json!([{ "key": "debian:gimp", "name": "GIMP", "color": color, "image": image, "opens": "tab" }])
                .to_string()
        };
        let known = |said: &str| programs_of(said).unwrap().len();
        assert_eq!(known(&app("#8c564b", None)), 1);
        assert_eq!(
            known(&app("#8c564b", Some("data:image/png;base64,AA=="))),
            1
        );
        assert_eq!(known(&app("red;position:fixed", None)), 0);
        assert_eq!(known(&app("#8c564b", Some("https://a.test/x.png"))), 0);
    }

    #[test]
    fn a_tab_opens_an_app_by_its_key() {
        let mut app = Program {
            key: "flatpak:org.gimp.GIMP".into(),
            name: "GIMP & friends".into(),
            color: "#8c564b".into(),
            image: None,
            running: false,
            opens: Opens::Tab,
        };
        assert_eq!(
            app.path("box_2"),
            "/s/box_2/floating/app?app=flatpak%3Aorg.gimp.GIMP&name=GIMP+%26+friends"
        );
        app.opens = Opens::Desktop;
        assert!(app.path("box_2").ends_with("&where=desktop"));
    }
}
