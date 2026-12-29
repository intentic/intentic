//! A PAGE GOES TO A SANDBOX: "Open in <sandbox>" on a tab's menu opens its address in that
//! sandbox's own browser and brings the workspace forward on it. The person may take their sign-in for the site along, and
//! an agent may ask for one to be handed to an account of the sandbox, or for that account's to be lent to this browser.
//! Either way the cookies move on a yes given for that site, that sandbox and that time: they go between here and the
//! sandbox over its own address, on this browser's token, and neither the page that asked nor the file server ever holds
//! them.

use super::agent_access::{page_on, tab_of};
use super::asking::{self, Question};
use super::sandboxes::{self, Paired};
use super::view::View;
use super::{accounts, address, cookies, do_act, refused, Act, Browser};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url};

/// The sandbox's door for a page (the contract's webext-links.ts `webextPageUrl`), the one for a sign-in that goes to an
/// account (`webextSessionUrl`), and the one for an account's that comes here (`webextLendUrl`).
const PAGE: &str = "/system/webext/page";
const SESSION: &str = "/system/webext/session";
const LEND: &str = "/system/webext/lend";

/// How long a sandbox may take: its browser may have to start first.
const TAKES: std::time::Duration = std::time::Duration::from_secs(60);

/// The person's own window in a sandbox's browser (the daemon's own-browser.ts `OWN_BROWSER_SESSION`), as its Browsers page
/// names it.
const OWN_WINDOW: &str = "browsers/browser-own";

#[derive(Default, Deserialize)]
struct Answered {
    #[serde(default)]
    message: Option<String>,
}

