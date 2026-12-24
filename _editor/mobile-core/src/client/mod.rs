//! The client the app drives: the platform session, the sandboxes, and the open sandbox's link. It keeps what it
//! learns in the store and says it as whole-state events, store first, so a cold start shows the last board before
//! any network answers.

mod access;
mod act;
mod asks;
mod board;
mod chrome;
mod composer;
mod conversations;
mod counts;
mod drafts;
mod google;
mod link;
mod listed;
mod logo;
mod notify;
mod passkey;
mod pickers;
mod picture;
mod push;
mod title;
mod waiting;
mod wallet;

use crate::bridge::{
    Config, Event, Outcome, Placement, ReportReason, Request, SandboxAccess, SandboxRow,
    SessionState,
};
use crate::conversation::Conversation;
use crate::net::Auth;
use crate::net::Http;
use crate::session::{Platform, SessionError, SignedInAs};
use crate::store::{Store, StoreError};
use crate::wire::agents::AgentSummary;
use crate::wire::attach::{AgentTranscript, TRANSCRIPT, transcript_query};
use crate::wire::platform::{MessageReport, MessageReportReason, SandboxSummary};
use crate::wire::session::DaemonSession;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::Mutex;
use tokio::task::JoinHandle;

pub(crate) type Sink = Box<dyn Fn(Event) + Send + Sync>;

// Store keys. Secrets: the platform cookie, one daemon session per sandbox (`sandbox:<id>`), and the Google token
// sessions are minted from (google.rs).
const PLATFORM: &str = "platform";
const EMAIL: &str = "email";
const SANDBOXES: &str = "sandboxes";
// The platform database the kept sandboxes are confirmed by (listed.rs).
const SANDBOXES_IDENTITY: &str = "sandboxes-identity";
const OPEN: &str = "open";

fn failed(error: SessionError) -> Outcome {
    // A refusal's body names its case: Better Auth's `{code, message}` and oRPC's `{code, message, ...}` alike.
    let code = match &error {
        SessionError::Http(crate::net::HttpError::Status { status, body }) => {
            serde_json::from_str::<crate::wire::auth::AuthError>(body)
                .ok()
                .and_then(|refusal| refusal.code)
                // Better Auth's rate limiter answers a bare 429.
                .or_else(|| (*status == 429).then(|| "TOO_MANY_REQUESTS".to_owned()))
        }
        _ => None,
    };
    Outcome::Failed {
        message: error.to_string(),
        code,
    }
}

/// One sandbox as the switcher draws it: its tier, where it runs (the web's `placement.ts`, from what the platform
/// lists), whether it is someone else's, and whether its machine sleeps; and what its daemon last said this person may
/// do there (access.rs).
fn sandbox_row(sandbox: &SandboxSummary, access: Option<SandboxAccess>) -> SandboxRow {
    let tier = sandbox.tier();
    let owner = tier == crate::wire::session::MemberTier::Owner;
    let hosted_state = sandbox
        .hosted
        .as_ref()
        .and_then(|hosted| hosted.state.clone());
    // Location, not ownership: a colleague's hosted sandbox is in Intentic's cloud, and the Shared pill says whose.
    let (placement, placement_detail) = match &sandbox.hosted {
        Some(hosted) => (
            Placement::Cloud,
            Some(hosted.region.clone()).filter(|region| !region.is_empty()),
        ),
        None if !owner => (Placement::Shared, None),
        None => (
            Placement::Own,
            sandbox
                .daemon_url
                .as_deref()
                .and_then(|url| reqwest::Url::parse(url).ok())
                .and_then(|url| url.host_str().map(str::to_owned)),
        ),
    };
    SandboxRow {
        id: sandbox.id.clone(),
        name: sandbox.name.clone(),
        role: tier.as_str().to_owned(),
        asleep: hosted_state.as_deref() == Some("asleep"),
        placement,
        placement_detail,
        shared: !owner,
        hosted_state,
        // Never checked in, on a row of the reader's own (`unfinishedSandboxes`): its setup was left unfinished.
        unfinished: owner && sandbox.last_seen_at.is_none(),
        logo: logo::logo(sandbox.image.as_deref()),
        access,
    }
}

