//! WHAT A SANDBOX'S PAGE TELLS THE APP WITHOUT GOING ANYWHERE. It says things by an `intentic://` link, which it goes to and
//! the app takes from it. The engine begins a process for the page behind every such address before it hears that there is
//! none: the meters say the bar anew every three seconds, and each time a process began and ended. So the page is given a
//! function that takes the same links (tells.js). It answers whether the app was told, and where it was not, or there is no
//! such function, the page goes to the link as before (the web's desktop.ts).

use super::protocol::{call, PAGE};
use serde_json::json;
use tauri::AppHandle;

/// What the engine calls the way out.
pub const SAY: &str = "intenticTellSay";

const SCRIPT: &str = include_str!("tells.js");

/// Has every document of page `id` begin with the function.
pub fn begin(app: &AppHandle, id: u32) {
    let given = json!({ "source": SCRIPT });
    call(
        app,
        id,
        PAGE,
        "Page.addScriptToEvaluateOnNewDocument",
        given,
    );
}

/// Page `id` has a new document, which may be in a process that knows nothing of the way out yet.
pub fn hears(app: &AppHandle, id: u32) {
    call(app, id, PAGE, "Runtime.addBinding", json!({ "name": SAY }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_and_the_page_call_it_what_the_app_does() {
        const PAGE: &str = include_str!("../../../../../web/src/app/environments/desktop.ts");
        assert_eq!(SCRIPT.matches(SAY).count(), 2);
        for here in [SCRIPT, PAGE] {
            assert!(here.contains("__INTENTIC_TELL__"));
        }
    }
}