/// What asks a sandbox for something and waits `takes` for it. What the person sends goes to the address they said yes to,
/// and is not passed on by it.
pub fn client(takes: std::time::Duration) -> reqwest::Result<reqwest::Client> {
    crate::tls::install_provider();
    reqwest::Client::builder()
        .timeout(takes)
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

/// Posts `body` to a door of `sandbox`'s as this browser: the status, and what it said.
async fn post<T: DeserializeOwned + Default>(
    sandbox: &Paired,
    door: &str,
    body: &Value,
) -> Result<(u16, T), String> {
    // What failed is said by name alone: an error of the client's quotes no body, and is not shown.
    let away = |_: reqwest::Error| format!("{} cannot be reached now.", sandbox.called());
    let answer = client(TAKES)
        .map_err(away)?
        .post(format!("{}{door}", sandbox.url))
        .bearer_auth(&sandbox.token)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(away)?;
    let status = answer.status().as_u16();
    let said = answer.text().await.unwrap_or_default();
    Ok((status, serde_json::from_str(&said).unwrap_or_default()))
}

/// The host of a page, as the person reads it.
fn host_of(url: &Url) -> String {
    url.host_str().unwrap_or_default().to_string()
}

fn no_sign_in(host: &str) -> String {
    format!("There is no {host} sign-in in this browser.")
}

/// An agent of `sandbox` asks for the sign-in of the site its tab stands on (`connect_site`): on a yes, handed to
/// `account` there. What comes back is the sandbox's own sentence, with nothing of the sign-in in it.
pub async fn hand_over(
    app: &AppHandle,
    sandbox: &Paired,
    tab: u32,
    on: String,
    account: String,
) -> Result<String, String> {
    page_on(app, tab, &on).await?;
    let question = Question::SignIn {
        site: on.clone(),
        account: account.clone(),
    };
    let answer = asking::once(app, sandbox, question).await?;
    let at = accounts::words(&accounts::said(app, &on));
    match answer {
        "yes" => {}
        "no" => return Err(format!("They did not agree to hand over their sign-in for {at}. Leave it: the work can be done here, in their browser.")),
        _ => return Err(format!("Nobody answered in the Intentic app's browser about the sign-in for {at}, so nothing was handed over. Tell them what you are waiting for, and make the call again once they are there.")),
    }
    // The tab may have gone elsewhere while they thought.
    let page = page_on(app, tab, &on).await?;
    let url = address::web(&tab_of(app, tab)?.1.url).ok_or("That tab has no page.")?;
    let host = host_of(&url);
    let cookies = cookies::of(&page, &url).await?;
    if cookies.is_empty() {
        return Err(no_sign_in(&host));
    }
    let body = json!({ "account": account, "origin": host, "cookies": cookies });
    match post::<Answered>(sandbox, SESSION, &body).await? {
        (200..=299, said) => Ok(said
            .message
            .unwrap_or_else(|| format!("Handed the {host} sign-in to \"{account}\"."))),
        (status, said) => Err(said
            .message
            .unwrap_or_else(|| format!("The sandbox did not take the sign-in ({status})."))),
    }
}

/// What a sandbox lends: an account's cookies for one site, or its sentence for why not.
#[derive(Default, Deserialize)]
struct Lent {
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    cookies: Option<Vec<cookies::Cookie>>,
}

/// An agent of `sandbox` asks for the sign-in of `account` there for the site its tab stands on, to take a step in this
/// browser that no agent can (`lend_site`): on a yes, written here in the place of the person's own. What comes back names
/// the site and counts cookies, and nothing more of them.
pub async fn borrow(
    app: &AppHandle,
    sandbox: &Paired,
    tab: u32,
    on: String,
    account: String,
) -> Result<String, String> {
    page_on(app, tab, &on).await?;
    let question = Question::Lend {
        site: on.clone(),
        account: account.clone(),
    };
    let answer = asking::once(app, sandbox, question).await?;
    let at = accounts::words(&accounts::said(app, &on));
    match answer {
        "yes" => {}
        "no" => return Err(format!("They did not agree to borrow the {at} session. Leave it: work the site from the sandbox's own browser instead.")),
        _ => return Err(format!("Nobody answered in the Intentic app's browser about borrowing the {at} session, so nothing changed there. Tell them what you are waiting for, and make the call again once they are there.")),
    }
    // The tab may have gone elsewhere while they thought.
    let page = page_on(app, tab, &on).await?;
    let (label, held) = tab_of(app, tab)?;
    let url = address::web(&held.url).ok_or("That tab has no page.")?;
    let host = host_of(&url);
    let body = json!({ "account": account, "domain": host });
    let lent = match post::<Lent>(sandbox, LEND, &body).await? {
        (
            200..=299,
            Lent {
                cookies: Some(lent),
                ..
            },
        ) => lent,
        (status, said) => {
            return Err(said
                .message
                .unwrap_or_else(|| format!("The sandbox would not lend that session ({status}).")))
        }
    };
    let jar = cookies::of(&page, &url).await?;
    let sent = lent.len();
    let fit: Vec<_> = lent
        .into_iter()
        .filter(|cookie| cookies::writable(&host, &jar, cookie))
        .collect();
    let tried = fit.len();
    let kept = match tried {
        0 => 0,
        _ => cookies::keep(&page, fit).await?,
    };
    if kept > 0 {
        // A page already open still shows the sign-in it had.
        do_act(app, &label, Act::Reload { id: tab });
        // The step left is the person's own. A tab the agent opened is behind theirs, and comes to the front of its window on
        // the strength of the yes they just gave for exactly this.
        if held.agent {
            do_act(app, &label, Act::Select { id: tab });
        }
    }
    lent_words(&host, &account, (sent, tried, kept), held.agent)
}

/// What a lent sign-in came to, of so many cookies `sent`, `tried` and `kept`. Pure.
fn lent_words(
    host: &str,
    account: &str,
    (sent, tried, kept): (usize, usize, usize),
    in_front: bool,
) -> Result<String, String> {
    if tried == 0 {
        return Err(format!("None of that session's cookies are for {host} itself or a domain its cookies here use, so nothing changed in this browser. Have them open {host} here once, then lend again."));
    }
    if kept == 0 {
        return Err(format!(
            "This browser refused every cookie of that {host} session, so nothing changed in it."
        ));
    }
    let partial = match tried - kept {
        0 => String::new(),
        refused => format!(" This browser refused {refused} of its {tried} cookies, so if the page does not show the account signed in, that is why."),
    };
    let elsewhere = match sent - tried {
        0 => String::new(),
        dropped => format!(" {dropped} of its cookies were for other sites and were left out."),
    };
    let front = if in_front {
        " Your tab is now the one in front in its window."
    } else {
        ""
    };
    Ok(format!("{host} is now signed in here as \"{account}\".{partial}{elsewhere}{front} Finish the step in this browser, then hand the session back with connect_site so the sandbox has the refreshed one."))
}

/// The workspace's own way to open `url` in the sandbox `id`, for a sandbox too old to have the door: its Browsers page,
/// which opens the address and says where a sign-in could not come along. Pure.
fn fallback(id: &str, url: &Url, sign_in: bool) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("open", url.as_str());
    if sign_in {
        query.append_pair("signin", "left");
    }
    format!("{}?{}", page_of(id, "browsers"), query.finish())
}

