//! THE SANDBOX THIS COMPUTER CAME WITH (2026-12-27). An installed Intentic OS brings one: the first person to sign in at the
//! screen owns it, and has it without asking for one. Whose it is, and whether one is still to come, is the machine's to
//! keep (`ic os own-sandbox`, the OS's own ic), so it outlives a restart, a sign-out and this app; making it is this
//! file's, by the way every sandbox is made here (the account's row, a setup code, handed_setup.rs).
//!
//! Its image, which is most of the wait, is fetched before anybody signed in ([`begin`]).
//!
//! What a power cut left half made is taken up again when that person is next signed in. The row is asked for by a name of
//! this computer's own (`requestId`), so asked for twice it is one row, and after another install of the system the same
//! person has the same sandbox back. A second person is given none, and neither is anybody once the first removed it.
//!
//! No folder is kept in sync with it: that would hold every file twice on one disk, and its files are opened from here as
//! they are.

use std::process::Command;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};

use crate::account::{learn_account, platform_get, platform_post, Answered, Session};
use crate::processes::ProcessReport;
use crate::setup_link::{is_sandbox_id, Roster, SetupArgs};
use crate::state::AppState;

/// `ic os own-sandbox status --json`.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
struct Word {
    /// One is still to be made.
    wanted: bool,
    /// While it is: what the platform is asked for it by, and what it is called to begin with.
    #[serde(default)]
    computer: Option<Computer>,
    /// Whose it is.
    #[serde(default)]
    of: Option<Whose>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Computer {
    request: String,
    name: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Whose {
    account: String,
    sandbox: String,
    settled: bool,
}

#[derive(Default)]
struct Held {
    word: Word,
    /// An attempt of this app's is on.
    making: bool,
    /// This run of the app handed its setup over: another is its owner's to ask for.
    handed: bool,
    /// Why the last one came to nothing before there was a setup to say it.
    failed: Option<String>,
    /// It was made since the app started, and the account's list was not told with it yet.
    is_new: bool,
    /// Its tab was put on the screen.
    stands: bool,
    /// What the editor's pages were told last.
    told: Option<Value>,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);

fn held() -> MutexGuard<'static, Option<Held>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

fn with<T>(work: impl FnOnce(&mut Held) -> T) -> T {
    work(held().get_or_insert_with(Held::default))
}

/* WHAT THE BROWSER DRAWS OF IT. */

/// How far it is.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Making {
    /// 0 to 1, once it can be told.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share: Option<f64>,
    /// Why it stopped; [`pressed`] goes on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failed: Option<String>,
}

/// This computer's own sandbox, for the person signed in.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Own {
    pub id: String,
    /// What it is called until the account's list says.
    pub name: String,
    /// None once it is there.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub making: Option<Making>,
}

/// The id it goes by until the platform has given it one.
const TO_COME: &str = "own";

/// How it runs: its owner asked for none, so nobody was asked who handles the code. Its assistants look after that themselves
/// (hands-off, which the platform reads from this name: its sandbox/profiles/profiles.ts), and its settings change it.
const PROFILE: &str = "desk";

const STOPPED: &str = "Setting it up was stopped.";

