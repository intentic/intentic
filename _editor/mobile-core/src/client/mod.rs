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
mod daemon;
mod drafts;
mod elsewhere;
mod foot;
mod google;
mod id_words;
mod left;
mod lines;
mod link;
mod listed;
mod logo;
mod next;
mod notify;
mod outbox;
mod passkey;
mod pickers;
mod picture;
mod push;
mod recents;
mod secrets;
mod title;
mod usage;
mod visit;
mod waiting;
mod wallet;

#[cfg(test)]
mod tests;

use crate::bridge::{
    Config, Event, Outcome, Placement, ReportReason, Request, SandboxAccess, SandboxRow,
    SessionState,
};
use crate::conversation::Conversation;
use crate::net::Http;
use crate::session::{Platform, SessionError, SignedInAs};
use crate::store::{Store, StoreError};
use crate::wire::agents::AgentSummary;
use crate::wire::attach::AgentTranscript;
use crate::wire::platform::{MessageReport, MessageReportReason, SandboxSummary};
pub(crate) use board::failure_kind_of;
use conversations::Wanted;
use daemon::Way;
pub(crate) use pickers::humanize_model_id;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tokio::sync::watch;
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

/// The code of a call that reached nobody.
const NO_CONNECTION: &str = "NO_CONNECTION";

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
        // Nothing answered: the app says so in the reader's own language.
        SessionError::Http(crate::net::HttpError::Network(_) | crate::net::HttpError::Idle) => {
            Some(NO_CONNECTION.to_owned())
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
    let host = sandbox
        .daemon_url
        .as_deref()
        .and_then(|url| reqwest::Url::parse(url).ok())
        .and_then(|url| url.host_str().map(str::to_owned));
    // Location, not ownership: a colleague's hosted sandbox is in Intentic's cloud, and the Shared pill says whose.
    let (placement, placement_detail) = match &sandbox.hosted {
        Some(hosted) => (
            Placement::Cloud,
            Some(hosted.region.clone()).filter(|region| !region.is_empty()),
        ),
        None if !owner => (Placement::Shared, None),
        None => (Placement::Own, host.clone()),
    };
    SandboxRow {
        id: sandbox.id.clone(),
        name: sandbox.name.clone(),
        role: tier.as_str().to_owned(),
        asleep: hosted_state.as_deref() == Some("asleep"),
        placement,
        placement_detail,
        host,
        shared: !owner,
        hosted_state,
        unfinished: unfinished(sandbox),
        logo: logo::logo(sandbox.image.as_deref()),
        access,
    }
}

/// Never checked in, on a row of the reader's own (the web's `unfinishedSandboxes`): its setup was left unfinished.
fn unfinished(sandbox: &SandboxSummary) -> bool {
    sandbox.tier() == crate::wire::session::MemberTier::Owner && sandbox.last_seen_at.is_none()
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
    /// The platform has said this account's sandboxes, now or on an earlier run: an empty list then means there are none.
    listed: bool,
    open: Option<String>,
    link: Option<JoinHandle<()>>,
    /// Whether the app is in sight (`Request::Visible`); absent until it says.
    visible: Option<bool>,
    /// When it left sight.
    left: Option<SystemTime>,
    /// The sandbox last noted as the one in use (recents.rs).
    noted: Option<String>,
}

impl State {
    /// A sandbox is open, and still among the account's.
    fn has_open(&self) -> bool {
        self.open
            .as_ref()
            .is_some_and(|open| self.sandboxes.iter().any(|sandbox| &sandbox.id == open))
    }

    /// The open sandbox's link goes on.
    fn linked(&self) -> bool {
        self.link.as_ref().is_some_and(|link| !link.is_finished())
    }
}

