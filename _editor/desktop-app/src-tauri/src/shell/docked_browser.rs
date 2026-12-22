//! THE DOCKED SANDBOX'S BROWSER (2026-12-08). On Intentic OS's screen a web page a link out of the app asks for opens as a
//! new tab in the browser of the sandbox the owner keeps in the dock (`roster.docked`): a real Chromium, with the owner's
//! own sign-ins, downloads and extensions, rather than a second engine of the app's. The app cannot reach that sandbox
//! (its daemon is the editor's to call, with the editor's session), so it hands the address to the workspace's page, the
//! page that holds the dock (the web's shell/os/osLinks.ts), by a DOM event evaluated into it, as shell/status.rs tells the
//! pages the system's status. The page asks the docked sandbox which app a web link opens in (`system.screenApps`
//! `browser`) and starts it on the address (`system.launchScreenApp` with `url`).
//!
//! Exactly one page hears it, the workspace's, so a link opens one tab: every local window draws the bar too, but none
//! holds the dock. The event is cancelable, and the page claims it by cancelling it; a page that does not (an editor from
//! before, the offline page, a page between loads) leaves it uncancelled, and the script then asks the app to peek at the
//! address instead (`intentic://shell?peek=…`, setup_link.rs `peek_of`), so a link is never lost. The page asks the same
//! whenever the sandbox cannot open it: not on this computer, not let draw here, no browser installed, a start that
//! failed. The peek is the link card (windows/link_card.rs), which also keeps every flow of the app's own that comes back
//! as an `intentic://` link, the sign-in first (auth.rs, shell.rs `peek_link`): a browser in a sandbox has no way back to
//! the app.

use tauri::{AppHandle, Manager, Url};

/// The DOM event the workspace's page hears an address as, on its `window`, with `{ url, fromCard }` as its `detail`
/// (`fromCard` when the reader pressed the link card's Open in browser); cancelled by the page that takes it (the web's
/// shell/os/osLinks.ts `OS_OPEN_URL_EVENT`).
const OPEN_EVENT: &str = "intentic-os-open-url";

/// Whether a web link goes to the docked sandbox's browser now: a sandbox is in the dock, and the workspace's page, which
/// holds the dock, is up to hear it. Kiosk mode only: everywhere else the machine has a browser of its own.
pub fn at_hand(app: &AppHandle) -> bool {
    crate::os::kiosk()
        && app
            .state::<crate::state::AppState>()
            .roster()
            .docked
            .is_some()
        && app.get_webview(crate::windows::WORKSPACE).is_some()
}

/// Hand `page` to the workspace's page for the docked sandbox's browser (`from_card`: the reader pressed the link card's
/// Open in browser, so the page says why when it cannot): false when there is no such page, so the caller peeks at it
/// instead.
pub fn hand(app: &AppHandle, page: &Url, from_card: bool) -> bool {
    let Some(workspace) = app.get_webview(crate::windows::WORKSPACE) else {
        return false;
    };
    workspace.eval(open_script(page, from_card)).is_ok()
}

/// The link that peeks at `page` on the card: `intentic://shell?peek=<page>`, the address one escaped query value. Pure.
pub fn peek_link(page: &Url) -> String {
    let page: String = url::form_urlencoded::byte_serialize(page.as_str().as_bytes()).collect();
    format!("intentic://shell?peek={page}")
}

/// The script that hands `page` to the workspace's page, and peeks at it when nothing there took it. An address `Url`
/// serialises is ASCII, escaped, so it cannot end the string it is put in; JSON quotes it all the same. Pure.
fn open_script(page: &Url, from_card: bool) -> String {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Asked<'a> {
        url: &'a str,
        from_card: bool,
    }
    let detail = serde_json::to_string(&Asked {
        url: page.as_str(),
        from_card,
    })
    .unwrap_or_else(|_| "null".into());
    let peek = serde_json::Value::String(peek_link(page));
    format!(
        "(() => {{ const asked = new CustomEvent('{OPEN_EVENT}', {{ detail: {detail}, cancelable: true }}); if (window.dispatchEvent(asked)) {{ location.href = {peek}; }} }})();"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The address rides whole, as one query value the app reads back as it was (setup_link.rs `peek_of`).
    #[test]
    fn a_peek_carries_the_address_as_one_value() {
        let page = Url::parse("https://example.test/a b?x=1&y=two#top").unwrap();
        let link = peek_link(&page);
        assert_eq!(
            link,
            "intentic://shell?peek=https%3A%2F%2Fexample.test%2Fa%2520b%3Fx%3D1%26y%3Dtwo%23top"
        );
        let read = Url::parse(&link).unwrap();
        let pairs: Vec<(String, String)> = read.query_pairs().into_owned().collect();
        assert_eq!(pairs, vec![("peek".to_string(), page.to_string())]);
    }

    /// The page hears the address as a cancelable event, and a page that does not cancel it has the app peek at it.
    #[test]
    fn the_page_is_handed_the_address_and_peeks_when_nothing_takes_it() {
        let page = Url::parse("https://example.test/it's \"here\"").unwrap();
        assert_eq!(
            open_script(&page, false),
            "(() => { const asked = new CustomEvent('intentic-os-open-url', { detail: {\"url\":\"https://example.test/it's%20%22here%22\",\"fromCard\":false}, cancelable: true }); if (window.dispatchEvent(asked)) { location.href = \"intentic://shell?peek=https%3A%2F%2Fexample.test%2Fit%27s%2520%2522here%2522\"; } })();"
        );
        assert!(open_script(&page, true).contains("\"fromCard\":true}"));
    }
}