/// What there is to draw of it for `email`, from how it stands, its setup's `run` and whether the account `lists` it. Pure.
fn seen(held: &Held, email: &str, run: Option<&ProcessReport>, roster: &Roster) -> Option<Own> {
    let name = held
        .word
        .computer
        .as_ref()
        .map(|computer| computer.name.clone());
    let own = |id: &str, making| Own {
        id: id.to_string(),
        name: name.clone().unwrap_or_default(),
        making,
    };
    let Some(of) = &held.word.of else {
        // Nobody's yet: this person's as soon as they are seen to be signed in.
        let there = held.word.wanted && (held.making || held.failed.is_some());
        return there.then(|| {
            let failed = held.failed.clone();
            own(
                TO_COME,
                Some(Making {
                    share: None,
                    failed,
                }),
            )
        });
    };
    if of.account != key_of(email) {
        return None;
    }
    if of.settled {
        let is_there = held.is_new || lists(roster, &of.sandbox);
        return is_there.then(|| own(&of.sandbox, None));
    }
    if !held.word.wanted {
        return None;
    }
    if run.is_some_and(answers_already) {
        return Some(own(&of.sandbox, None));
    }
    let making = match run {
        _ if held.failed.is_some() => Making {
            share: None,
            failed: held.failed.clone(),
        },
        Some(run) if matches!(run.state.as_str(), "failed" | "stopped") => Making {
            share: None,
            failed: Some(run.failure.clone().unwrap_or_else(|| STOPPED.to_string())),
        },
        Some(run) => Making {
            share: run.percent.map(|percent| (percent / 100.0).clamp(0.0, 1.0)),
            failed: None,
        },
        None => Making {
            share: None,
            failed: (!held.making).then(|| STOPPED.to_string()),
        },
    };
    Some(own(&of.sandbox, Some(making)))
}

/// Whether the sandbox is there to be used while its setup goes on: connecting this computer to it comes last. Pure.
fn answers_already(run: &ProcessReport) -> bool {
    run.state == "running" && run.step.as_deref() == Some(crate::folder_setup::WARM_FROM)
}

/// This computer's own sandbox as it stands, while its owner is signed in.
pub fn own(app: &AppHandle) -> Option<Own> {
    let roster = app.state::<AppState>().roster();
    let email = roster.account.as_ref()?.email.clone();
    let run = run_of(app);
    with(|held| {
        let own = seen(held, &email, run.as_ref(), &roster);
        // From here on the list says whether the account still has it.
        let id = own.as_ref().filter(|own| own.making.is_none());
        held.is_new &= !id.is_some_and(|own| lists(&roster, &own.id));
        own
    })
}

fn lists(roster: &Roster, id: &str) -> bool {
    roster.sandboxes.iter().any(|entry| entry.id == id)
}

/// Its setup, where one runs or has ended.
fn run_of(app: &AppHandle) -> Option<ProcessReport> {
    let id = with(|held| held.word.of.as_ref().map(|of| of.sandbox.clone()))?;
    crate::processes::get(app, &format!("{}{id}", crate::handed_setup::PREFIX))
}

/// Something of a run moved (processes.rs): the strips hear how far it is.
pub fn moved(app: &AppHandle) {
    let is_making = held()
        .as_ref()
        .is_some_and(|held| held.word.wanted && held.word.of.is_some());
    if !is_making {
        return;
    }
    changed(app);
    if run_of(app).as_ref().is_some_and(answers_already) {
        // Off the thread that tells of the run, which tells the strips too.
        let app = app.clone();
        std::thread::spawn(move || stand(&app));
    }
}

/// Its tab, once: whoever closes it meanwhile is not given it again.
fn stand(app: &AppHandle) {
    if !with(|held| std::mem::replace(&mut held.stands, true)) {
        crate::seams::browser().own_sandbox_made(app);
    }
}

/// What every strip draws of it, and what the editor's pages go by: an account's first sandbox is not to be asked for in one
/// while it is being made, and a new tab has the apps of this one, pinned or not.
fn changed(app: &AppHandle) {
    crate::seams::browser().sandboxes_changed(app);
    let now = json!(own(app));
    let is_news = with(|held| held.told.replace(now.clone()) != Some(now.clone()));
    if is_news {
        for page in crate::seams::browser().editors(app) {
            page.eval(&script(&now));
        }
    }
}

/// The word on it to a page of the editor's as it begins (windows/hosted.rs).
pub(crate) fn page_script(app: &AppHandle) -> String {
    script(&json!(own(app)))
}

fn script(now: &Value) -> String {
    format!("window.__INTENTIC_OWN_SANDBOX__ = {now}; window.dispatchEvent(new Event('intentic-own-sandbox'));")
}

/* WHAT THE MACHINE KEEPS OF IT. */

const LIMIT: Duration = Duration::from_secs(20);

