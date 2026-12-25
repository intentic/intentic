//! THE WINDOWS OF APPS THAT RUN ON THIS COMPUTER (2026-12-25). What a sandbox here starts draws its own window on Intentic
//! OS's screen (shell/places.rs, which knows whose each is by sway's word), and no page is in it. Each is on every strip as
//! what was taken out of it is: named, with its sandbox's logo, brought forward and closed from there.

use serde::Serialize;
use serde_json::Value;
use std::sync::{Mutex, PoisonError};
use tauri::{AppHandle, Manager};

use super::Browser;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Native {
    /// sway's name for it.
    pub window: i64,
    /// Its sandbox as the person's list has it, where it is on that list.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<String>,
    pub name: String,
    /// It has the keyboard.
    pub front: bool,
}

static OPEN: Mutex<Vec<Native>> = Mutex::new(Vec::new());

pub(super) fn open() -> Vec<Native> {
    OPEN.lock().unwrap_or_else(PoisonError::into_inner).clone()
}

/// The ones there are now.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn heard(app: &AppHandle, now: Vec<Native>) {
    {
        let mut open = OPEN.lock().unwrap_or_else(PoisonError::into_inner);
        if *open == now {
            return;
        }
        *open = now;
    }
    let strips: Vec<String> = app
        .state::<Browser>()
        .hosts()
        .iter()
        .filter(|(_, host)| host.out.is_none() && host.private.is_none())
        .map(|(label, _)| label.clone())
        .collect();
    for strip in strips {
        super::tell(app, &strip);
    }
}

fn is_open(window: i64) -> bool {
    open().iter().any(|native| native.window == window)
}

/// Window `window` where the reader is, in front, with the keyboard.
pub(super) fn raise(window: i64) {
    if !is_open(window) {
        return;
    }
    super::afloat::among(|_, tree| {
        super::afloat::say(&raising(tree, window));
        Some(())
    });
}

pub(super) fn close(window: i64) {
    if is_open(window) {
        super::afloat::say(&format!("[con_id={window}] kill"));
    }
}

/// One left on another of sway's workspaces comes here, over what is on this one, as sway would otherwise share the screen
/// out anew for it: to go there instead would leave the strip that was pressed. Pure.
fn raising(tree: &Value, window: i64) -> String {
    let on = format!("[con_id={window}]");
    if here(tree).is_some_and(|here| holds(here, &|node| node["id"].as_i64() == Some(window))) {
        return format!("{on} focus");
    }
    format!("{on} floating enable, move container to workspace current, focus")
}

fn within(node: &Value) -> impl Iterator<Item = &Value> {
    ["nodes", "floating_nodes"]
        .into_iter()
        .filter_map(|key| node[key].as_array())
        .flatten()
}

fn holds(node: &Value, is: &dyn Fn(&Value) -> bool) -> bool {
    is(node) || within(node).any(|inner| holds(inner, is))
}

/// The workspace on screen: the one that has the keyboard, or whose window has. Pure.
fn here(tree: &Value) -> Option<&Value> {
    if tree["type"] == "workspace" {
        return holds(tree, &|node| node["focused"] == true).then_some(tree);
    }
    within(tree).find_map(here)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn one_on_another_workspace_comes_to_the_strip_that_was_pressed() {
        let tree = json!({"type": "root", "nodes": [{"type": "output", "nodes": [
            {"type": "workspace", "id": 1, "nodes": [{"id": 11, "focused": true}], "floating_nodes": [{"id": 12}]},
            {"type": "workspace", "id": 2, "nodes": [{"id": 21, "focused": false}]},
        ]}]});
        assert_eq!(raising(&tree, 12), "[con_id=12] focus");
        assert_eq!(
            raising(&tree, 21),
            "[con_id=21] floating enable, move container to workspace current, focus"
        );
    }

    #[test]
    fn the_strip_reads_one_as_a_window_of_a_sandbox_by_name() {
        let native = Native {
            window: 7,
            sandbox: None,
            name: "Blender".into(),
            front: true,
        };
        assert_eq!(
            serde_json::to_value(&native).unwrap(),
            json!({"window": 7, "name": "Blender", "front": true})
        );
    }
}
