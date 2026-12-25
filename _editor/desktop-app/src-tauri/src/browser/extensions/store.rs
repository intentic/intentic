//! THE CHROME WEB STORE'S OWN BUTTONS, pressed in a tab. The engine wires them to Edge's installer, which asks in Edge's name
//! and whose extensions a WebView2 throws away once they are in, one this browser had added with them. store.js has them ask
//! here instead: what is added goes the way every extension does, past the person's yes, and the list knows what went.
//!
//! The words are the page's own, so they are only ever the store's to say, and none adds anything by itself.

use serde::Deserialize;

#[cfg(windows)]
pub use native::{listen, SCRIPT};

#[derive(Debug, PartialEq, Deserialize)]
struct Said {
    store: Does,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
enum Does {
    /// Its page has no button here that could be pressed.
    Bare,
    Add {
        id: String,
    },
    Remove {
        id: String,
    },
    Turn {
        id: String,
        on: bool,
    },
}

/// What the page at `source` said, where that is the store. Pure.
fn read(source: &str, said: &str) -> Option<Does> {
    if super::super::address::origin(source)? != "https://chromewebstore.google.com" {
        return None;
    }
    let Said { store } = serde_json::from_str(said).ok()?;
    match &store {
        Does::Add { id } | Does::Remove { id } | Does::Turn { id, .. }
            if !super::package::is_id(id) =>
        {
            None
        }
        _ => Some(store),
    }
}

#[cfg(windows)]
mod native {
    use super::super::super::{hear, Browser, Word};
    use super::super::{remove, turn, Store};
    use super::{read, Does};
    use serde::Serialize;
    use tauri::{AppHandle, Emitter, EventTarget, Manager, Webview};
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::PWSTR;

    /// For every document a tab begins: it does nothing at any other address than the store's.
    pub const SCRIPT: &str = include_str!("store.js");

    /// The host a tab is drawn in is told which extension its page's button was pressed for.
    const EVENT: &str = "browser://extension-wanted";

    #[derive(Debug, Clone, Serialize)]
    struct Wanted {
        store: Store,
        id: String,
    }

    /// Hears the store in tab `id`'s page.
    pub fn listen(app: &AppHandle, page: &Webview, id: u32) {
        let app = app.clone();
        // SAFETY: calls on the controller this webview owns, on the thread that created it (pages.rs has why).
        let _ = page.with_webview(move |view| unsafe {
            let Ok(core) = view.controller().CoreWebView2() else {
                return;
            };
            let mut token = 0i64;
            let _ = core.add_WebMessageReceived(
                &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let (mut source, mut said) = (PWSTR::null(), PWSTR::null());
                    args.Source(&mut source)?;
                    let source = take_pwstr(source);
                    // What is no text is not the script's.
                    if args.TryGetWebMessageAsString(&mut said).is_ok() {
                        if let Some(does) = read(&source, &take_pwstr(said)) {
                            act(&app, id, does);
                        }
                    }
                    Ok(())
                })),
                &mut token,
            );
        });
    }

    fn act(app: &AppHandle, tab: u32, does: Does) {
        match does {
            Does::Bare => hear(app, tab, Word::BareStore),
            Does::Add { id } => {
                let host = app
                    .state::<Browser>()
                    .with_host_of(tab, |label, _| label.to_string());
                if let Some(host) = host {
                    let store = Store::Chrome;
                    let _ = app.emit_to(EventTarget::webview(host), EVENT, Wanted { store, id });
                }
            }
            Does::Remove { .. } | Does::Turn { .. } => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let done = match &does {
                        Does::Turn { id, on } => turn(&app, id, *on).await,
                        Does::Remove { id } => remove(&app, id).await,
                        _ => Ok(()),
                    };
                    if let Err(error) = done {
                        eprintln!("intentic: the store's page asked for what could not be done: {does:?}: {error}");
                    }
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "ddkjiahejlhfcafbddmgiahcphecmpfh";

    #[test]
    fn only_the_store_says_what_its_buttons_were_pressed_for() {
        let add = format!(r#"{{"store":{{"do":"add","id":"{ID}"}}}}"#);
        let at = |source: &str| read(source, &add);
        assert_eq!(
            at("https://chromewebstore.google.com/detail/x/ddkjiahejlhfcafbddmgiahcphecmpfh?hl=pl"),
            Some(Does::Add { id: ID.into() })
        );
        for other in [
            "https://chromewebstore.google.com.evil.test/",
            "http://chromewebstore.google.com/",
            "https://evil.test/#https://chromewebstore.google.com",
            "about:blank",
        ] {
            assert_eq!(at(other), None, "{other}");
        }
    }

    #[test]
    fn what_the_store_says_is_read_as_its_script_writes_it() {
        let said = |said: &str| read("https://chromewebstore.google.com/", said);
        assert_eq!(
            said(&format!(
                r#"{{"store":{{"do":"turn","id":"{ID}","on":false}}}}"#
            )),
            Some(Does::Turn {
                id: ID.into(),
                on: false
            })
        );
        assert_eq!(said(r#"{"store":{"do":"bare"}}"#), Some(Does::Bare));
        assert_eq!(said(r#"{"store":{"do":"add","id":"../../x"}}"#), None);
        assert_eq!(said(r#"{"store":{"do":"add"}}"#), None);
        assert_eq!(said(r#""{\"cmd\":\"x\"}""#), None);
    }
}
