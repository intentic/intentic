//! A DOWNLOAD GOES TO A SANDBOX: "Send to <sandbox>" on one that is whole puts a copy of it in that sandbox's workspace, at
//! its own address, on this browser's token where the two are connected and on a pass (pass.rs) where not. It goes in parts, as the way there may refuse a request as long as a film,
//! and a part that does not arrive is sent again.

use super::super::sandboxes::{self, Paired};
use super::super::send::client;
use super::{list_of, name_of, pass, tell, Sent, State};
use crate::browser::view::View;
use crate::browser::{editor, refused, Browser};
use serde::Deserialize;
use std::fmt::Write as _;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The sandbox's door for one (the contract's webext-links.ts `webextDownloadUrl`), and the header its name goes in
/// (`WEBEXT_MEDIA_NAME_HEADER`).
const DOOR: &str = "/system/webext/download";
const NAME: &str = "x-intentic-name";

/// Small enough for a slow line to be seen moving on.
const PART: u64 = 4 * 1024 * 1024;
/// How long one may take, and how often it is tried.
const TAKES: Duration = Duration::from_secs(120);
const TRIES: u32 = 4;

#[derive(Default, Deserialize)]
struct Answered {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

/// As `decodeURIComponent` reads it. Pure.
pub(super) fn encoded(name: &str) -> String {
    name.bytes().fold(String::new(), |mut out, byte| {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
        out
    })
}

/// Where in a file of `total` bytes the parts begin; an empty one is a part too. Pure.
fn parts(total: u64) -> impl Iterator<Item = u64> {
    (0..total.div_ceil(PART).max(1)).map(|nth| nth * PART)
}

/// Sends one part: what the sandbox said, or nothing where it was not reached.
async fn post(sandbox: &Paired, at: &str, name: &str, part: Vec<u8>) -> Option<(u16, Answered)> {
    let answer = client(TAKES)
        .ok()?
        .post(at)
        .bearer_auth(&sandbox.token)
        .header(NAME, name)
        .header("content-type", "application/octet-stream")
        .body(part)
        .send()
        .await
        .ok()?;
    let status = answer.status().as_u16();
    let said = answer.text().await.unwrap_or_default();
    Some((status, serde_json::from_str(&said).unwrap_or_default()))
}

/// Why sandbox `called` took nothing: its status, 0 where it was not reached, and its words. Pure.
fn refusal(called: &str, status: u16, said: Option<String>) -> String {
    match status {
        0 | 500.. => format!("{called} cannot be reached now."),
        404 => format!("Update {called} to send files to it."),
        _ => said.unwrap_or_else(|| format!("{called} did not take the file ({status}).")),
    }
}

/// Where a file goes.
enum To {
    /// To one this browser is connected to.
    Connected(Paired),
    /// To another of the person's own, by its id and what they call it.
    Listed { id: String, name: String },
}

impl To {
    /// The one that `sandbox` is, by its address or its id.
    fn of(app: &AppHandle, sandbox: &str) -> Result<Self, String> {
        if let Some(paired) = sandboxes::connected(app, sandbox) {
            return Ok(To::Connected(paired));
        }
        let name = editor::name_of(app, sandbox).ok_or("That sandbox is not there any more.")?;
        let id = sandbox.to_string();
        Ok(To::Listed { id, name })
    }

