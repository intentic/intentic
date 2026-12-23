//! WHAT A SANDBOX'S AGENTS ASK THE PERSON, in the browser itself: the conversation they are in is in the sandbox, and the
//! person is here (docs/architecture/browser.md). The questions are held in memory, shown in the Agents card of every page
//! that draws the browser, and answered by its press: Read, Read & act or No for a site, Allow or No for one action or a
//! sign-in. A sandbox that wants in is asked about here too.
//!
//! A call waits [`PATIENCE`] for its answer and then says nobody gave one. A question about a site stays on the card past
//! that, since a yes to it stands and helps the agent's next call. One about a single action goes with the call that asked
//! it: a yes given later would answer for something no longer being done.
//!
//! Nobody is moved by a question (windows/present.rs). It comes up in the browser they have in front of them, or, with no
//! browser on their screen, in a notification.

use super::sandboxes::{self, Paired};
use super::{agent_access, refused, Browser, WINDOW};
use agent_access::{Mode, PAUSED};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Webview, Window};
use tokio::sync::watch;

/// Said to one page that draws the browser: open the Agents card, where a question is waiting.
const OPEN_EVENT: &str = "browser://agents-ask";

/// How long a call waits for the person: inside the minute an agent's own client gives it, and the ticket of a secret about
/// to be typed.
const PATIENCE: Duration = Duration::from_secs(45);

/// How long a question about a site stays up with no call waiting on it.
const STAYS: Duration = Duration::from_secs(10 * 60);

/// How long a No to a site answers the same sandbox by itself.
const NO_HOLDS: Duration = Duration::from_secs(15 * 60);

/// The most one sandbox may have open.
const AT_ONCE: usize = 8;

const TOO_MANY: &str = "Too many questions are waiting in Intentic Browser already. Wait until the person has answered those.";
const CLOSED: &str = "That question is closed.";

/// One action on a page, in the parts the file server describes it by (`_devices/host-agents`, browser/consent.ts `Deed`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Deed {
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    what: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    submit: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Question {
    /// To work on a site, with the agent's own reason.
    Site { site: String, why: String },
    /// To do one thing on a site it is allowed on already: money, a password, a deletion, or anything where its card says
    /// to ask always. `about` is the page's address.
    Deed {
        site: String,
        about: String,
        deed: Deed,
    },
    /// To hand the site's sign-in to an account of the sandbox.
    SignIn { site: String, account: String },
    /// To let the sandbox's agents in at all.
    Pair,
}

impl Question {
    /// Whether a sandbox's agent asks it, and Pause ends it.
    fn by_agent(&self) -> bool {
        *self != Question::Pair
    }

