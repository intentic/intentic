//! What a sandbox's page says it has on the browser's bar (`window?do=bar`): which things, never how they look. The browser
//! draws them (browser/bar.rs).
//!
//! It says data and nothing else: no markup, no style, no address, no picture, and a glyph only by its name. Everything is
//! bounded, and what does not hold is refused whole, so the bar never shows half of what a page meant.

use serde::{Deserialize, Serialize};

/// More than this many is a page's own bar, which is drawn in the page.
pub const MOST: usize = 12;
const LONGEST: usize = 60;
/// The longest thing said at once, before it is read at all.
const MOST_SAID: usize = 16 * 1024;
/// What one thing holds of parts: the bars of a reading, the switches in a field.
const MOST_PARTS: usize = 8;
/// What is chosen between, which can be the people of a team.
const MOST_CHOICES: usize = 40;
/// What a field holds, which a page has nothing to say about past.
pub const LONGEST_TEXT: usize = 500;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    /// What the page calls it, said back as it is pressed.
    pub id: String,
    /// One of the editor's own glyphs by its name; one it does not know, or none, is drawn as its label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub label: String,
    /// What it does, on a hover, where its label does not say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Its label stands beside its glyph, where there is room.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub named: bool,
    /// How many of it wait for the person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// It is what the page shows now.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on: bool,
    /// In the middle of the bar, which the address makes room for; the rest stands after the address.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub centre: bool,
    /// It cannot be pressed now.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub off: bool,
    /// How it stands, where that is worth a colour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<Tone>,
    /// It is written in, which only what is in the middle has room for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<Field>,
    /// It is read: a bar for each.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub gauges: Vec<Gauge>,
    /// One of these is chosen.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<Choice>,
    /// Where a site's or a program's leads: no page is told that one was pressed.
    #[serde(skip)]
    pub to: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tone {
    Good,
    Warn,
    Bad,
}

/// What is written in, the person's words in it theirs while they write: the page says which of them it has `heard`, and its
/// own stand there only once that is the last (web, local/browser/bar/heldText.ts).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Field {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub heard: u32,
    /// What it says while it is empty; its label where the page has nothing else to say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// How many were found, or which of them this is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tally: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub busy: bool,
    /// What it finds is a list under it in the page, which the arrow down goes into with the keyboard.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub into: bool,
    /// The switches in it, each a few letters or a glyph.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub toggles: Vec<Choice>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gauge {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub label: String,
    /// The reading in words.
    pub value: String,
    /// How full, of a hundred.
    pub full: u8,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub label: String,
    /// What it does, where its label is too short to say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on: bool,
}

