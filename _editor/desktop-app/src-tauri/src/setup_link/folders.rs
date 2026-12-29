//! The folders of the sandbox this computer came with, as a page of the editor's says them (`intentic://folders`). The browser
//! keeps them and offers them on a new tab (browser/own_folders.rs).

use super::bar::is_plain;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    /// From the root of its files down, as an address has it.
    pub path: String,
    /// The person put it on a new tab.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// They open files out of it again and again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub often: bool,
}

/// The most of them that are kept, for typing the name of one: whoever has more says the ones nearest the root.
const MOST: usize = 400;
const LONGEST: usize = 300;

/// Whether `path` stays under the root it is counted from, and reads as what it is. Pure.
fn is_inside(path: &str) -> bool {
    path.chars().count() <= LONGEST
        && is_plain(path)
        && !path.contains('\\')
        && path
            .split('/')
            .all(|part| !part.trim().is_empty() && part != "." && part != "..")
}

/// `folders`' `list`, a JSON array of [`Folder`]: one out of shape is dropped alone. Pure.
pub(crate) fn list_of(json: &str) -> Option<Vec<Folder>> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(json).ok()?;
    let folders = rows
        .into_iter()
        .filter_map(|row| serde_json::from_value::<Folder>(row).ok())
        .filter(|folder| is_inside(&folder.path));
    Some(folders.take(MOST).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_keeps_the_folders_under_the_root_and_drops_the_rest_one_by_one() {
        let told = r#"[
            {"path":"Invoices/2026","pinned":true},
            {"path":"Zdjęcia z wakacji","often":true,"size":3},
            {"path":"notes"},
            {"path":""}, {"path":"/etc"}, {"path":"a//b"}, {"path":"a/../../etc"}, {"path":"./a"}, {"path":"a\\b"},
            {"path":"gnp.\u202eexe"}, {"path":"a\nb"}, {"path":7}, {"pinned":true}
        ]"#;
        assert_eq!(
            serde_json::to_value(list_of(told).unwrap()).unwrap(),
            serde_json::json!([
                {"path":"Invoices/2026","pinned":true},
                {"path":"Zdjęcia z wakacji","often":true},
                {"path":"notes"},
            ])
        );
        assert_eq!(list_of("{}"), None, "not a list");
        let folder = |path: String| Folder {
            path,
            ..Folder::default()
        };
        let many: Vec<_> = (0..=MOST).map(|at| folder(at.to_string())).collect();
        let many = serde_json::to_string(&many).unwrap();
        assert_eq!(list_of(&many).unwrap().len(), MOST);
        let long = serde_json::to_string(&[folder("x".repeat(LONGEST + 1))]).unwrap();
        assert_eq!(list_of(&long), Some(Vec::new()));
    }
}