    fn takes(&self, answer: Answer) -> bool {
        match self {
            Question::Site { .. } => answer != Answer::Yes,
            _ => matches!(answer, Answer::Yes | Answer::No),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Answer {
    Read,
    Act,
    Yes,
    No,
}

/// A question as the card shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Ask {
    id: u32,
    /// Who asks: what the person calls the sandbox, and where it is.
    name: String,
    host: String,
    #[serde(flatten)]
    question: Question,
}

struct Open {
    ask: Ask,
    /// The sandbox that asks, or would be let in.
    sandbox: Paired,
    said: watch::Sender<Option<Answer>>,
}

#[derive(Default)]
struct Held {
    open: Vec<Open>,
    /// When a sandbox was told No to a site.
    refused: HashMap<(String, String), Instant>,
    /// The pages drawing the browser now, which can show a question.
    watching: HashSet<String>,
}

#[derive(Default)]
pub struct Asking {
    held: Mutex<Held>,
    next: AtomicU32,
}

impl Asking {
    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

type Said = watch::Receiver<Option<Answer>>;

impl Held {
    /// Puts `question` on the card, and whether it is new there: a site asked for again joins the question already up.
    fn ask(
        &mut self,
        id: u32,
        sandbox: &Paired,
        question: Question,
    ) -> Result<(Ask, Said, bool), String> {
        if let Question::Site { site, .. } = &question {
            let up = self.open.iter().find(|open| {
                open.sandbox.url == sandbox.url
                    && matches!(&open.ask.question, Question::Site { site: up, .. } if up == site)
            });
            if let Some(open) = up {
                return Ok((open.ask.clone(), open.said.subscribe(), false));
            }
        }
        let its = |open: &Open| open.sandbox.url == sandbox.url && open.ask.question.by_agent();
        if question.by_agent() && self.open.iter().filter(|open| its(open)).count() >= AT_ONCE {
            return Err(TOO_MANY.to_string());
        }
        // One sandbox at the door at a time: a page that keeps sending links only ever changes which.
        if question == Question::Pair {
            self.open.retain(|open| open.ask.question != Question::Pair);
        }
        let ask = Ask {
            id,
            name: sandbox.called(),
            host: sandbox.host(),
            question,
        };
        let (said, heard) = watch::channel(None);
        self.open.push(Open {
            ask: ask.clone(),
            sandbox: sandbox.clone(),
            said,
        });
        Ok((ask, heard, true))
    }

    /// The same thing asked over, by an agent whose own client gave up on the call before: that call's question goes, told
    /// nobody answered. The two are never joined, or one yes would count for two payments. A site's is, being one yes.
    fn asked_over(&mut self, sandbox: &Paired, question: &Question) -> Vec<Open> {
        if matches!(question, Question::Site { .. }) {
            return Vec::new();
        }
        self.settle(None, |open| {
            open.sandbox.url == sandbox.url && open.ask.question == *question
        })
    }

    /// Takes the questions `of` picks off the card, each with its answer for who waits on it: none is told nothing came.
    fn settle(&mut self, answer: Option<Answer>, of: impl Fn(&Open) -> bool) -> Vec<Open> {
        let (settled, open) = std::mem::take(&mut self.open).into_iter().partition(of);
        self.open = open;
        let settled: Vec<Open> = settled;
        if answer.is_some() {
            for open in &settled {
                open.said.send_replace(answer);
            }
        }
        settled
    }

    fn said_no(&mut self, sandbox: &str, site: &str, now: Instant) -> bool {
        self.refused
            .retain(|_, at| now.saturating_duration_since(*at) < NO_HOLDS);
        self.refused
            .contains_key(&(sandbox.to_string(), site.to_string()))
    }
}

pub fn shown(app: &AppHandle) -> Vec<Ask> {
    let asking = app.state::<Asking>();
    let held = asking.held();
    held.open.iter().map(|open| open.ask.clone()).collect()
}

/* A CALL'S ASKING. */

enum Heard {
    Said(Answer),
    Nobody,
}

/// What the person said, or that they said nothing in time. An error where agents were paused meanwhile.
async fn heard(app: &AppHandle, mut said: Said) -> Result<Heard, String> {
    let answer = async {
        said.wait_for(Option::is_some)
            .await
            .ok()
            .and_then(|said| *said)
    };
    match tokio::time::timeout(PATIENCE, answer).await {
        Ok(Some(answer)) => Ok(Heard::Said(answer)),
        _ if agent_access::allowed(app).paused() => Err(PAUSED.to_string()),
        _ => Ok(Heard::Nobody),
    }
}

fn ask(app: &AppHandle, sandbox: &Paired, question: Question) -> Result<(u32, Said, bool), String> {
    let asking = app.state::<Asking>();
    let id = asking.next.fetch_add(1, Ordering::Relaxed) + 1;
    for open in asking.held().asked_over(sandbox, &question) {
        crate::notice::withdraw(app, &notice_key(open.ask.id));
    }
    let (ask, said, new) = asking.held().ask(id, sandbox, question)?;
    if new {
        agent_access::tell(app);
        attend(app, &ask);
    }
    Ok((ask.id, said, new))
}

/// May the agents of `sandbox` work on `site`? `read`, `act`, `no`, or `waiting` where nobody answered yet.
pub async fn site(
    app: &AppHandle,
    sandbox: &Paired,
    site: String,
    why: String,
) -> Result<&'static str, String> {
    if app
        .state::<Asking>()
        .held()
        .said_no(&sandbox.url, &site, Instant::now())
    {
        return Ok("no");
    }
    let (id, said, new) = ask(app, sandbox, Question::Site { site, why })?;
    if new {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(STAYS).await;
            withdraw(&app, |open| open.ask.id == id);
        });
    }
    Ok(match heard(app, said).await? {
        Heard::Said(Answer::Read) => "read",
        Heard::Said(Answer::Act | Answer::Yes) => "act",
        Heard::Said(Answer::No) => "no",
        Heard::Nobody => "waiting",
    })
}