pub fn is_word(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= 40
        && word
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// Whether nothing in `text` changes how what stands beside it is read: no line of its own, and no turning of the text's
/// direction, which would write the browser's words backwards.
pub fn is_plain(text: &str) -> bool {
    !text.chars().any(|letter| {
        letter.is_control()
            || matches!(letter, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{2028}' | '\u{2029}')
    })
}

pub fn is_label(label: &str) -> bool {
    !label.trim().is_empty() && label.chars().count() <= LONGEST && is_plain(label)
}

/// Whether `text` could be the name of something, or is nothing.
pub fn is_name(text: &str) -> bool {
    text.is_empty() || is_label(text)
}

/// Whether `text` is something to be written in a field there.
pub fn is_text(text: &str) -> bool {
    text.chars().count() <= LONGEST_TEXT && is_plain(text)
}

impl Item {
    fn holds(&self) -> bool {
        // It is one thing: read, written in or chosen from.
        let kinds = [
            self.field.is_some(),
            !self.gauges.is_empty(),
            !self.choices.is_empty(),
        ];
        is_word(&self.id)
            && self.icon.as_deref().is_none_or(is_word)
            && is_label(&self.label)
            && self.title.as_deref().is_none_or(is_label)
            && kinds.into_iter().filter(|kind| *kind).count() <= 1
            && self
                .field
                .as_ref()
                .is_none_or(|field| self.centre && field.holds())
            && self.gauges.len() <= MOST_PARTS
            && self.gauges.iter().all(Gauge::holds)
            && all_hold(&self.choices, MOST_CHOICES)
    }
}

impl Field {
    fn holds(&self) -> bool {
        let said = [&self.hint, &self.tally];
        is_text(&self.text)
            && said.into_iter().flatten().all(|said| is_label(said))
            && all_hold(&self.toggles, MOST_PARTS)
    }
}

impl Gauge {
    fn holds(&self) -> bool {
        self.icon.as_deref().is_none_or(is_word)
            && is_label(&self.label)
            && is_label(&self.value)
            && self.full <= 100
    }
}

fn all_hold(choices: &[Choice], most: usize) -> bool {
    let holds = |choice: &Choice| {
        is_word(&choice.id)
            && choice.icon.as_deref().is_none_or(is_word)
            && is_label(&choice.label)
            && choice.title.as_deref().is_none_or(is_label)
    };
    choices.len() <= most && choices.iter().all(holds)
}

/// What a sandbox says it has there, whole or not at all.
pub fn items_of(said: &str) -> Option<Vec<Item>> {
    if said.len() > MOST_SAID {
        return None;
    }
    let items: Vec<Item> = serde_json::from_str(said).ok()?;
    let is_own = |at: usize| items[..at].iter().all(|item| item.id != items[at].id);
    let in_middle = items.iter().filter(|item| item.centre).count();
    let holds = items.len() <= MOST && in_middle <= 1 && items.iter().all(Item::holds);
    (holds && (0..items.len()).all(is_own)).then_some(items)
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
            one("a", "robot", "gnp.\u{202e}exe"),
            one("a", "robot", &"x".repeat(LONGEST + 1)),
            "{}".to_string(),
            " ".repeat(MOST_SAID) + "[]",
        ] {
            assert_eq!(items_of(&said), None, "{said}");
        }
        let many: Vec<_> = (0..=MOST)
            .map(|at| serde_json::json!({ "id": format!("a{at}"), "icon": "robot", "label": "A" }))
            .collect();
        assert_eq!(items_of(&serde_json::json!(many).to_string()), None);
        // Which of two was pressed could not be told.
        assert_eq!(
            items_of(r#"[{"id":"a","label":"A"},{"id":"a","label":"B"}]"#),
            None
        );
    }

    #[test]
    fn what_is_written_in_read_and_chosen_from_is_said_the_same_way() {
        let said = r#"[{"id":"find","icon":"search","label":"Find","centre":true,"field":{"text":"rust","heard":4,"hint":"Find a file","tally":"2 of 9","into":true,"toggles":[{"id":"case","label":"Aa","title":"Match case","on":true}]}},{"id":"machine","label":"Resources","tone":"warn","gauges":[{"icon":"microchip","label":"CPU","value":"41%","full":41}]},{"id":"whose","label":"Whose","choices":[{"id":"mine","label":"Mine","on":true},{"id":"all","label":"All"}]}]"#;
        assert_eq!(
            serde_json::to_string(&items_of(said).unwrap()).unwrap(),
            said
        );
    }

    #[test]
    fn a_part_that_does_not_hold_takes_the_whole_with_it() {
        let with = |part: serde_json::Value| {
            let mut item = serde_json::json!({ "id": "a", "label": "A", "centre": true });
            for (name, value) in part.as_object().unwrap() {
                item[name] = value.clone();
            }
            serde_json::json!([item]).to_string()
        };
        let toggles: Vec<_> = (0..=MOST_PARTS)
            .map(|at| serde_json::json!({ "id": format!("t{at}"), "label": "T" }))
            .collect();
        for part in [
            serde_json::json!({ "field": { "text": "x".repeat(LONGEST_TEXT + 1) } }),
            serde_json::json!({ "field": { "text": "a\nb" } }),
            serde_json::json!({ "field": { "hint": "" } }),
            serde_json::json!({ "field": { "toggles": toggles } }),
            serde_json::json!({ "field": { "toggles": [{ "id": "T", "label": "T" }] } }),
            serde_json::json!({ "gauges": [{ "label": "CPU", "value": "1", "full": 101 }] }),
            serde_json::json!({ "gauges": [{ "label": "CPU", "value": "1", "full": -1 }] }),
            serde_json::json!({ "gauges": [{ "icon": "a b", "label": "CPU", "value": "1", "full": 1 }] }),
            serde_json::json!({ "choices": [{ "id": "a", "label": "\u{7}" }] }),
            serde_json::json!({ "choices": [{ "id": "a", "label": "A" }], "field": {} }),
            serde_json::json!({ "tone": "red" }),
            serde_json::json!({ "title": "two\nlines" }),
        ] {
            assert_eq!(items_of(&with(part.clone())), None, "{part}");
        }
        assert!(items_of(&with(serde_json::json!({ "field": {} }))).is_some());
        // There is one middle, and a field stands nowhere else.
        assert_eq!(items_of(r#"[{"id":"a","label":"A","field":{}}]"#), None);
        assert_eq!(
            items_of(
                r#"[{"id":"a","label":"A","centre":true},{"id":"b","label":"B","centre":true}]"#
            ),
            None
        );
    }
}