fn ic(args: &[&str]) -> Result<intentic_ic_client::Ran, String> {
    let mut command = Command::new(crate::machine::Image::installed().ic);
    command.args(["os", "own-sandbox"]).args(args);
    command.envs(crate::commands::app_env(crate::commands::VERSION));
    let ran = intentic_ic_client::ask(command, LIMIT)
        .map_err(|error| format!("ic os would not run: {error}"))?;
    if ran.success() {
        Ok(ran)
    } else {
        Err(ran.why("ic os own-sandbox"))
    }
}

/// Asks how it stands, and keeps the answer. BLOCKING, for a moment.
fn read() -> Result<Word, String> {
    let ran = ic(&["status", "--json"])?;
    let word: Word = serde_json::from_str(ran.answer.trim())
        .map_err(|error| format!("ic os own-sandbox said what this app cannot read: {error}"))?;
    with(|held| held.word = word.clone());
    Ok(word)
}

/// The person, told apart from any other without the machine keeping their address. Pure.
fn key_of(email: &str) -> String {
    use sha2::Digest;
    let hash = sha2::Sha256::digest(email.trim().to_lowercase().as_bytes());
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}

/* BEFORE ANYBODY SIGNED IN. */

const ONLINE: &str = "/run/os/network.json";

fn is_online() -> bool {
    let link: Option<Value> = std::fs::read_to_string(ONLINE)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok());
    link.is_some_and(|link| link["online"] == true)
}

/// On an Intentic OS whose sandbox is still to come, its image is fetched from the first moment there is a network, whether
/// anybody signed in or not (onboarding.rs, which steps aside for the pages the person waits for).
pub fn begin(app: &AppHandle) {
    if !crate::machine::is_intentic_os() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let word = read().or_else(|_| {
            // The system may be a moment behind the screen.
            std::thread::sleep(PAUSE);
            read()
        });
        match word {
            Ok(word) if word.wanted => {}
            Ok(_) => {
                changed(&app);
                return crate::seams::browser().own_sandbox_made(&app);
            }
            Err(error) => return eprintln!("intentic: this computer's own sandbox: {error}"),
        }
        // Someone may have been signed in all along.
        account_known(&app);
        until(is_online, Duration::MAX);
        until(crate::scripts::engine_listening, Duration::MAX);
        crate::onboarding::fetch_ahead(&app);
    });
}

/// Rests until `there` holds, for `limit` at most.
fn until(there: fn() -> bool, limit: Duration) {
    let from = std::time::Instant::now();
    // allow(product-polling): the system writes whether the network is up into a file and Docker says nothing as it starts; once a second, only on a computer whose own sandbox is still to be made
    while !there() && from.elapsed() < limit {
        std::thread::sleep(Duration::from_secs(1));
    }
}

/* MAKING IT. */

/// Somebody is signed in, or nobody any more: theirs is made if it is still to be. One that failed waits for its owner's
/// press, or for the next time they sign in.
pub fn account_known(app: &AppHandle) {
    let account = app.state::<AppState>().roster().account;
    let has_run = run_of(app).is_some();
    let goes = with(|held| {
        let Some(account) = &account else {
            (held.failed, held.handed) = (None, false);
            return false;
        };
        let is_theirs = step(&held.word, &key_of(&account.email)) != Step::Nothing;
        is_theirs && held.failed.is_none() && !held.handed && !has_run
    });
    if goes {
        make(app);
    }
}

/// The account's own page told who is signed in and what they have.
pub fn roster_told(app: &AppHandle) {
    account_known(app);
    let is_coming = own(app).is_some_and(|own| own.making.is_some());
    if is_coming && app.state::<AppState>().roster().sandboxes.is_empty() {
        crate::seams::browser().own_sandbox_coming(app);
    }
    changed(app);
}

/// Its owner opened it while there is nothing to open: one that stopped goes on.
pub fn pressed(app: &AppHandle) {
    let making = own(app).and_then(|own| own.making);
    if making.is_none_or(|making| making.failed.is_none()) {
        return;
    }
    if let Some(run) = run_of(app) {
        crate::processes::clear(app, &run.id);
    }
    make(app);
}