/// A question that ends with the call asking it: `yes`, `no`, or `waiting` where nobody answered.
pub async fn once(
    app: &AppHandle,
    sandbox: &Paired,
    question: Question,
) -> Result<&'static str, String> {
    let (id, said, _) = ask(app, sandbox, question)?;
    let heard = heard(app, said).await;
    withdraw(app, |open| open.ask.id == id);
    Ok(match heard? {
        Heard::Said(Answer::No) => "no",
        Heard::Said(_) => "yes",
        Heard::Nobody => "waiting",
    })
}

/// A sandbox at the door, by its link: asked in the browser, brought in front of the person whose press sent it.
pub fn offered(app: &AppHandle, sandbox: &Paired) {
    // The one it takes the place of cannot be told: only a call from an agent waits.
    if ask(app, sandbox, Question::Pair).is_ok() {
        bring(app);
    }
}

/* WHAT ENDS A QUESTION. */

/// The person's press. What it allows is kept before anybody is told of it.
fn answered(app: &AppHandle, id: u32, answer: Answer) -> Result<(), String> {
    let asking = app.state::<Asking>();
    let (question, sandbox) = {
        let held = asking.held();
        let open = held.open.iter().find(|open| open.ask.id == id);
        let open = open.ok_or(CLOSED)?;
        (open.ask.question.clone(), open.sandbox.clone())
    };
    if !question.takes(answer) {
        return Err("That does not answer the question.".to_string());
    }
    if let Question::Site { site, .. } = &question {
        match answer {
            Answer::Read => agent_access::set(app, site, Some(Mode::Read))?,
            Answer::Act => agent_access::set(app, site, Some(Mode::Act))?,
            Answer::Yes | Answer::No => {
                let said = (sandbox.url.clone(), site.clone());
                asking.held().refused.insert(said, Instant::now());
            }
        }
    }
    let settled = asking.held().settle(Some(answer), |open| open.ask.id == id);
    closed(app, &settled);
    if question == Question::Pair && answer == Answer::Yes {
        sandboxes::join(app, sandbox);
    }
    Ok(())
}

/// What the site list holds now answers the questions it covers, whoever changed it: a site allowed to click and type on
/// needs no asking about, and one allowed again is no longer refused.
pub fn allowed_now(app: &AppHandle, sites: &BTreeMap<String, Mode>) {
    let asking = app.state::<Asking>();
    let settled = {
        let mut held = asking.held();
        held.refused
            .retain(|(_, site), _| !sites.contains_key(site));
        held.settle(Some(Answer::Act), |open| {
            matches!(&open.ask.question, Question::Site { site, .. } if sites.get(site) == Some(&Mode::Act))
        })
    };
    closed(app, &settled);
}

/// Agents were paused: nothing they asked stands.
pub fn paused(app: &AppHandle) {
    withdraw(app, |open| open.ask.question.by_agent());
}

/// The sandbox at `url` was let go of.
pub fn gone(app: &AppHandle, url: &str) {
    withdraw(app, |open| open.sandbox.url == url);
}

fn withdraw(app: &AppHandle, of: impl Fn(&Open) -> bool) {
    let settled = app.state::<Asking>().held().settle(None, of);
    closed(app, &settled);
}

fn closed(app: &AppHandle, settled: &[Open]) {
    if settled.is_empty() {
        return;
    }
    for open in settled {
        crate::notice::withdraw(app, &notice_key(open.ask.id));
    }
    agent_access::tell(app);
}

/* THE PERSON'S EYE: asked for, never taken. */

/// The page drawing the browser where the person can see it, and its window: the one they are typing in, or the newest.
fn in_sight(app: &AppHandle) -> Option<(String, Window, bool)> {
    let watching = app.state::<Asking>().held().watching.clone();
    watching
        .into_iter()
        .filter_map(|label| {
            let page = app.get_webview(&label)?;
            let window = page.window();
            let seen =
                crate::frame::drawn(&page) && crate::windows::bounds::window_on_screen(&window);
            let focused = window.is_focused().unwrap_or(false);
            seen.then_some((label, window, focused))
        })
        .max_by_key(|(label, _, focused)| (*focused, label.len(), label.clone()))
}