fn board_key(sandbox: &str) -> String {
    format!("board:{sandbox}")
}

fn session_key(sandbox: &str) -> String {
    format!("sandbox:{sandbox}")
}

#[derive(Default)]
struct State {
    platform: Option<SignedInAs>,
    /// The account's picture, in base64 (picture.rs).
    picture: Option<String>,
    sandboxes: Vec<SandboxSummary>,
    open: Option<String>,
    link: Option<JoinHandle<()>>,
    /// The app is in sight (`Request::Visible`); a core a notification started is not until the app says so.
    visible: bool,
}

pub(crate) struct Client {
    http: Http,
    config: Config,
    store: Mutex<Store>,
    events: Sink,
    state: tokio::sync::Mutex<State>,
    /// The conversations the app has open, by agent id: read by the JNI row functions, so behind a plain lock.
    conversations: Mutex<HashMap<String, conversations::Open>>,
    /// Rung when what [`Client::daemon`] answers may have changed: the link minted a session (link.rs), the sandboxes'
    /// list (their addresses) changed. A conversation waiting for its daemon waits on it rather than looking every second.
    daemon_known: tokio::sync::Notify,
    /// The one outstanding ask for a fresh Google token (google.rs).
    google_ask: Mutex<google::Ask>,
    /// Counts the app's answers to that ask: every sandbox waiting on one watches it.
    google_fresh: tokio::sync::watch::Sender<u64>,
    // Redesign area 2 (core).
    /// What the board lays over the roster: waiting cards' asks, answers given here, conversations just started.
    overlay: Mutex<asks::Overlay>,
    /// How many agents' asks are read at once, so a board of many waiting cards is not a burst of streams.
    ask_reads: tokio::sync::Semaphore,
    /// The bottom bar's counts for the open sandbox, and the reads that keep them.
    tally: Mutex<counts::Tally>,
    /// The other sandboxes' waiting counts, while the app watches them.
    watch: Mutex<waiting::Watch>,
    /// The unsent words on their way to a sandbox, and how much of the open one's is held here.
    drafts: Mutex<drafts::Drafts>,
    /// Payment cards read for their yes, and the owner's wallets as last read (wallet.rs).
    wallet: Mutex<wallet::Wallet>,
}

impl Client {
    pub(crate) fn new(config: Config, store: Store, events: Sink) -> Client {
        Client {
            http: Http::new(),
            config,
            store: Mutex::new(store),
            events,
            state: tokio::sync::Mutex::new(State::default()),
            conversations: Mutex::new(HashMap::new()),
            daemon_known: tokio::sync::Notify::new(),
            google_ask: Mutex::new(google::Ask::default()),
            google_fresh: tokio::sync::watch::Sender::new(0),
            overlay: Mutex::new(asks::Overlay::default()),
            ask_reads: tokio::sync::Semaphore::new(2),
            tally: Mutex::new(counts::Tally::default()),
            watch: Mutex::new(waiting::Watch::default()),
            drafts: Mutex::new(drafts::Drafts::default()),
            wallet: Mutex::new(wallet::Wallet::default()),
        }
    }

    /// `agent`'s rows, for the app's list to read.
    pub(crate) fn conversation(&self, agent: &str) -> Option<Arc<Mutex<Conversation>>> {
        let open = self.conversations.lock().ok()?;
        open.get(agent).map(|open| open.rows.clone())
    }