/// Its setup ended well (handed_setup.rs): it is there, and nothing of it is left to do.
pub fn made(app: &AppHandle, sandbox: Option<&str>) {
    let is_own = with(|held| {
        let of = held.word.of.as_ref().filter(|of| !of.settled);
        of.is_some_and(|of| Some(of.sandbox.as_str()) == sandbox)
    });
    if !is_own {
        return;
    }
    if let Err(error) = settle() {
        eprintln!("intentic: this computer's own sandbox was made, and ic was not told: {error}");
        return;
    }
    with(|held| held.is_new = true);
    changed(app);
    stand(app);
}

fn settle() -> Result<(), String> {
    ic(&["settle"])?;
    let name = with(|held| held.word.computer.clone());
    read()?;
    // What it is called until the account's list says so is still wanted.
    with(|held| held.word.computer = name);
    Ok(())
}

fn make(app: &AppHandle) {
    let is_mine = with(|held| held.word.wanted && !std::mem::replace(&mut held.making, true));
    if !is_mine {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        with(|held| held.failed = None);
        changed(&app);
        let ended = attempt(&app);
        if let Err(why) = &ended {
            eprintln!("intentic: this computer's own sandbox: {why}");
        }
        with(|held| {
            held.making = false;
            held.failed = ended.err();
        });
        changed(&app);
    });
}

/// How often the platform is asked before it is said to be out of reach, and how far apart: a computer that just joined its
/// network often has nothing for the first seconds.
const TRIES: u32 = 4;
const PAUSE: Duration = Duration::from_secs(4);
const ENGINE_STARTS: Duration = Duration::from_secs(60);

fn attempt(app: &AppHandle) -> Result<(), String> {
    let mut tries = 1;
    // allow(product-polling): a request the platform did not answer is asked again, and nothing says when it can be reached; four tries in all, then its owner's press
    loop {
        match tauri::async_runtime::block_on(start(app)) {
            Err(Stop::Unreached(_)) if tries < TRIES => {
                tries += 1;
                std::thread::sleep(PAUSE);
            }
            Err(Stop::Unreached(why) | Stop::Refused(why)) => return Err(why),
            Ok(()) => return Ok(()),
        }
    }
}

/// Why an attempt came to nothing.
#[derive(Debug, PartialEq)]
enum Stop {
    /// The platform did not answer: the same again may.
    Unreached(String),
    Refused(String),
}

/// What there is to do for the person signed in, whose key is `me`. Pure.
#[derive(Debug, PartialEq)]
enum Step<'a> {
    Nothing,
    /// The first: the row is asked for.
    First(&'a Computer),
    /// Theirs already, and not there yet.
    GoOn(&'a Whose),
}

fn step<'a>(word: &'a Word, me: &str) -> Step<'a> {
    match (&word.of, &word.computer) {
        _ if !word.wanted => Step::Nothing,
        (None, Some(computer)) => Step::First(computer),
        (Some(of), _) if of.account == me && !of.settled => Step::GoOn(of),
        _ => Step::Nothing,
    }
}

