//! What a sandbox's page says it has on the browser's bar (`window?do=bar`): which things, never how they look. The browser
//! draws them (browser/bar.rs).

use serde::{Deserialize, Serialize};

/// More than this many is a page's own bar, which is drawn in the page.
pub const MOST: usize = 6;
const LONGEST: usize = 60;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    /// What the page calls it, said back as it is pressed.
    pub id: String,
    /// One of the editor's own glyphs by its name; one it does not know, or none, is drawn as its label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub label: String,
    /// How many of it wait for the person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// It is what the page shows now.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on: bool,
    /// Where a site's leads: no page is told that one was pressed.
    #[serde(skip)]
    pub to: Option<String>,
}

pub fn is_word(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= 40
        && word
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

pub fn is_label(label: &str) -> bool {
    !label.trim().is_empty()
        && label.chars().count() <= LONGEST
        && !label.chars().any(char::is_control)
}

/// What a sandbox says it has there, whole or not at all.
pub fn items_of(said: &str) -> Option<Vec<Item>> {
    let items: Vec<Item> = serde_json::from_str(said).ok()?;
    let is_item = |item: &Item| {
        is_word(&item.id) && item.icon.as_deref().is_none_or(is_word) && is_label(&item.label)
    };
    (items.len() <= MOST && items.iter().all(is_item)).then_some(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_says_what_it_has_there_and_not_how_it_looks() {
        let said = r#"[{"id":"agents","icon":"robot","label":"Agents","count":2,"on":true},{"id":"new-chat","icon":"plus","label":"New chat"}]"#;
        let items = items_of(said).unwrap();
        assert_eq!((items[0].count, items[0].on), (Some(2), true));
        assert_eq!(serde_json::to_string(&items).unwrap(), said);
        assert_eq!(items_of("[]"), Some(Vec::new()));
    }

    #[test]
    fn what_is_no_such_thing_is_not_taken() {
        let one = |id: &str, icon: &str, label: &str| {
            serde_json::json!([{ "id": id, "icon": icon, "label": label }]).to_string()
        };
        assert!(items_of(&one("a", "robot", "Agents")).is_some());
        for said in [
            one("", "robot", "Agents"),
            one("a'b", "robot", "Agents"),
            one("a'}));alert(1);//", "robot", "Agents"),
            one("a", "<svg>", "Agents"),
            one("a", "robot", "  "),
            one("a", "robot", "two\nlines"),
            one("a", "robot", &"x".repeat(LONGEST + 1)),
            "{}".to_string(),
        ] {
            assert_eq!(items_of(&said), None, "{said}");
        }
        let many: Vec<_> = (0..=MOST)
            .map(|at| serde_json::json!({ "id": format!("a{at}"), "icon": "robot", "label": "A" }))
            .collect();
        assert_eq!(items_of(&serde_json::json!(many).to_string()), None);
    }
}