pub(crate) struct Client {
    http: Http,
    config: Config,
    store: Mutex<Store>,
    events: Sink,
    visits: visit::Visits,
    /// Behind [`Client::state`], which only lets in work whose visit goes on.
    state: tokio::sync::Mutex<State>,
    /// What was kept has been read and said ([`Client::boot`]).
    booted: watch::Sender<bool>,
    /// The conversations the app has open, by agent id: read by the JNI row functions, so behind a plain lock.
    conversations: Mutex<HashMap<String, conversations::Open>>,
    /// How many of the app's calls opened or closed each conversation. Every call is a task of its own, so one can come
    /// after the next: a screen that closed must not take away the rows of the one opened after it.
    turns: Mutex<HashMap<String, u64>>,
    /// Rung when what [`Client::daemon`] answers may have changed: the link minted a session (link.rs), the sandboxes'
    /// list (their addresses) changed. A conversation waiting for its daemon waits on it rather than looking every second.
    daemon_known: tokio::sync::Notify,
    /// The token each sandbox's daemon refused last, until another is held (daemon.rs).
    refused: Mutex<HashMap<String, String>>,
    /// The locks of [`Client::door`].
    doors: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    outbox: outbox::Outbox,
    /// The open sandbox has been live since it was opened.
    was_live: AtomicBool,
    /// Held while a kept board is read, changed, kept and said: an answer to a write and the roster on `/events` come at
    /// once, and the older of the two must not be what stays.
    boards: Mutex<()>,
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
    /// What the open sandbox's accounts have left (usage.rs).
    usage: Mutex<usage::Usage>,
    /// The unsent words on their way to a sandbox, and how much of the open one's is held here.
    drafts: Mutex<drafts::Drafts>,
    /// Payment cards read for their yes, and the owner's wallets as last read (wallet.rs).
    wallet: Mutex<wallet::Wallet>,
    /// Values stored for an answer that has not gone yet (secrets.rs).
    secrets: Mutex<Vec<secrets::KeptSecret>>,
}

impl Client {
    pub(crate) fn new(config: Config, store: Store, events: Sink) -> Client {
        Client {
            http: Http::new(),
            config,
            store: Mutex::new(store),
            events,
            visits: visit::Visits::default(),
            state: tokio::sync::Mutex::new(State::default()),
            booted: watch::Sender::new(false),
            conversations: Mutex::new(HashMap::new()),
            turns: Mutex::default(),
            daemon_known: tokio::sync::Notify::new(),
            refused: Mutex::default(),
            doors: Mutex::default(),
            outbox: outbox::Outbox::default(),
            was_live: AtomicBool::new(false),
            boards: Mutex::default(),
            google_ask: Mutex::new(google::Ask::default()),
            google_fresh: tokio::sync::watch::Sender::new(0),
            overlay: Mutex::new(asks::Overlay::default()),
            ask_reads: tokio::sync::Semaphore::new(2),
            tally: Mutex::new(counts::Tally::default()),
            watch: Mutex::new(waiting::Watch::default()),
            usage: Mutex::new(usage::Usage::default()),
            drafts: Mutex::new(drafts::Drafts::default()),
            wallet: Mutex::new(wallet::Wallet::default()),
            secrets: Mutex::default(),
        }
    }

    /// `agent`'s rows, for the app's list to read.
    pub(crate) fn conversation(&self, agent: &str) -> Option<Arc<Mutex<Conversation>>> {
        let open = self.conversations.lock().ok()?;
        open.get(agent).map(|open| open.rows.clone())
    }

    /// The turn of a call that opens or closes a conversation, among those about the same one.
    fn turn(&self, request: &Request) -> u64 {
        let (Request::OpenConversation { agent } | Request::CloseConversation { agent }) = request
        else {
            return 0;
        };
        let Ok(mut turns) = self.turns.lock() else {
            return 0;
        };
        let last = turns.entry(agent.clone()).or_default();
        *last += 1;
        *last
    }

    /// Whether a call after the one with `turn` opens or closes `agent`'s conversation.
    fn is_overtaken(&self, agent: &str, turn: u64) -> bool {
        (self.turns.lock()).is_ok_and(|turns| turns.get(agent).is_some_and(|last| *last != turn))
    }