async fn start(app: &AppHandle) -> Result<(), Stop> {
    let window = crate::folder_setup::any_window(app);
    let window = window.as_ref();
    // By the session its row is made with, whoever the pages last said is signed in.
    let me = match learn_account(app, window).await {
        Session::Someone(account) => key_of(&account.email),
        Session::Nobody => return Ok(()),
        Session::Unknown => {
            return Err(Stop::Unreached(
                "Intentic could not be reached. Check the network and try again.".into(),
            ))
        }
    };
    let word = read().map_err(Stop::Refused)?;
    let row = match step(&word, &me) {
        Step::Nothing => return Ok(()),
        Step::First(computer) => first_row(app, window, computer).await?,
        Step::GoOn(of) => match still_has(app, window, &of.sandbox).await? {
            Some(row) => row,
            // They removed it before it was there.
            None => return settle().map_err(Stop::Refused),
        },
    };
    // The computer may have started a moment ago, and a code is good for a while only.
    until(crate::scripts::engine_listening, ENGINE_STARTS);
    let minted = crate::project::mint_code(app, window, &row.id, Some(PROFILE))
        .await
        .map_err(Stop::Unreached)?;
    let (code, slug) = match crate::project::minted_code(minted) {
        crate::project::Minted::Code {
            code,
            slug: Some(slug),
            ..
        } => (code, slug),
        crate::project::Minted::Code { .. } => {
            return Err(Stop::Refused(
                "The platform's answer didn't say where the sandbox will be.".into(),
            ))
        }
        // They signed out meanwhile.
        crate::project::Minted::SignedOut => return Ok(()),
        crate::project::Minted::Refused(why) => return Err(Stop::Refused(why)),
    };
    // Its windows are its owner's own from the first one, which the container is made for (`ic os own-sandbox claim`).
    ic(&["claim", &slug, "--sandbox", &row.id, "--account", &me]).map_err(Stop::Refused)?;
    read().map_err(Stop::Refused)?;
    with(|held| held.handed = true);
    crate::handed_setup::app::hand_over(
        app,
        SetupArgs {
            code,
            sandbox_id: Some(row.id),
            name: Some(row.name),
            cf_token: None,
            sync_dir: None,
            platform_url: None,
            project: None,
            slug: Some(slug),
            minted_at: None,
            profile: Some(PROFILE.to_string()),
        },
    );
    Ok(())
}

/// A sandbox of the account's, as the platform says it.
#[derive(Debug, Clone, PartialEq)]
struct Row {
    id: String,
    name: String,
    /// Where one that has run before answers, if it still runs.
    ran_at: Option<String>,
    /// It runs on a machine of ours.
    hosted: bool,
}

/// Pure.
fn row_of(said: &Value) -> Option<Row> {
    let id = said["id"].as_str().filter(|id| is_sandbox_id(id))?;
    let ran = !said["lastSeenAt"].is_null();
    Some(Row {
        id: id.to_string(),
        name: said["name"].as_str()?.to_string(),
        ran_at: said["daemonUrl"]
            .as_str()
            .filter(|_| ran)
            .map(str::to_string),
        hosted: said["hosted"] == true,
    })
}

/// What the platform is asked for one more by, where the sandbox it has for this computer, `taken`, runs elsewhere now. A
/// UUID as the first is, and the same each time. Pure.
fn beside(request: &str, taken: &str) -> String {
    let hex = key_of(&format!("{request} {taken}"));
    format!(
        "{}-{}-8{}-a{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[13..16],
        &hex[17..20],
        &hex[20..32]
    )
}

/// The row for this computer's sandbox: the one it had before the system was installed again, if that person still has it,
/// or a new one. One that was moved to another computer meanwhile is left there.
async fn first_row(
    app: &AppHandle,
    window: Option<&Webview>,
    computer: &Computer,
) -> Result<Row, Stop> {
    let row = create(app, window, &computer.name, &computer.request).await?;
    let lives = match &row.ran_at {
        _ if row.hosted => true,
        Some(at) => answers(at).await,
        None => false,
    };
    if !lives {
        return Ok(row);
    }
    let request = beside(&computer.request, &row.id);
    create(app, window, &computer.name, &request).await
}

async fn create(
    app: &AppHandle,
    window: Option<&Webview>,
    name: &str,
    request: &str,
) -> Result<Row, Stop> {
    let ask = json!({ "name": name, "requestId": request });
    let said = asked(platform_post(app, window, "/rpc/sandbox/create", &ask).await)?;
    row_of(&said).ok_or_else(|| {
        Stop::Refused("The platform's answer didn't name the new sandbox.".to_string())
    })
}

