//! A PASS FOR ONE DOWNLOAD, so that it can go to any of the person's sandboxes, connected to this browser or not. The app has
//! no session of theirs, so a page of the hosted editor asks the sandbox for it (the web's presence/desktopSends.ts): the one
//! that reads how the sandboxes stand anyway (editor.rs `reader`), or, with none open, one out of sight for that long.

use super::super::view::{self, View};
use super::super::{editor, Browser};
use crate::setup_link::pairing::Paired;
use crate::setup_link::passes::Passed;
use crate::state::AppState;
use crate::windows::WORKSPACE;
use serde_json::json;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, LogicalSize, Manager};
use tokio::sync::oneshot;

/// The DOM event the page listens on.
const EVENT: &str = "intentic-desktop-send";

/// A page made for it has the whole editor to load, and a sandbox may have to wake.
const TAKES: Duration = Duration::from_secs(60);

/// What the page out of sight is made as large as; nobody sees it.
const SIZE: LogicalSize<f64> = LogicalSize::new(800.0, 600.0);

/// Why there is none: the sandbox's status, 0 where it was not reached, and its words.
pub type Refusal = (u16, Option<String>);

struct Wanted {
    /// The page that was asked, which is all that is heard.
    page: String,
    sandbox: String,
    say: oneshot::Sender<Result<Paired, Refusal>>,
}

/// By what the sending is called.
static WANTED: LazyLock<Mutex<HashMap<String, Wanted>>> = LazyLock::new(Mutex::default);

fn wanted() -> MutexGuard<'static, HashMap<String, Wanted>> {
    WANTED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The event as the page hears it. Pure.
fn asking(sandbox: &str, upload: &str) -> String {
    let detail = json!({ "sandbox": sandbox, "upload": upload });
    format!("window.dispatchEvent(new CustomEvent('{EVENT}', {{ detail: {detail} }}));")
}

/// A page that is there to ask.
fn standing(app: &AppHandle) -> Option<View> {
    let workspace = crate::frame::face(app, WORKSPACE).map(View::Webview);
    workspace.or_else(|| view::of(app, &editor::reader(app)?))
}

/// One on `sandbox`, out of sight in `host`'s window and on no strip.
async fn made(host: &View, sandbox: &str) -> Option<View> {
    let app = host.app_handle().clone();
    let base = app.state::<AppState>().app_url();
    let url = tauri::Url::parse(&editor::address_of(&base, sandbox)).ok()?;
    let id = app.state::<Browser>().id();
    let (say, heard) = oneshot::channel();
    let host = host.clone();
    let handle = app.clone();
    let on_main = move || {
        let _ = say.send(editor::build(&handle, &host, id, url, SIZE).ok());
    };
    app.run_on_main_thread(on_main).ok()?;
    heard.await.ok().flatten()
}

/// A pass of `sandbox`'s for the sending called `upload`, asked for from window `host`.
pub async fn of(host: &View, sandbox: &str, upload: &str) -> Result<Paired, Refusal> {
    let app = host.app_handle();
    let there = standing(app);
    let own = match there {
        Some(_) => None,
        None => Some(made(host, sandbox).await.ok_or((0, None))?),
    };
    let page = there.as_ref().or(own.as_ref()).ok_or((0, None))?;
    let (say, heard) = oneshot::channel();
    wanted().insert(
        upload.to_string(),
        Wanted {
            page: page.label().to_string(),
            sandbox: sandbox.to_string(),
            say,
        },
    );
    page.eval(&asking(sandbox, upload));
    let said = tokio::time::timeout(TAKES, heard).await;
    wanted().remove(upload);
    if let Some(own) = own {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            own.close();
            if let Some(id) = editor::id_of(own.label()) {
                editor::gone(&handle, id);
            }
        });
    }
    said.ok().and_then(Result::ok).unwrap_or(Err((0, None)))
}

/// What page `label` says of them.
pub fn heard(app: &AppHandle, label: &str, passed: Passed) {
    match passed {
        // It listens only now, and heard nothing of what it was asked as it loaded.
        Passed::Listening => {
            let asked: Vec<String> = wanted()
                .iter()
                .filter(|(_, wanted)| wanted.page == label)
                .map(|(upload, wanted)| asking(&wanted.sandbox, upload))
                .collect();
            if let Some(page) = view::of(app, label).filter(|_| !asked.is_empty()) {
                page.eval(&asked.join("\n"));
            }
        }
        Passed::For { upload, made } => {
            let mut all = wanted();
            if all.get(&upload).is_some_and(|wanted| wanted.page == label) {
                if let Some(wanted) = all.remove(&upload) {
                    let _ = wanted.say.send(made);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_asked_in_the_words_it_listens_for() {
        assert_eq!(
            asking("box_1", "u"),
            r#"window.dispatchEvent(new CustomEvent('intentic-desktop-send', { detail: {"sandbox":"box_1","upload":"u"} }));"#
        );
    }
}