    /// The open sandbox's daemon address and session token, once the link has minted one.
    async fn daemon(&self, sandbox: &str) -> Option<(String, String)> {
        let base = {
            let state = self.state.lock().await;
            state
                .sandboxes
                .iter()
                .find(|summary| summary.id == sandbox)?
                .daemon_url
                .clone()?
        };
        let session: Option<DaemonSession> = self.stored(|store| {
            Ok(store
                .secret(&session_key(sandbox))?
                .and_then(|json| serde_json::from_str(&json).ok()))
        });
        Some((base, session?.token))
    }

    async fn open_conversation(&'static self, agent: String) {
        let Some(sandbox) = self.state.lock().await.open.clone() else {
            return;
        };
        let Ok(mut open) = self.conversations.lock() else {
            return;
        };
        if let Some(held) = open.get(&agent) {
            // A screen made again (a new look, a rotation) goes on with the conversation it had, from the rows it has.
            conversations::said_again(self, &agent, &held.rows);
            return;
        }
        // The board knows whether a run is going; until it says, try attaching once.
        let (runs, watching) = tokio::sync::watch::channel(Some(String::new()));
        let rows = Arc::new(Mutex::new(Conversation::default()));
        let task = tokio::spawn(conversations::follow(
            self,
            sandbox,
            agent.clone(),
            rows.clone(),
            watching,
        ));
        open.insert(agent, conversations::Open { rows, task, runs });
    }

    fn close_conversation(&self, agent: &str) {
        if let Ok(mut open) = self.conversations.lock()
            && let Some(open) = open.remove(agent)
        {
            open.task.abort();
        }
    }

    fn close_conversations(&self) {
        if let Ok(mut open) = self.conversations.lock() {
            for (_, open) in open.drain() {
                open.task.abort();
            }
        }
    }

    /// A send started `run` in `agent`'s conversation: attach to it now rather than when the board says so.
    fn run_started(&self, agent: &str, run: String) {
        if let Ok(open) = self.conversations.lock()
            && let Some(open) = open.get(agent)
        {
            open.runs.send_replace(Some(run));
        }
    }

    /// Tells each open conversation its agent's run as the board now sees it.
    fn runs_changed(&self, agents: &[AgentSummary]) {
        let Ok(open) = self.conversations.lock() else {
            return;
        };
        for agent in agents {
            if let Some(open) = open.get(&agent.id) {
                open.runs.send_if_modified(|run| {
                    let changed = *run != agent.run;
                    *run = agent.run.clone();
                    changed
                });
            }
        }
    }

    async fn older_rows(&self, agent: &str) -> Result<(), SessionError> {
        let Some(rows) = self.conversation(agent) else {
            return Ok(());
        };
        let Some(sandbox) = self.state.lock().await.open.clone() else {
            return Ok(());
        };
        let Some((base, token)) = self.daemon(&sandbox).await else {
            return Ok(());
        };
        let Some(before) = rows
            .lock()
            .ok()
            .filter(|held| held.more())
            .map(|held| held.from())
        else {
            return Ok(());
        };
        let url = format!(
            "{base}{}{}",
            TRANSCRIPT.path_with(&[("id", agent)]),
            transcript_query(Some(before), Some(10))
        );
        let page = self
            .http
            .json::<AgentTranscript>(
                reqwest::Method::GET,
                &url,
                Auth::Bearer(&token),
                &[],
                None::<&()>,
            )
            .await?;
        if let Ok(mut held) = rows.lock()
            // Another page landed first: this one is no longer the one above.
            && held.from() == before
        {
            let change = held.older(page.value);
            self.emit(Event::Rows {
                agent: agent.to_owned(),
                count: held.len() as u32,
                change: match change {
                    crate::conversation::Change::Inserted { at, count } => {
                        crate::bridge::RowChange::Inserted {
                            at: at as u32,
                            count: count as u32,
                        }
                    }
                    _ => crate::bridge::RowChange::Reset,
                },
                live: held.live(),
                more: held.more(),
            });
        }
        Ok(())
    }