/// The account's sandbox `id`, if it still has it.
async fn still_has(
    app: &AppHandle,
    window: Option<&Webview>,
    id: &str,
) -> Result<Option<Row>, Stop> {
    let said = asked(platform_get(app, window, "/rpc/sandbox/list").await)?;
    let Some(rows) = said["sandboxes"].as_array() else {
        return Err(Stop::Unreached(
            "The platform's answer didn't list the account's sandboxes.".into(),
        ));
    };
    Ok(rows.iter().filter_map(row_of).find(|row| row.id == id))
}

/// What the platform said, where it did. Pure.
fn asked(answered: Result<Answered, String>) -> Result<Value, Stop> {
    match answered.map_err(Stop::Unreached)? {
        Answered::Json { status, body } if (200..300).contains(&status) => Ok(body),
        Answered::Json { status, body } if status >= 500 => {
            Err(Stop::Unreached(crate::project::refused_by(status, &body)))
        }
        Answered::Json { status, body } => {
            Err(Stop::Refused(crate::project::refused_by(status, &body)))
        }
        Answered::SignedOut => Err(Stop::Refused("Sign in again to set it up.".to_string())),
    }
}

/// Whether a sandbox answers at `address` now.
async fn answers(address: &str) -> bool {
    crate::tls::install_provider();
    let client = reqwest::Client::builder().timeout(Duration::from_secs(5));
    let Ok(client) = client.build() else {
        return false;
    };
    let health = format!("{}/health", address.trim_end_matches('/'));
    let answer = client.get(health).send().await;
    answer.is_ok_and(|answer| answer.status().is_success())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setup_link::{RosterAccount, RosterEntry};

    const ANN: &str = "Ann@a.test";

    fn due() -> Word {
        serde_json::from_value(json!({
            "wanted": true, "computer": { "request": "r", "name": "ThinkPad T14s" }, "of": null
        }))
        .unwrap()
    }

    fn anns(settled: bool) -> Word {
        serde_json::from_value(json!({
            "wanted": !settled,
            "computer": if settled { Value::Null } else { json!({ "request": "r", "name": "ThinkPad T14s" }) },
            "of": { "account": key_of(ANN), "sandbox": "s1", "slug": "box", "settled": settled },
        }))
        .unwrap()
    }

    fn holds(word: Word) -> Held {
        Held {
            word,
            ..Held::default()
        }
    }

    fn roster(ids: &[&str]) -> Roster {
        let entry = |id: &&str| RosterEntry {
            id: (*id).into(),
            name: "Mine".into(),
            place: "own".into(),
            shared: false,
            here: false,
            image: None,
            address: None,
        };
        Roster {
            account: Some(RosterAccount {
                email: ANN.into(),
                name: None,
                image: None,
            }),
            sandboxes: ids.iter().map(entry).collect(),
        }
    }

    fn run(state: &str, percent: Option<f64>, failure: Option<&str>) -> ProcessReport {
        ProcessReport {
            percent,
            failure: failure.map(str::to_string),
            ..ProcessReport::of("sandbox-setup", "s1", state)
        }
    }

    #[test]
    fn the_first_person_gets_it_and_only_they_go_on_with_it() {
        let (ann, bob) = (key_of(ANN), key_of("bob@a.test"));
        assert_eq!(ann, key_of(" ann@a.test"));
        assert!(matches!(step(&due(), &bob), Step::First(computer) if computer.request == "r"));
        assert!(matches!(step(&anns(false), &ann), Step::GoOn(of) if of.sandbox == "s1"));
        assert_eq!(step(&anns(false), &bob), Step::Nothing);
        assert_eq!(step(&anns(true), &ann), Step::Nothing);
        assert_eq!(step(&Word::default(), &ann), Step::Nothing);
    }

    #[test]
    fn its_row_is_there_from_the_sign_in_and_says_how_far_it_is() {
        let none = roster(&[]);
        let making = |held: &Held, run: Option<&ProcessReport>| {
            let own = seen(held, ANN, run, &none).unwrap();
            assert_eq!(own.name, "ThinkPad T14s");
            (own.id, own.making.unwrap())
        };
        let mut held = holds(due());
        assert_eq!(seen(&held, ANN, None, &none), None, "nobody asked yet");
        held.making = true;
        let going = |share| Making {
            share,
            failed: None,
        };
        assert_eq!(making(&held, None), (TO_COME.to_string(), going(None)));
        let mut held = holds(anns(false));
        held.making = true;
        assert_eq!(making(&held, None), ("s1".to_string(), going(None)));
        held.making = false;
        let halfway = run("running", Some(42.0), None);
        assert_eq!(making(&held, Some(&halfway)).1, going(Some(0.42)));
        let failed = |why: &str| Making {
            share: None,
            failed: Some(why.to_string()),
        };
        let broke = run("failed", Some(42.0), Some("No room left."));
        assert_eq!(making(&held, Some(&broke)).1, failed("No room left."));
        assert_eq!(
            making(&held, Some(&run("stopped", None, None))).1,
            failed(STOPPED)
        );
        assert_eq!(making(&held, None).1, failed(STOPPED));
        assert_eq!(seen(&held, "bob@a.test", None, &none), None);
    }

    #[test]
    fn it_is_there_from_when_it_answers_whatever_its_setup_still_does() {
        let held = holds(anns(false));
        let at = |state, step: &str| {
            let run = ProcessReport {
                step: Some(step.into()),
                ..run(state, Some(90.0), None)
            };
            seen(&held, ANN, Some(&run), &roster(&[])).unwrap().making
        };
        assert_eq!(at("running", "connecting-machine"), None);
        assert!(at("running", "verifying").is_some());
        assert!(at("failed", "connecting-machine").is_some());
    }

    #[test]
    fn once_made_it_is_the_computers_own_for_as_long_as_the_account_has_it() {
        let mut held = holds(anns(true));
        let there = seen(&held, ANN, None, &roster(&["s1", "s2"])).unwrap();
        assert_eq!((there.id.as_str(), there.making), ("s1", None));
        assert_eq!(seen(&held, ANN, None, &roster(&["s2"])), None, "removed");
        // The pages' list may be from before it was made.
        held.is_new = true;
        assert!(seen(&held, ANN, None, &roster(&["s2"])).is_some());
        assert_eq!(seen(&held, "bob@a.test", None, &roster(&["s1"])), None);
    }

    #[test]
    fn a_row_that_ran_before_says_where() {
        let said = |more: Value| {
            let mut said = json!({ "id": "s1", "name": "PC", "daemonUrl": "https://box.test", "lastSeenAt": null });
            for (key, value) in more.as_object().unwrap() {
                said[key] = value.clone();
            }
            row_of(&said).unwrap()
        };
        assert_eq!(said(json!({})).ran_at, None);
        let ran = said(json!({ "lastSeenAt": "2026-12-01T00:00:00Z", "hosted": true }));
        assert_eq!(ran.ran_at.as_deref(), Some("https://box.test"));
        assert!(ran.hosted);
        assert_eq!(row_of(&json!({ "id": "../x", "name": "PC" })), None);
    }

    #[test]
    fn another_computers_is_left_there_and_the_next_asked_for_is_always_the_same() {
        let next = beside("r", "s1");
        assert_eq!(next, beside("r", "s1"));
        assert_ne!(next, beside("r", "s2"));
        assert_eq!((next.len(), &next[14..15], &next[19..20]), (36, "8", "a"));
    }

    #[test]
    fn a_platform_that_is_down_is_asked_again_and_a_refusal_is_said() {
        let json = |status| {
            Ok(Answered::Json {
                status,
                body: json!({ "message": "No." }),
            })
        };
        assert!(asked(json(200)).is_ok());
        assert!(matches!(asked(json(502)), Err(Stop::Unreached(_))));
        assert!(matches!(asked(json(403)), Err(Stop::Refused(why)) if why.ends_with(": No.")));
        assert!(matches!(asked(Err("x".into())), Err(Stop::Unreached(_))));
    }
}
