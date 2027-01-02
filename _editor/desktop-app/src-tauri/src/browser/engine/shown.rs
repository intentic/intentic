//! WHETHER A PASSWORD CAN BE READ ON A PAGE OF THE ENGINE'S (shown_passwords.rs), said by a script in every document of it
//! and every frame (`_devices/page-looks/src/shown`), a sandbox's page and a file's among them.

use super::protocol::{bind, call, say, world};
use crate::shown_passwords;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::AppHandle;

/// The world of a document's own that says it, and what it says it by.
const WORLD: &str = "intentic-shown";
pub const SAY: &str = "intenticShownSay";

fn place(id: u32) -> String {
    format!("page {id}")
}

/// Has the documents of `session` say it, and the one there is as well where it has `begun`.
pub fn begin(app: &AppHandle, id: u32, session: &str, begun: bool) {
    if let Some(script) = shown_passwords::script(app) {
        let given = json!({ "source": script, "worldName": WORLD, "runImmediately": begun });
        let method = "Page.addScriptToEvaluateOnNewDocument";
        call(app, id, session, method, given);
    }
}

/// `frame` of `session` has a new document: what the one before showed is gone, and this one is heard.
pub fn hears(app: &AppHandle, id: u32, session: &str, frame: Value) {
    if !crate::machine::is_intentic_os() {
        return;
    }
    if let Some(frame) = frame.as_str() {
        shown_passwords::says(&place(id), frame, false);
    }
    let (app, session) = (app.clone(), session.to_string());
    tauri::async_runtime::spawn(async move {
        if let Ok(world) = world(&app, id, &session, frame.clone(), WORLD).await {
            bind(&app, id, &session, &world, SAY);
            let heard = format!("globalThis.intenticShownHeard?.({frame})");
            say(&app, id, &session, &world, &heard);
        }
    });
}

#[derive(Deserialize)]
struct Said {
    frame: String,
    shown: bool,
}

/// A document of page `id` said `text`.
pub fn heard(id: u32, text: &str) {
    if let Ok(said) = serde_json::from_str::<Said>(text) {
        shown_passwords::says(&place(id), &said.frame, said.shown);
    }
}

/// Page `id` is gone, or its process is.
pub fn over(id: u32) {
    shown_passwords::over(&place(id));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_says_it_by_the_same_names() {
        let page = include_str!("../../../../../../_devices/page-looks/src/shown/page.ts");
        assert!(page.contains(&format!("{SAY}?.")) && page.contains("intenticShownHeard = "));
    }
}