fn attend(app: &AppHandle, ask: &Ask) {
    match in_sight(app) {
        Some((label, window, focused)) => {
            let _ = app.emit_to(EventTarget::webview(label), OPEN_EVENT, ());
            if !focused && ask.question.by_agent() {
                let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
            }
        }
        // `bring` shows this one itself.
        None if ask.question == Question::Pair => {}
        None => {
            let (title, body) = notice_words(ask);
            crate::notice::show(
                app,
                crate::setup_link::NoticeArgs {
                    key: notice_key(ask.id),
                    kind: crate::setup_link::NoticeKind::Asks,
                    title,
                    body,
                    path: Some(crate::notice::BROWSER.to_string()),
                    silent: false,
                },
            );
        }
    }
}

fn notice_key(id: u32) -> String {
    format!("browser-ask:{id}")
}

/// The notification's words, in English as every notification of the app's own is. Pure.
fn notice_words(ask: &Ask) -> (String, Option<String>) {
    let on = |site: &str| {
        site.split_once("://")
            .map_or(site, |(_, host)| host)
            .to_string()
    };
    let who = &ask.name;
    match &ask.question {
        Question::Site { site, why } => (
            format!("{who} asks to use {}", on(site)),
            Some(why.clone()).filter(|why| !why.trim().is_empty()),
        ),
        Question::Deed { site, .. } => (format!("{who} needs your OK on {}", on(site)), None),
        Question::SignIn { site, .. } => {
            (format!("{who} asks for your {} sign-in", on(site)), None)
        }
        Question::Pair => (format!("{who} asks to use Intentic Browser"), None),
    }
}