    fn platform(&self) -> Platform<'_> {
        Platform {
            http: &self.http,
            api: &self.config.api_url,
            web: &self.config.web_url,
        }
    }

    pub(crate) fn emit(&self, event: Event) {
        (self.events)(event);
    }

    /// Runs `work` on the store; a store that fails is logged and read as empty, never a crash.
    fn stored<T: Default>(&self, work: impl FnOnce(&Store) -> Result<T, StoreError>) -> T {
        match self.store.lock() {
            Ok(store) => work(&store).unwrap_or_else(|error| {
                log::warn!("store: {error}");
                T::default()
            }),
            Err(_) => T::default(),
        }
    }

    /// What the app sees first: the kept session, sandboxes and board, then the same refreshed from the network.
    pub(crate) async fn boot(&'static self) {
        let cookie: Option<String> = self.stored(|store| store.secret(PLATFORM));
        let email: Option<String> = self.stored(|store| store.get(EMAIL));
        let sandboxes: Vec<SandboxSummary> = self
            .stored(|store| store.get_json(SANDBOXES))
            .unwrap_or_default();
        let open: Option<String> = self.stored(|store| store.get(OPEN));
        let signed_in = match (cookie, email) {
            (Some(cookie), Some(email)) => Some(SignedInAs {
                cookie,
                email,
                image: None,
            }),
            _ => None,
        };
        {
            let mut state = self.state.lock().await;
            state.picture = signed_in.as_ref().and_then(|_| self.kept_picture());
            state.platform = signed_in.clone();
            state.sandboxes = sandboxes;
            state.open = open.clone();
            self.say_session(&state);
            self.say_sandboxes(&state);
        }
        self.daemon_known.notify_waiters();
        if let Some(open) = &open {
            let cards: Vec<AgentSummary> = self
                .stored(|store| store.get_json(&board_key(open)))
                .unwrap_or_default();
            self.say_board(open, &cards);
        }
        let Some(signed_in) = signed_in else {
            return;
        };
        match self.platform().me(&signed_in.cookie).await {
            Ok(Some(user)) => {
                tokio::spawn(self.account_picture(user.image));
                self.after_sign_in().await;
            }
            // The platform's own word that the session ended (`Platform::me` says which answers are).
            Ok(None) => self.forget_everything().await,
            // Offline: keep showing what was kept; the link retries on its own once it runs.
            Err(error) => {
                log::info!("boot: the platform did not answer: {error}");
                self.after_sign_in().await;
            }
        }
    }

    pub(crate) async fn handle(&'static self, request: Request) -> Outcome {
        let done = match request {
            Request::Ping { echo } => return Outcome::Pong { echo },
            Request::SendEmailCode { email } => self.platform().send_email_code(&email).await,
            Request::SignInWithEmailCode { email, code } => {
                let signed_in = self.platform().sign_in_email(&email, &code).await;
                self.signed_in(signed_in).await
            }
            Request::SignInWithGoogle { id_token } => {
                let signed_in = self.platform().sign_in_google(&id_token).await;
                if let Ok(signed_in) = &signed_in {
                    // The same token opens the sandboxes this account bound with Google, for its hour (google.rs).
                    self.stored(|store| store.put(google::VIA_GOOGLE, "1"));
                    self.keep_google(&id_token, &signed_in.email);
                }
                self.signed_in(signed_in).await
            }
            Request::GoogleToken { id_token } => {
                // An answer that came after the open sandbox stopped waiting (Google's chooser waits on the person)
                // opens it again, now with the token.
                if self.google_answered(id_token).await {
                    self.visible(true).await;
                }
                Ok(())
            }
            Request::RedeemHandoff { handoff, verifier } => {
                let signed_in = self.platform().redeem(&handoff, &verifier).await;
                self.signed_in(signed_in).await
            }
            Request::SignOut => {
                let cookie = self
                    .state
                    .lock()
                    .await
                    .platform
                    .clone()
                    .map(|platform| platform.cookie);
                if let Some(cookie) = cookie {
                    // Best effort: the session is forgotten here whether or not the platform heard.
                    let _ = self.platform().sign_out(&cookie).await;
                }
                self.forget_everything().await;
                Ok(())
            }
            Request::RefreshSandboxes => self.refresh_sandboxes().await,
            Request::OpenSandbox { sandbox } => {
                self.open(sandbox).await;
                Ok(())
            }
            Request::OpenConversation { agent } => {
                self.open_conversation(agent).await;
                Ok(())
            }
            Request::CloseConversation { agent } => {
                self.close_conversation(&agent);
                Ok(())
            }
            Request::OlderRows { agent } => self.older_rows(&agent).await,
            Request::Send {
                agent,
                text,
                attachments,
                fork_of,
                options,
            } => {
                return self
                    .send(agent, text, attachments, options, fork_of)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::Steer {
                agent,
                text,
                attachments,
                mentions,
            } => {
                return self
                    .steer(agent, text, attachments, mentions)
                    .await
                    .unwrap_or_else(failed);
            }
            // Area 3, the composer: its pickers' reads (pickers.rs), an attachment (composer.rs) and the drafts (drafts.rs).
            Request::Models => return self.models().await.unwrap_or_else(failed),
            Request::Runners => return self.runners().await.unwrap_or_else(failed),
            Request::Roles => return self.roles().await.unwrap_or_else(failed),
            Request::Branches => return self.branches().await.unwrap_or_else(failed),
            Request::FindFiles { query } => {
                return self.find_files(&query).await.unwrap_or_else(failed);
            }
            Request::Commands { provider } => {
                return self.commands(provider).await.unwrap_or_else(failed);
            }
            Request::Upload { file, name } => {
                return self.upload(&file, &name).await.unwrap_or_else(failed);
            }
            Request::KeepDraft { agent, was, words } => {
                self.keep_draft(agent, was, words).await;
                Ok(())
            }
            Request::Draft { agent } => return self.draft(agent.as_deref()).await,
            Request::Seal => return self.seal().await.unwrap_or_else(failed),
            Request::Stop { agent } => return self.stop(agent).await.unwrap_or_else(failed),
            Request::Answer { answer, sandbox } => {
                return self.answer(answer, sandbox).await.unwrap_or_else(failed);
            }
            // Area 1 (board & navigation).
            Request::Archive { agents } => {
                return self.archive(agents).await.unwrap_or_else(failed);
            }
            Request::Restore { agents } => {
                return self.restore(agents).await.unwrap_or_else(failed);
            }
            Request::Rename { agent, title } => {
                return self.rename(agent, title).await.unwrap_or_else(failed);
            }
            Request::Land { agent, sandbox } => {
                return self.land(agent, sandbox).await.unwrap_or_else(failed);
            }
            Request::React { agent, emoji, on } => {
                return self.react(agent, emoji, on).await.unwrap_or_else(failed);
            }
            Request::AutoApprove { agents, on } => {
                return self.auto_approve(agents, on).await.unwrap_or_else(failed);
            }
            Request::StopFamily { agent } => {
                return self.stop_family(agent).await.unwrap_or_else(failed);
            }
            Request::StopWatching { agent } => {
                return self.stop_watching(agent).await.unwrap_or_else(failed);
            }
            Request::SearchAgents { query, match_case } => {
                return self
                    .search_agents(query, match_case)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::ArchivedAgents => return self.archived_agents().await.unwrap_or_else(failed),
            Request::RegisterPush { token } => self.register_push(token).await,
            Request::PasskeyOptions { sandbox, register } => {
                return self
                    .passkey_options(&sandbox, register)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::PasskeyResponse {
                sandbox,
                register,
                json,
            } => self.passkey_response(sandbox, register, &json).await,
            Request::WebSession { sandbox } => {
                return self.web_session(sandbox).await.unwrap_or_else(failed);
            }
            Request::Notification { sandbox, tag } => {
                return self
                    .notification(&sandbox, &tag)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::Visible { visible } => {
                self.visible(visible).await;
                Ok(())
            }
            // Redesign area 2 (core): asks.rs, waiting.rs.
            Request::PendingAsks { sandbox, agent } => {
                return self
                    .pending_asks(sandbox, agent)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::WatchSandboxes { on } => {
                self.watch_sandboxes(on).await;
                Ok(())
            }
            // Redesign area 3 (shell).
            Request::DeletedSandboxes => {
                return self.deleted_sandboxes().await.unwrap_or_else(failed);
            }
            Request::ReportMessage { reason, text } => {
                return match self.report_message(reason, &text).await {
                    Ok(()) => Outcome::Done,
                    Err(error) => failed(error),
                };
            }
            // Redesign area 3b (shell): the board's moon, counts.rs.
            Request::Leave { leaving } => {
                return self.leave(leaving).await.unwrap_or_else(failed);
            }
            // Redesign area 7 (notifications): notify.rs.
            Request::NotifyCard { sandbox, agent } => {
                return self
                    .notify_card(sandbox, agent)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::NotifyMessage {
                sandbox,
                agent,
                text,
            } => {
                return self
                    .notify_message(sandbox, agent, text)
                    .await
                    .unwrap_or_else(failed);
            }
            // Area 4 (conversation chrome): chrome.rs.
            Request::SessionFacts { .. }
            | Request::SessionDefaults
            | Request::SetAutoLand { .. }
            | Request::SetProceed { .. }
            | Request::Notify { .. }
            | Request::Discard { .. }
            | Request::StopJob { .. }
            | Request::Continue { .. }
            | Request::Asks { .. }
            | Request::MessageActions { .. }
            | Request::Rewind { .. }
            | Request::FixtureAsks { .. } => return self.chrome(request).await,
            Request::Fold { agent, index, part } => {
                conversations::fold(self, &agent, index as usize, part);
                Ok(())
            }
            Request::RowSettings {
                locale,
                show_steps,
                utc_offset_minutes,
            } => {
                conversations::settle(self, &locale, show_steps, utc_offset_minutes);
                Ok(())
            }
            Request::OpenSpecimen { agent, json } => {
                let Ok(rows) =
                    serde_json::from_str::<Vec<crate::wire::transcript::TranscriptRow>>(&json)
                else {
                    return Outcome::Failed {
                        message: "the specimen does not read".into(),
                        code: None,
                    };
                };
                self.close_conversation(&agent);
                let held = Arc::new(Mutex::new(Conversation::default()));
                conversations::specimen(self, &agent, &held, rows);
                let (runs, _) = tokio::sync::watch::channel(None);
                if let Ok(mut open) = self.conversations.lock() {
                    open.insert(
                        agent,
                        conversations::Open {
                            rows: held,
                            task: tokio::spawn(async {}),
                            runs,
                        },
                    );
                }
                Ok(())
            }
            Request::OpenFixture {
                agent,
                json,
                rows,
                stream_ms,
                stream_delay_ms,
            } => {
                if crate::conversation::fixture::inflate(&json, 1).is_err() {
                    return Outcome::Failed {
                        message: "the fixture does not read".into(),
                        code: None,
                    };
                }
                self.close_conversation(&agent);
                let (runs, _) = tokio::sync::watch::channel(None);
                let held = Arc::new(Mutex::new(Conversation::default()));
                let task = tokio::spawn(conversations::fixture(
                    self,
                    agent.clone(),
                    held.clone(),
                    json,
                    rows as usize,
                    u64::from(stream_ms),
                    u64::from(stream_delay_ms),
                ));
                if let Ok(mut open) = self.conversations.lock() {
                    open.insert(
                        agent,
                        conversations::Open {
                            rows: held,
                            task,
                            runs,
                        },
                    );
                }
                Ok(())
            }
        };
        match done {
            Ok(()) => Outcome::Done,
            Err(error) => failed(error),
        }
    }

    async fn signed_in(
        &'static self,
        signed_in: Result<SignedInAs, SessionError>,
    ) -> Result<(), SessionError> {
        let signed_in = signed_in?;
        self.stored(|store| {
            store.put_secret(PLATFORM, &signed_in.cookie)?;
            store.put(EMAIL, &signed_in.email)
        });
        let image = signed_in.image.clone();
        {
            let mut state = self.state.lock().await;
            state.platform = Some(signed_in);
            self.say_session(&state);
        }
        tokio::spawn(self.account_picture(image));
        self.after_sign_in().await;
        Ok(())
    }

    /// Refreshes the sandboxes and connects to the open one, or the first.
    async fn after_sign_in(&'static self) {
        if let Err(error) = self.refresh_sandboxes().await {
            log::info!("sandboxes: {error}");
            // Said all the same: the app waits for the list before it shows a shell, and this is the list it has.
            self.say_sandboxes(&*self.state.lock().await);
        }
        let next = {
            let state = self.state.lock().await;
            state
                .open
                .clone()
                .filter(|open| state.sandboxes.iter().any(|sandbox| &sandbox.id == open))
                .or_else(|| state.sandboxes.first().map(|sandbox| sandbox.id.clone()))
        };
        if let Some(next) = next {
            self.open(next).await;
        }
    }

    /// How many of the account's deleted sandboxes can still come back (redesign area 3).
    async fn deleted_sandboxes(&self) -> Result<Outcome, SessionError> {
        let cookie = self
            .state
            .lock()
            .await
            .platform
            .clone()
            .map(|platform| platform.cookie)
            .ok_or(SessionError::SignedOut)?;
        let now = link::now().0 as f64;
        let trash = self.platform().trash(&cookie).await?;
        let count = trash
            .iter()
            .filter(|deleted| deleted.recoverable(now))
            .count() as u32;
        Ok(Outcome::Deleted { count })
    }

    /// Reports a message to the platform's operators, over the person's own session.
    async fn report_message(&self, reason: ReportReason, text: &str) -> Result<(), SessionError> {
        let cookie = self
            .state
            .lock()
            .await
            .platform
            .clone()
            .map(|platform| platform.cookie)
            .ok_or(SessionError::SignedOut)?;
        let reason = match reason {
            ReportReason::Offensive => MessageReportReason::Offensive,
            ReportReason::Sexual => MessageReportReason::Sexual,
            ReportReason::Dangerous => MessageReportReason::Dangerous,
            ReportReason::Other => MessageReportReason::Other,
        };
        self.platform()
            .report_message(&cookie, &MessageReport::new(reason, text))
            .await
    }

    async fn refresh_sandboxes(&self) -> Result<(), SessionError> {
        let cookie = self
            .state
            .lock()
            .await
            .platform
            .clone()
            .map(|platform| platform.cookie);
        let Some(cookie) = cookie else {
            return Err(SessionError::SignedOut);
        };
        // Which database answered, asked beside the list: a list lacking kept rows removes them only when it is the
        // database they came from (listed.rs).
        let platform = self.platform();
        let (listed, identity) = tokio::join!(platform.sandboxes(&cookie), platform.identity());
        let listed = match listed {
            // Only the platform's own refusal: a page in front of it answering 401 is an error like any other.
            Err(SessionError::SignedOut) => {
                self.forget_everything().await;
                return Err(SessionError::SignedOut);
            }
            other => other?,
        };
        let held_identity: Option<String> = self.stored(|store| store.get(SANDBOXES_IDENTITY));
        let mut state = self.state.lock().await;
        let kept = listed::merge(
            &state.sandboxes,
            held_identity.as_deref(),
            listed,
            identity.as_deref(),
        );
        self.stored(|store| {
            store.put_json(SANDBOXES, &kept.sandboxes)?;
            match &kept.identity {
                Some(identity) => store.put(SANDBOXES_IDENTITY, identity),
                None => Ok(()),
            }
        });
        state.sandboxes = kept.sandboxes;
        self.say_sandboxes(&state);
        self.daemon_known.notify_waiters();
        Ok(())
    }

    /// Opens `sandbox`: shows its kept board at once, then (re)starts its link.
    async fn open(&'static self, sandbox: String) {
        if self.state.lock().await.open.as_deref() != Some(sandbox.as_str()) {
            self.close_conversations();
        }
        let cards: Vec<AgentSummary> = self
            .stored(|store| store.get_json(&board_key(&sandbox)))
            .unwrap_or_default();
        self.counts_for(&sandbox).await;
        self.say_board(&sandbox, &cards);
        self.stored(|store| store.put(OPEN, &sandbox));
        let mut state = self.state.lock().await;
        if let Some(link) = state.link.take() {
            link.abort();
        }
        state.open = Some(sandbox.clone());
        self.say_sandboxes(&state);
        let summary = state
            .sandboxes
            .iter()
            .find(|summary| summary.id == sandbox)
            .cloned();
        let cookie = state.platform.clone().map(|platform| platform.cookie);
        if let (Some(summary), Some(cookie)) = (summary, cookie) {
            state.link = Some(tokio::spawn(link::run(self, summary, cookie)));
        }
    }

    async fn forget_everything(&self) {
        self.close_conversations();
        self.forget_overlay();
        self.forget_wallet();
        self.forget_counts();
        self.stop_watching_sandboxes();
        self.stored(|store| store.forget_all());
        let mut state = self.state.lock().await;
        if let Some(link) = state.link.take() {
            link.abort();
        }
        let visible = state.visible;
        *state = State {
            visible,
            ..State::default()
        };
        self.say_session(&state);
        self.say_sandboxes(&state);
    }

    fn say_session(&self, state: &State) {
        let state = match &state.platform {
            Some(platform) => SessionState::SignedIn {
                email: platform.email.clone(),
                picture: state.picture.clone(),
            },
            None => SessionState::SignedOut,
        };
        self.emit(Event::Session { state });
    }

    fn say_sandboxes(&self, state: &State) {
        let sandboxes = state
            .sandboxes
            .iter()
            .map(|sandbox| sandbox_row(sandbox, self.access(&sandbox.id)))
            .collect();
        self.emit(Event::Sandboxes {
            sandboxes,
            open: state.open.clone(),
        });
    }

    fn say_board(&self, sandbox: &str, agents: &[AgentSummary]) {
        let me: Option<String> = self.stored(|store| store.get(EMAIL));
        let mut cards = board::cards(agents, me.as_deref());
        self.dress(sandbox, agents, &mut cards);
        self.count_board(sandbox, &cards);
        self.emit(Event::Board {
            sandbox: sandbox.to_owned(),
            cards,
        });
    }

    /// Changes `sandbox`'s kept board by a write's own answer and says it, ahead of the roster the daemon publishes.
    fn board_patched(&self, sandbox: &str, patch: impl FnOnce(&mut Vec<AgentSummary>)) {
        let mut agents: Vec<AgentSummary> = self
            .stored(|store| store.get_json(&board_key(sandbox)))
            .unwrap_or_default();
        patch(&mut agents);
        self.stored(|store| store.put_json(&board_key(sandbox), &agents));
        self.say_board(sandbox, &agents);
    }

    /// Keeps `agents` as `sandbox`'s board and says it, with the asks of waiting cards read again where their
    /// attention moved (asks.rs).
    fn board_changed(&'static self, sandbox: &str, agents: &[AgentSummary]) {
        self.stored(|store| store.put_json(&board_key(sandbox), &agents));
        self.assistant_opened(sandbox, agents);
        self.follow_asks(sandbox, agents);
        self.say_board(sandbox, agents);
        self.runs_changed(agents);
    }
}