fn page_of(id: &str, page: &str) -> String {
    crate::setup_link::SandboxAt::Page(page.to_string()).path(id)
}

/// Opens tab `id`'s page in `sandbox`'s own browser, with the person's sign-in for its site where they said so in the
/// question this answers, and brings the workspace forward on it.
#[tauri::command]
pub async fn browser_send(
    webview: View,
    id: u32,
    sandbox: String,
    sign_in: bool,
) -> Result<(), String> {
    use crate::windows::present::{Asked, Press};
    refused(&webview)?;
    let app = webview.app_handle();
    // A host sends its own tabs alone, and a private window none: what is open there stays there.
    let held = app
        .state::<Browser>()
        .hosts()
        .get(webview.label())
        .filter(|host| host.private.is_none())
        .and_then(|host| host.tabs.get(id).cloned())
        // A sandbox's own page is one already.
        .filter(|tab| tab.drawn.is_none());
    let account = held.as_ref().and_then(|tab| tab.account);
    let url = held
        .and_then(|tab| address::web(&tab.url))
        .ok_or("That tab has no page to open.")?;
    let sandbox = sandboxes::find(app, &sandbox)?;
    let mut body = json!({ "url": url.as_str() });
    if sign_in {
        let on = accounts::site(&url.origin().ascii_serialization(), account);
        let page = page_on(app, id, &on).await?;
        let cookies = cookies::of(&page, &url).await?;
        if cookies.is_empty() {
            return Err(no_sign_in(&host_of(&url)));
        }
        body["cookies"] = json!(cookies);
    }
    let named = sandbox.id.as_deref();
    let to = match post::<Answered>(&sandbox, PAGE, &body).await? {
        (200..=299, _) => named.map(|id| page_of(id, OWN_WINDOW)),
        (401, _) => {
            sandboxes::forget(app, &sandbox.url)?;
            return Err(format!(
                "{} is not connected to this browser any more.",
                sandbox.called()
            ));
        }
        (404, _) => Some(named.map(|id| fallback(id, &url, sign_in)).ok_or_else(|| {
            format!("Update {} to open pages in it from here.", sandbox.called())
        })?),
        (status, said) => {
            return Err(said.message.unwrap_or_else(|| {
                format!("{} did not open the page ({status}).", sandbox.called())
            }))
        }
    };
    crate::windows::show_workspace_at(app, Press::by(Asked::Page), to.as_deref());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lent_sign_in_says_what_was_left_out_and_what_was_refused() {
        let words = |counts| lent_words("a.test", "work", counts, false);
        assert!(words((3, 0, 0))
            .unwrap_err()
            .contains("None of that session's cookies"));
        assert!(words((3, 3, 0))
            .unwrap_err()
            .contains("refused every cookie"));
        let all = words((3, 3, 3)).unwrap();
        assert_eq!(all, "a.test is now signed in here as \"work\". Finish the step in this browser, then hand the session back with connect_site so the sandbox has the refreshed one.");
        let some = lent_words("a.test", "work", (9, 5, 4), true).unwrap();
        for part in [
            "refused 1 of its 5",
            "4 of its cookies were for other",
            "in front",
        ] {
            assert!(some.contains(part), "{some}");
        }
    }

    #[test]
    fn an_older_sandbox_is_sent_the_address_and_told_the_sign_in_stayed() {
        let url = Url::parse("https://a.test/x?y=1&open=z#top").unwrap();
        assert_eq!(
            fallback("box_1", &url, true),
            "/s/box_1/browsers?open=https%3A%2F%2Fa.test%2Fx%3Fy%3D1%26open%3Dz%23top&signin=left"
        );
        assert_eq!(
            fallback("box_1", &Url::parse("https://a.test/").unwrap(), false),
            "/s/box_1/browsers?open=https%3A%2F%2Fa.test%2F"
        );
        assert_eq!(
            page_of("box_1", OWN_WINDOW),
            "/s/box_1/browsers/browser-own"
        );
    }
}