/// The browser in front of the person, by their press: the page of it on their screen, the window of its own used last, or
/// a new one, with its card open on what is asked (a page that just came up opens it by itself).
pub fn bring(app: &AppHandle) {
    let up = in_sight(app)
        .map(|(label, window, _)| (label, window))
        .or_else(|| {
            let label = newest_window(app)?;
            let window = app.get_window(&label)?;
            Some((label, window))
        });
    let Some((label, window)) = up else {
        return super::open_window(app, None, false);
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    if !shown(app).is_empty() {
        let _ = app.emit_to(EventTarget::webview(label), OPEN_EVENT, ());
    }
}

/// The label of the browser's own window opened last. Never a private one, which no agent is shown.
pub(super) fn newest_window(app: &AppHandle) -> Option<String> {
    app.state::<Browser>()
        .hosts()
        .iter()
        .filter(|(label, host)| label.starts_with(WINDOW) && host.private.is_none())
        .map(|(label, _)| label)
        // Labels count up.
        .max_by_key(|label| (label.len(), label.as_str().to_string()))
        .cloned()
}

/* WHAT A HOST ASKS. */

/// A page that draws the browser came up, or went: whether a question can be shown there.
#[tauri::command]
pub async fn browser_watch_agents(webview: Webview, on: bool) -> Result<(), String> {
    refused(&webview)?;
    let asking = webview.app_handle().state::<Asking>();
    let mut held = asking.held();
    if on {
        held.watching.insert(webview.label().to_string());
    } else {
        held.watching.remove(webview.label());
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_answer_agents(
    webview: Webview,
    id: u32,
    answer: Answer,
) -> Result<(), String> {
    refused(&webview)?;
    answered(webview.app_handle(), id, answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sandbox(url: &str) -> Paired {
        Paired {
            url: url.into(),
            token: "a-token-nobody-is-shown".into(),
            name: Some("My sandbox".into()),
            id: None,
        }
    }

    fn site(site: &str) -> Question {
        Question::Site {
            site: site.into(),
            why: "To read the build log.".into(),
        }
    }

    fn deed() -> Question {
        Question::Deed {
            site: "https://a.test".into(),
            about: "https://a.test/cart".into(),
            deed: Deed {
                kind: "click".into(),
                what: Some("Pay".into()),
                text: None,
                submit: None,
            },
        }
    }

    #[test]
    fn a_site_asked_for_again_joins_the_question_already_up() {
        let (a, b) = (sandbox("https://a.sbx"), sandbox("https://b.sbx"));
        let mut held = Held::default();
        let (first, mut said, new) = held.ask(1, &a, site("https://x.test")).unwrap();
        assert!(new);
        let (again, mut also, new) = held.ask(2, &a, site("https://x.test")).unwrap();
        assert_eq!((again.id, new), (first.id, false));
        assert!(held.ask(3, &b, site("https://x.test")).unwrap().2);
        assert!(held.ask(4, &a, site("https://y.test")).unwrap().2);
        held.settle(Some(Answer::Read), |open| open.ask.id == 1);
        assert_eq!(*said.borrow_and_update(), Some(Answer::Read));
        assert_eq!(*also.borrow_and_update(), Some(Answer::Read));
        assert_eq!(held.open.len(), 2);
    }

    #[test]
    fn a_question_taken_down_unanswered_says_so_to_the_call_waiting_on_it() {
        let mut held = Held::default();
        let (_, mut said, _) = held.ask(1, &sandbox("https://a.sbx"), deed()).unwrap();
        held.settle(None, |open| open.ask.question.by_agent());
        let heard = tauri::async_runtime::block_on(async {
            said.wait_for(Option::is_some).await.map(|said| *said).ok()
        });
        assert_eq!(heard, None);
    }

    /// One yes never counts for two payments: the call that asked first is told nobody answered.
    #[test]
    fn the_same_deed_asked_over_takes_the_place_of_the_first() {
        let (a, b) = (sandbox("https://a.sbx"), sandbox("https://b.sbx"));
        let mut held = Held::default();
        let (_, mut first, _) = held.ask(1, &a, deed()).unwrap();
        held.ask(2, &b, deed()).unwrap();
        held.ask(3, &a, site("https://x.test")).unwrap();
        assert!(held.asked_over(&a, &site("https://x.test")).is_empty());
        let gone: Vec<u32> = held
            .asked_over(&a, &deed())
            .iter()
            .map(|open| open.ask.id)
            .collect();
        assert_eq!(gone, [1]);
        assert_eq!(held.open.len(), 2);
        let heard = tauri::async_runtime::block_on(async {
            first.wait_for(Option::is_some).await.map(|said| *said).ok()
        });
        assert_eq!(heard, None);
    }

    #[test]
    fn one_sandbox_cannot_bury_the_person_in_questions() {
        let a = sandbox("https://a.sbx");
        let mut held = Held::default();
        for id in 0..u32::try_from(AT_ONCE).unwrap() {
            held.ask(id, &a, deed()).unwrap();
        }
        assert_eq!(held.ask(90, &a, deed()).unwrap_err(), TOO_MANY);
        assert!(held.ask(91, &sandbox("https://b.sbx"), deed()).is_ok());
        // Nor can a page that keeps sending links: the newest is the one asked about.
        held.ask(92, &a, Question::Pair).unwrap();
        held.ask(93, &sandbox("https://c.sbx"), Question::Pair)
            .unwrap();
        let pairs: Vec<u32> = held
            .open
            .iter()
            .filter(|open| open.ask.question == Question::Pair)
            .map(|open| open.ask.id)
            .collect();
        assert_eq!(pairs, [93]);
    }

    #[test]
    fn a_no_holds_for_that_site_and_that_sandbox_for_a_while() {
        let mut held = Held::default();
        let then = Instant::now();
        held.refused
            .insert(("https://a.sbx".into(), "https://x.test".into()), then);
        assert!(held.said_no("https://a.sbx", "https://x.test", then));
        assert!(!held.said_no("https://a.sbx", "https://y.test", then));
        assert!(!held.said_no("https://b.sbx", "https://x.test", then));
        assert!(!held.said_no("https://a.sbx", "https://x.test", then + NO_HOLDS));
    }

    #[test]
    fn each_question_takes_the_answers_it_was_asked_with() {
        for (question, takes) in [
            (site("https://x.test"), [true, true, false, true]),
            (deed(), [false, false, true, true]),
            (Question::Pair, [false, false, true, true]),
        ] {
            let answers = [Answer::Read, Answer::Act, Answer::Yes, Answer::No];
            assert_eq!(answers.map(|answer| question.takes(answer)), takes);
        }
    }

    #[test]
    fn a_page_is_told_who_asks_and_what_and_never_the_token() {
        let mut held = Held::default();
        let (ask, ..) = held.ask(7, &sandbox("https://a.sbx"), deed()).unwrap();
        assert_eq!(
            serde_json::to_value(&ask).unwrap(),
            json!({
                "id": 7,
                "name": "My sandbox",
                "host": "a.sbx",
                "kind": "deed",
                "site": "https://a.test",
                "about": "https://a.test/cart",
                "deed": { "kind": "click", "what": "Pay" }
            })
        );
        assert_eq!(
            notice_words(
                &held
                    .ask(8, &sandbox("https://a.sbx"), site("https://x.test"))
                    .unwrap()
                    .0
            ),
            (
                "My sandbox asks to use x.test".to_string(),
                Some("To read the build log.".to_string())
            )
        );
    }
}
