//! What is installed in a sandbox the person pinned, as a page of the editor's says it (`intentic://apps`). The browser keeps
//! it and offers it on a new tab (browser/pinned_apps.rs).

use super::bar::{self, is_label, is_word};
use super::is_roster_image;
use serde::{Deserialize, Serialize};

/// What an app is known by at a glance: its picture, or its first letter on its colour.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mark {
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    /// The letter is dark: white would not read on that colour.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dark: bool,
}

/// One of the other things an app is opened with: a private window, a new message. The bar has them while a window of the
/// app's is in front (browser/programs.rs).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Command {
    /// What the sandbox knows it by.
    pub id: String,
    pub label: String,
}

/// One app of a sandbox's, as a new tab draws it and opens it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Installed {
    /// What the sandbox opens it by.
    pub key: String,
    pub name: String,
    pub mark: Mark,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub running: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<Command>,
}

/// The most one link says of a sandbox: more than a row of icons is any use for.
const MOST: usize = 48;

/// Whether `app` is in the shape the sandbox contract gives it (schemas/native-apps.ts). Pure.
fn is_app(app: &Installed) -> bool {
    let is_key = (1..=300).contains(&app.key.len())
        && app
            .key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._@:+-".contains(&byte));
    let is_color = app
        .mark
        .color
        .strip_prefix('#')
        .is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()));
    is_key && is_color && (1..=200).contains(&app.name.len())
}

/// `apps`' `list`, a JSON array of [`Installed`]: one out of shape is dropped alone, a picture out of shape leaves the letter,
/// and a command the bar would not take is left out. Pure.
pub(crate) fn list_of(json: &str) -> Option<Vec<Installed>> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(json).ok()?;
    let apps = rows
        .into_iter()
        .filter_map(|row| serde_json::from_value::<Installed>(row).ok())
        .filter(is_app)
        .map(|mut app| {
            app.mark.image = app.mark.image.filter(|image| is_roster_image(image));
            app.commands
                .retain(|command| is_word(&command.id) && is_label(&command.label));
            app.commands.truncate(bar::MOST);
            app
        });
    Some(apps.take(MOST).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_keeps_the_apps_it_can_read_and_draws_a_letter_for_a_picture_it_cannot() {
        let told = r##"[
            {"key":"debian:gimp","name":"GIMP","mark":{"color":"#5c5543","image":"data:image/png;base64,AA=="},"running":true},
            {"key":"debian:code","name":"Code","mark":{"color":"#0078d4","image":"https://a.test/x.png","dark":true},"where":"desktop"},
            {"key":"debian:mail","name":"Mail","mark":{"color":"#0a84ff"},"commands":[
                {"id":"compose","label":"New message"},{"id":"a b","label":"X"},{"id":"spoof","label":"gnp.\u202eexe"}]},
            {"key":"debian:../x","name":"X","mark":{"color":"#000000"}},
            {"key":"debian:y","name":"Y","mark":{"color":"red"}},
            {"name":"nothing"}
        ]"##;
        let apps = list_of(told).unwrap();
        assert_eq!(
            serde_json::to_value(&apps).unwrap(),
            serde_json::json!([
                {"key":"debian:gimp","name":"GIMP","mark":{"color":"#5c5543","image":"data:image/png;base64,AA=="},"running":true},
                {"key":"debian:code","name":"Code","mark":{"color":"#0078d4","dark":true}},
                {"key":"debian:mail","name":"Mail","mark":{"color":"#0a84ff"},"commands":[{"id":"compose","label":"New message"}]},
            ])
        );
        assert_eq!(list_of("{}"), None, "not a list");
        let many = serde_json::to_string(&vec![&apps[1]; MOST + 1]).unwrap();
        assert_eq!(list_of(&many).unwrap().len(), MOST);
    }
}