    fn called(&self) -> String {
        match self {
            To::Connected(paired) => paired.called(),
            To::Listed { name, .. } => name.clone(),
        }
    }
}

/// Sends `file`, saying how much of it is there: where in the workspace it then is.
async fn sent(
    from_window: &View,
    to: To,
    file: &Path,
    along: impl Fn(u64),
) -> Result<Option<String>, String> {
    let app = from_window.app_handle();
    let gone = |_| "That file is not there any more.".to_string();
    let mut from = std::fs::File::open(file).map_err(gone)?;
    let total = from.metadata().map_err(gone)?.len();
    let upload = uuid::Uuid::new_v4().to_string();
    let called = to.called();
    let (sandbox, is_connected) = match to {
        To::Connected(paired) => (paired, true),
        To::Listed { id, .. } => {
            let pass = pass::of(from_window, &id, &upload).await;
            let pass = pass.map_err(|(status, said)| refusal(&called, status, said))?;
            (pass, false)
        }
    };
    let name = encoded(&name_of(file));
    let mut path = None;
    for offset in parts(total) {
        from.seek(SeekFrom::Start(offset)).map_err(gone)?;
        let mut part = Vec::new();
        (&mut from)
            .take(PART)
            .read_to_end(&mut part)
            .map_err(gone)?;
        let reached = offset + part.len() as u64;
        let at = format!(
            "{}{DOOR}?upload={upload}&offset={offset}&total={total}",
            sandbox.url.trim_end_matches('/')
        );
        let mut answer = None;
        // allow(product-polling): a sandbox out of reach says nothing when it is back; four tries in all, further apart each
        for tried in 0..TRIES {
            tokio::time::sleep(Duration::from_secs(u64::from(tried * tried))).await;
            answer = post(&sandbox, &at, &name, part.clone()).await;
            // What is between here and there answers for a sandbox it cannot reach.
            if answer.as_ref().is_some_and(|(status, _)| *status < 500) {
                break;
            }
        }
        match answer {
            Some((200..=299, said)) => path = said.path,
            None => return Err(refusal(&called, 0, None)),
            Some((401, _)) if is_connected => {
                sandboxes::forget(app, &sandbox.url)?;
                return Err(format!(
                    "{called} is not connected to this browser any more."
                ));
            }
            Some((status, said)) => return Err(refusal(&called, status, said.message)),
        }
        along(reached);
    }
    Ok(path)
}

/// Sends download `id` of this window's list to `sandbox`, by its address or its id in the person's list, and answers once it is on its way: the list says how far it is.
#[tauri::command]
pub async fn browser_download_send(webview: View, id: u32, sandbox: String) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle().clone();
    let browser = app.state::<Browser>();
    // What a private window keeps stays with it.
    if list_of(&browser, webview.label()).is_some() {
        return Err("Nothing goes to a sandbox from a private window.".into());
    }
    let to = To::of(&app, &sandbox)?;
    let file = {
        let mut downloads = browser.downloads();
        let one = downloads
            .get(id, None)
            .filter(|one| one.state == State::Done)
            .ok_or("That download is not in the list any more.")?;
        if one
            .sent
            .as_ref()
            .is_some_and(|sent| sent.state == State::Going)
        {
            return Err("That file is on its way to a sandbox already.".into());
        }
        one.sent = Some(Sent {
            name: to.called(),
            sent: 0,
            state: State::Going,
            path: None,
            why: None,
        });
        one.file.clone()
    };
    tell(&app);
    tauri::async_runtime::spawn(async move {
        let change = |make: &dyn Fn(&mut Sent)| {
            let browser = app.state::<Browser>();
            if let Some(sent) = browser
                .downloads()
                .get(id, None)
                .and_then(|one| one.sent.as_mut())
            {
                make(sent);
            }
            tell(&app);
        };
        let ended = sent(&webview, to, &file, |there| {
            change(&|sent| sent.sent = there);
        })
        .await;
        change(&|sent| match &ended {
            Ok(path) => {
                sent.state = State::Done;
                sent.path.clone_from(path);
            }
            Err(why) => {
                sent.state = State::Failed;
                sent.why = Some(why.clone());
            }
        });
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_goes_as_a_page_would_write_it() {
        assert_eq!(encoded("plan (1).pdf"), "plan%20%281%29.pdf");
        assert_eq!(encoded("żółw_~-"), "%C5%BC%C3%B3%C5%82w_~-");
    }

    #[test]
    fn a_sandbox_that_takes_nothing_says_why_or_is_said_to_be_old_or_away() {
        let why = |status, said: Option<&str>| refusal("Box", status, said.map(str::to_string));
        assert_eq!(why(0, None), "Box cannot be reached now.");
        assert_eq!(why(502, Some("bad gateway")), "Box cannot be reached now.");
        assert_eq!(
            why(404, Some("not found")),
            "Update Box to send files to it."
        );
        assert_eq!(why(403, Some("Not yours.")), "Not yours.");
        assert_eq!(why(413, None), "Box did not take the file (413).");
    }

    #[test]
    fn every_byte_is_in_one_part() {
        assert_eq!(parts(0).collect::<Vec<_>>(), [0]);
        assert_eq!(parts(PART).collect::<Vec<_>>(), [0]);
        assert_eq!(parts(2 * PART + 1).collect::<Vec<_>>(), [0, PART, 2 * PART]);
    }
}