    async fn open_conversation(&'static self, agent: String, turn: u64) {
        // Under the state's lock: a sandbox opened meanwhile closes the conversations of the one before.
        let state = self.state().await;
        let Some(sandbox) = state.open.clone() else {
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
        if self.is_overtaken(&agent, turn) {
            return;
        }
        let wanted = Arc::new(watch::Sender::new(Wanted::default()));
        let rows = Arc::new(Mutex::new(Conversation::default()));
        let task = self.follow(sandbox.clone(), agent.clone(), rows.clone(), &wanted, false);
        let held = conversations::Open {
            rows,
            task,
            wanted,
            sandbox: Some(sandbox),
        };
        open.insert(agent, held);
    }

    /// Opens a conversation no daemon has, with what draws `rows`.
    fn open_recorded(&self, agent: String, rows: Arc<Mutex<Conversation>>, task: JoinHandle<()>) {
        let held = conversations::Open {
            rows,
            task,
            wanted: Arc::new(watch::Sender::new(Wanted::default())),
            sandbox: None,
        };
        if let Ok(mut open) = self.conversations.lock() {
            open.insert(agent, held);
        }
    }

    /// Lets `agent`'s conversation go, unless it is `still_wanted`: asked while no other call can open one.
    fn close_conversation(&self, agent: &str, still_wanted: impl FnOnce() -> bool) {
        if let Ok(mut open) = self.conversations.lock()
            && !still_wanted()
            && let Some(open) = open.remove(agent)
        {
            open.close();
        }
    }

    fn close_conversations(&self) {
        if let Ok(mut open) = self.conversations.lock() {
            for (_, open) in open.drain() {
                open.close();
            }
        }
    }

    /// A send started `run` in `agent`'s conversation: attach to it now rather than when the board says so.
    fn run_started(&self, agent: &str, run: String) {
        if let Ok(open) = self.conversations.lock()
            && let Some(open) = open.get(agent)
        {
            open.wanted.send_modify(|wanted| wanted.hears(Some(run)));
        }
    }

    /// Tells each open conversation of `sandbox` its agent's run and queue as the board now sees them.
    fn follow_board(&self, sandbox: &str, agents: &[AgentSummary]) {
        let Ok(open) = self.conversations.lock() else {
            return;
        };
        for agent in agents {
            let Some(open) = open
                .get(&agent.id)
                .filter(|open| open.sandbox.as_deref() == Some(sandbox))
            else {
                continue;
            };
            let queued: Vec<&str> = agent
                .queue
                .iter()
                .flat_map(|queue| &queue.items)
                .map(|message| message.id.as_str())
                .collect();
            if let Ok(mut held) = open.rows.lock() {
                for change in held.queue_holds(&queued, agent.run.is_some()) {
                    self.say_rows(&agent.id, &held, change);
                }
                for change in held.card_is(agent) {
                    self.say_rows(&agent.id, &held, change);
                }
                self.say_turn(&agent.id, &mut held, false);
            }
            open.wanted.send_if_modified(|wanted| {
                let changed = wanted.run != agent.run;
                if changed {
                    wanted.hears(agent.run.clone());
                }
                changed
            });
        }
    }

    /// The sandbox answers: an open conversation that waits to ask it again does so now.
    fn look_again(&self) {
        if let Ok(open) = self.conversations.lock() {
            for open in open.values() {
                open.wanted.send_modify(|_| {});
            }
        }
    }

    /// Runs may have come and gone with nobody following: each open conversation reads its newest page again.
    fn missed(&self) {
        if let Ok(open) = self.conversations.lock() {
            for open in open.values() {
                open.wanted.send_modify(|wanted| wanted.missed += 1);
            }
        }
    }

    /// Follows every open conversation anew on the rows it has, whatever each waits for on the network.
    fn follow_afresh(&'static self) {
        let Ok(mut open) = self.conversations.lock() else {
            return;
        };
        for (agent, open) in open.iter_mut() {
            if let Some(sandbox) = open.sandbox.clone() {
                open.task.abort();
                open.task = self.follow(
                    sandbox,
                    agent.clone(),
                    open.rows.clone(),
                    &open.wanted,
                    true,
                );
            }
        }
    }

    async fn older_rows(&self, agent: &str) -> Result<(), SessionError> {
        let Some(rows) = self.conversation(agent) else {
            return Ok(());
        };
        let Some(sandbox) = self.state().await.open.clone() else {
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
        let path = conversations::page_path(agent, Some(before));
        let page: AgentTranscript = match self.get(&sandbox, Way::Held, &path).await {
            Err(SessionError::NoAddress) => return Ok(()),
            read => read?,
        };
        if let Ok(mut held) = rows.lock()
            // Another page landed first: this one is no longer the one above.
            && held.from() == before
        {
            for change in held.older(page) {
                self.say_rows(agent, &held, change);
            }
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
        self.during(|| (self.events)(event));
    }

    /// Runs `work` on the store; a store that fails is logged and read as empty, never a crash.
    fn stored<T: Default>(&self, work: impl FnOnce(&Store) -> Result<T, StoreError>) -> T {
        self.during(|| self.in_store(work)).unwrap_or_default()
    }

    fn in_store<T: Default>(&self, work: impl FnOnce(&Store) -> Result<T, StoreError>) -> T {
        match self.store.lock() {
            Ok(store) => work(&store).unwrap_or_else(|error| {
                log::warn!("store: {error}");
                T::default()
            }),
            Err(_) => T::default(),
        }
    }

    /// What the app sees first: the kept session, sandboxes and board, then the same refreshed from the network.
    pub(crate) fn boot(&'static self) -> JoinHandle<()> {
        self.spawn(self.booting())
    }

    async fn booting(&'static self) {
        let cookie: Option<String> = self.stored(|store| store.secret(PLATFORM));
        let email: Option<String> = self.stored(|store| store.get(EMAIL));
        let sandboxes: Option<Vec<SandboxSummary>> = self.stored(|store| store.get_json(SANDBOXES));
        let signed_in = match (cookie, email) {
            (Some(cookie), Some(email)) => Some(SignedInAs {
                cookie,
                email,
                image: None,
            }),
            _ => None,
        };
        // One the kept list does not hold was deleted, or is shared with them no more; and signed out, none is open.
        let there = |open: &String| match &sandboxes {
            Some(kept) => kept.iter().any(|sandbox| &sandbox.id == open),
            None => true,
        };
        let open: Option<String> = signed_in
            .as_ref()
            .and_then(|_| self.stored(|store| store.get(OPEN)))
            .filter(there);
        {
            let mut state = self.state().await;
            state.picture = signed_in.as_ref().and_then(|_| self.kept_picture());
            state.platform = signed_in.clone();
            state.listed = sandboxes.is_some();
            state.sandboxes = sandboxes.unwrap_or_default();
            state.open = open.clone();
            self.say_session(&state);
            // Signed in and never told of any: what the platform answers is the first word about them.
            if state.platform.is_none() || state.listed {
                self.say_sandboxes(&state);
            }
            // The words its board is said in are kept with its counts.
            if let Some(open) = &open {
                self.counts_for(&state, open);
            }
        }
        self.daemon_known.notify_waiters();
        if let Some(open) = &open {
            self.say_kept_board(open);
        }
        self.booted.send_replace(true);
        let Some(signed_in) = signed_in else {
            return;
        };
        match self.platform().me(&signed_in.cookie).await {
            Ok(Some(user)) => {
                self.spawn(self.account_picture(user.image));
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

    /// Answers `request`, once the app has heard what was kept: a call that comes first finds it. One a sign-out overtook
    /// is not carried on.
    pub(crate) fn handle(
        &'static self,
        request: Request,
    ) -> impl Future<Output = Outcome> + Send + 'static {
        // Taken now, not when the task first runs: calls count in the order the app makes them.
        let turn = self.turn(&request);
        async move {
            let mut booted = self.booted.subscribe();
            let answer = self.on_visit(async move {
                while !*booted.borrow_and_update() && booted.changed().await.is_ok() {}
                self.answered(request, turn).await
            });
            answer.await.unwrap_or_else(|| Outcome::Failed {
                message: "no longer wanted".into(),
                code: None,
            })
        }
    }

    async fn answered(&'static self, request: Request, turn: u64) -> Outcome {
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
                    .state()
                    .await
                    .platform
                    .clone()
                    .map(|platform| platform.cookie);
                if let Some(cookie) = cookie {
                    // First, while the session still opens the relay.
                    self.unregister_push(&cookie).await;
                    // Best effort: the session is forgotten here whether or not the platform heard.
                    let _ = self.platform().sign_out(&cookie).await;
                }
                self.forget_everything().await;
                Ok(())
            }
            Request::RefreshSandboxes => self.sandboxes_again().await,
            Request::OpenSandbox { sandbox } => {
                self.open(sandbox.clone()).await;
                self.note_used(sandbox);
                Ok(())
            }
            Request::OpenConversation { agent } => {
                self.open_conversation(agent, turn).await;
                Ok(())
            }
            Request::CloseConversation { agent } => {
                self.close_conversation(&agent, || self.is_overtaken(&agent, turn));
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
            // Area 3, the composer: its pickers' reads (pickers.rs), an attachment (composer.rs) and the drafts (drafts.rs).
            Request::Models => return self.models().await.unwrap_or_else(failed),
            Request::PlacedOn { provider, model } => {
                return self
                    .placed_on(&provider, model.as_deref())
                    .await
                    .unwrap_or_else(failed);
            }
            Request::Runners => return self.runners().await.unwrap_or_else(failed),
            Request::StartElsewhere { provider, harness } => {
                let read = self.start_elsewhere(&provider, harness.as_deref()).await;
                return read.unwrap_or_else(failed);
            }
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
            Request::ParkDraft { was, words } => {
                self.park_draft(was, words).await;
                Ok(())
            }
            Request::TakeDraft { agent } => return self.take_draft(&agent).await,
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
            Request::NewTopic { agent } => {
                return self.new_topic(agent).await.unwrap_or_else(failed);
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
            Request::StopWatching { agent, watch } => {
                return self
                    .stop_watching(agent, watch)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::SearchAgents { query, match_case } => {
                return self
                    .search_agents(query, match_case)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::ArchivedAgents => return self.archived_agents().await.unwrap_or_else(failed),
            Request::PurgeArchive => return self.purge_archive().await.unwrap_or_else(failed),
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
            Request::DeclineCall { sandbox, call } => {
                return self
                    .decline_call(sandbox, call)
                    .await
                    .unwrap_or_else(failed);
            }
            // Area 4 (conversation chrome): chrome.rs.
            Request::AnswerLeft {
                agent,
                answers,
                note,
                attachments,
                options,
            } => {
                return self
                    .answer_left(agent, answers, note, attachments, options)
                    .await
                    .unwrap_or_else(failed);
            }
            Request::SessionFacts { .. }
            | Request::SessionDefaults
            | Request::SetAutoLand { .. }
            | Request::SetProceed { .. }
            | Request::Notify { .. }
            | Request::TellWhenDone { .. }
            | Request::Discard { .. }
            | Request::RequestLand { .. }
            | Request::StopJob { .. }
            | Request::Continue { .. }
            | Request::SendBooked { .. }
            | Request::Waiting { .. }
            | Request::NextMessage { .. }
            | Request::WaitTargets { .. }
            | Request::Pick { .. }
            | Request::SendWaiting { .. }
            | Request::TakeBack { .. }
            | Request::BookWaiting { .. }
            | Request::BookContinue { .. }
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
                self.close_conversation(&agent, || false);
                let held = Arc::new(Mutex::new(Conversation::default()));
                conversations::specimen(self, &agent, &held, rows);
                self.open_recorded(agent, held, self.spawn(async {}));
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
                self.close_conversation(&agent, || false);
                let held = Arc::new(Mutex::new(Conversation::default()));
                let task = self.spawn(conversations::fixture(
                    self,
                    agent.clone(),
                    held.clone(),
                    json,
                    rows as usize,
                    u64::from(stream_ms),
                    u64::from(stream_delay_ms),
                ));
                self.open_recorded(agent, held, task);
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
            let mut state = self.state().await;
            state.platform = Some(signed_in);
            self.say_session(&state);
        }
        self.spawn(self.account_picture(image));
        self.after_sign_in().await;
        Ok(())
    }

    /// Refreshes the sandboxes and connects to the open one, or the first.
    pub(super) async fn after_sign_in(&'static self) {
        if let Err(error) = self.refresh_sandboxes().await {
            log::info!("sandboxes: {error}");
            // Said all the same: the app waits for the list before it shows a shell, and this is the list it has.
            self.say_sandboxes(&*self.state().await);
        }
        let (open, linked) = {
            let state = self.state().await;
            (
                state.open.clone().filter(|_| state.has_open()),
                state.linked(),
            )
        };
        let next = match open {
            // Its link goes on already, as when the app came into sight first.
            Some(_) if linked => None,
            Some(open) => Some(open),
            None => self.first_to_open().await,
        };
        if let Some(next) = next {
            self.open(next).await;
        }
    }

    /// How many of the account's deleted sandboxes can still come back (redesign area 3).
    async fn deleted_sandboxes(&self) -> Result<Outcome, SessionError> {
        let cookie = self
            .state()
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
            .state()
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

    /// The app asked for the sandboxes again: with none open, or one that is gone, the first there is now opens.
    async fn sandboxes_again(&'static self) -> Result<(), SessionError> {
        self.refresh_sandboxes().await?;
        if self.state().await.has_open() {
            return Ok(());
        }
        if let Some(next) = self.first_to_open().await {
            self.open(next).await;
        }
        Ok(())
    }

    async fn refresh_sandboxes(&self) -> Result<(), SessionError> {
        let cookie = self
            .state()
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
        let mut state = self.state().await;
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
        state.listed = true;
        // The open one is gone and there is no other to go on to: none is open, which is what the app then shows.
        // (2026-12-25) It showed an empty board to somebody whose only sandbox was deleted, and did not open the next one
        // they made.
        if state.open.is_some() && !state.has_open() && state.first_open(&[]).is_none() {
            state.open = None;
            if let Some(link) = state.link.take() {
                link.abort();
            }
        }
        self.say_sandboxes(&state);
        self.daemon_known.notify_waiters();
        Ok(())
    }

    /// Opens `sandbox`: shows its kept board at once, then (re)starts its link, unless the app said it is out of sight.
    async fn open(&'static self, sandbox: String) {
        let mut state = self.state().await;
        if state.open.as_deref() != Some(sandbox.as_str()) {
            self.close_conversations();
            self.was_live.store(false, Ordering::Relaxed);
        }
        self.counts_for(&state, &sandbox);
        self.usage_for(&sandbox);
        self.say_kept_board(&sandbox);
        self.stored(|store| store.put(OPEN, &sandbox));
        if let Some(link) = state.link.take() {
            link.abort();
        }
        state.open = Some(sandbox.clone());
        self.say_sandboxes(&state);
        let listed = state.sandboxes.iter().any(|summary| summary.id == sandbox);
        if listed && state.platform.is_some() && state.visible != Some(false) {
            state.link = Some(self.spawn(link::run(self, sandbox)));
        }
    }

    /// The account is gone, and everything kept of it. The caller waits for nothing after this: its visit is over.
    async fn forget_everything(&self) {
        let mut state = self.state().await;
        let before = std::mem::take(&mut *state);
        if let Some(link) = before.link {
            link.abort();
        }
        state.visible = before.visible;
        state.left = before.left;
        self.close_conversations();
        self.end_visit(|| {
            self.in_store(|store| store.forget_all());
            (self.events)(Event::Session {
                state: SessionState::SignedOut,
            });
            (self.events)(Event::Sandboxes {
                sandboxes: Vec::new(),
                open: None,
                unread: false,
            });
        });
        self.was_live.store(false, Ordering::Relaxed);
        self.forget_sessions();
        self.forget_overlay();
        self.forget_wallet();
        self.forget_secrets();
        self.forget_google_ask();
        self.forget_counts();
        self.forget_usage();
        self.forget_drafts();
        self.stop_watching_sandboxes();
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
            unread: state.platform.is_some() && !state.listed,
        });
    }

    fn say_board(&self, sandbox: &str, agents: &[AgentSummary]) {
        let me: Option<String> = self.stored(|store| store.get(EMAIL));
        let mut cards = board::cards(agents, me.as_deref(), self.is_plain(sandbox));
        self.dress(sandbox, agents, &mut cards);
        self.count_board(sandbox, &cards);
        self.emit(Event::Board {
            sandbox: sandbox.to_owned(),
            cards,
        });
        self.say_drafts(sandbox);
    }

    /// `sandbox`'s board as last kept.
    fn roster(&self, sandbox: &str) -> Vec<AgentSummary> {
        self.stored(|store| store.get_json(&board_key(sandbox)))
            .unwrap_or_default()
    }

    fn say_kept_board(&self, sandbox: &str) {
        let _board = self.boards.lock();
        self.say_board(sandbox, &self.roster(sandbox));
    }

    /// Changes `sandbox`'s kept board by a write's own answer and says it, ahead of the roster the daemon publishes.
    fn board_patched(&self, sandbox: &str, patch: impl FnOnce(&mut Vec<AgentSummary>)) {
        let _board = self.boards.lock();
        let mut agents = self.roster(sandbox);
        patch(&mut agents);
        self.stored(|store| store.put_json(&board_key(sandbox), &agents));
        self.say_board(sandbox, &agents);
    }

    /// The same for a write whose answer may change what the board stands for, where `patch` says it changed any.
    fn board_moved(
        &'static self,
        sandbox: &str,
        patch: impl FnOnce(&mut Vec<AgentSummary>) -> bool,
    ) {
        let _board = self.boards.lock();
        let mut agents = self.roster(sandbox);
        if patch(&mut agents) {
            self.keep_board(sandbox, &agents);
        }
    }

    /// Keeps `agents` as `sandbox`'s board and says it, with the asks of waiting cards read again where their
    /// attention moved (asks.rs).
    fn board_changed(&'static self, sandbox: &str, agents: &[AgentSummary]) {
        let _board = self.boards.lock();
        self.keep_board(sandbox, agents);
    }

    fn keep_board(&'static self, sandbox: &str, agents: &[AgentSummary]) {
        self.stored(|store| store.put_json(&board_key(sandbox), &agents));
        self.assistant_opened(sandbox, agents);
        self.follow_asks(sandbox, agents);
        self.say_board(sandbox, agents);
        self.follow_board(sandbox, agents);
    }
}
