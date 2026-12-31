//! Following the conversations the app has open: the kept page at once, the newest page from the daemon, then the
//! live run over `/agent/attach`, again whenever the board shows that agent starting a new one. A conversation's rows
//! live behind a lock the JNI row functions read; every change is said as an [`Event::Rows`].

use super::Client;
use super::daemon::{Daemon, Way};
use crate::bridge::{Event, RowChange};
use crate::conversation::{Change, Conversation};
use crate::net::sse::Frame;
use crate::net::{Auth, HttpError};
use crate::session::SessionError;
use crate::wire::attach::{
    ATTACH, AgentTranscript, AttachFrame, AttachTurn, TRANSCRIPT, transcript_query,
};
use crate::wire::notes::{NOTES, NotesList};
use crate::wire::platform::RpcError;
use crate::wire::transcript::TranscriptRow;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch;

/// How many of the person's turns a page holds: a phone screen or two.
const PAGE_TURNS: u32 = 10;

/// A page or a stream that failed is asked for again after this, twice as long each time...
const RETRY: Duration = Duration::from_secs(1);
/// ...and never longer than this.
const RETRY_MOST: Duration = Duration::from_secs(30);

/// A conversation the app has open.
pub(super) struct Open {
    pub(super) rows: Arc<Mutex<Conversation>>,
    pub(super) task: tokio::task::JoinHandle<()>,
    pub(super) wanted: Arc<watch::Sender<Wanted>>,
    /// The sandbox whose daemon it is followed on; none for a recorded one.
    pub(super) sandbox: Option<String>,
}

impl Open {
    /// The app let it go: nothing more is said of it.
    pub(super) fn close(self) {
        self.task.abort();
        if let Ok(mut held) = self.rows.lock() {
            held.closed = true;
        }
    }
}

/// What the task that follows a conversation is to look at.
#[derive(Debug, Clone)]
pub(super) struct Wanted {
    /// The agent's run as the board last saw it, or as a send started it.
    pub(super) run: Option<String>,
    /// Moves with each word about the run: the same one said again counts, since a send says it.
    pub(super) version: u64,
    /// Moves when the rows may lack a run nobody here followed: the newest page is read again.
    pub(super) missed: u64,
}

impl Default for Wanted {
    fn default() -> Self {
        Wanted {
            // The board knows whether a run is going, and until it says, an attach is worth one try.
            run: Some(String::new()),
            version: 0,
            missed: 0,
        }
    }
}

impl Wanted {
    pub(super) fn hears(&mut self, run: Option<String>) {
        self.run = run;
        self.version += 1;
    }
}

pub(super) fn page_key(sandbox: &str, agent: &str) -> String {
    format!("conversation:{sandbox}:{agent}")
}

pub(super) fn page_path(agent: &str, before: Option<u64>) -> String {
    format!(
        "{}{}",
        TRANSCRIPT.path_with(&[("id", agent)]),
        transcript_query(before, Some(PAGE_TURNS))
    )
}

/// How an attach ended.
enum Attached {
    /// The run finished and every frame came.
    Ended,
    /// No run is live (the daemon says NOT_FOUND).
    Idle,
    /// Another run than the one whose rows stream here: that one ended with nobody listening, and its last rows are in
    /// the record.
    Behind,
    /// The stream dropped before the run's end.
    Dropped(String),
}

impl Client {
    /// Tells the app which of `agent`'s rows changed. The rows' lock is held, so the app hears the changes in the order
    /// they were made. A conversation it let go says nothing more.
    pub(super) fn say_rows(&self, agent: &str, held: &Conversation, change: Change) {
        if held.closed {
            return;
        }
        self.emit(Event::Rows {
            agent: agent.to_owned(),
            count: held.len() as u32,
            change: row_change(change),
            live: held.live(),
            more: held.more(),
            first: held.from() as u32,
        });
    }

    /// Tells the app what `agent`'s run is at, where that is news; `again` for a screen that was told nothing.
    pub(super) fn say_turn(&self, agent: &str, held: &mut Conversation, again: bool) {
        if held.closed {
            return;
        }
        if let Some(now) = held.turn_moved(again) {
            self.emit(Event::Turn {
                agent: agent.to_owned(),
                now,
            });
        }
    }

    /// Starts following `agent`'s conversation; `again` where its rows are there already.
    pub(super) fn follow(
        &'static self,
        sandbox: String,
        agent: String,
        rows: Arc<Mutex<Conversation>>,
        wanted: &watch::Sender<Wanted>,
        again: bool,
    ) -> tokio::task::JoinHandle<()> {
        let follower = Follower {
            client: self,
            sandbox,
            agent,
            rows,
            wanted: wanted.subscribe(),
            paged: again,
            stale: again,
            missed: 0,
            acted: None,
            dropped: false,
            pause: RETRY,
        };
        self.spawn(follower.run(again))
    }
}

/// What the task that follows a conversation knows.
struct Follower {
    client: &'static Client,
    sandbox: String,
    agent: String,
    rows: Arc<Mutex<Conversation>>,
    wanted: watch::Receiver<Wanted>,
    /// The newest page has been read.
    paged: bool,
    /// That page is to be read again.
    stale: bool,
    /// The word it last heard of rows it may lack ([`Wanted::missed`]).
    missed: u64,
    /// The word about the run it last acted on ([`Wanted::version`]).
    acted: Option<u64>,
    /// The last stream dropped: its run is attached to again.
    dropped: bool,
    pause: Duration,
}

impl Follower {
    async fn run(mut self, again: bool) {
        if !again {
            self.show_kept();
        }
        let client = self.client;
        // allow(product-polling): the loop waits on events (the daemon becoming known, the board's runs); its only sleeps are retry backoff after a failed read or a dropped stream, doubling to 30 s
        loop {
            // Listening before the look, so a session minted between the two is not missed.
            let mut known = std::pin::pin!(client.daemon_known.notified());
            known.as_mut().enable();
            let pause = self.step().await;
            tokio::select! {
                // A new session is news only to one that waits for it. To one whose call failed it may be the session that
                // call minted, and was refused with as well.
                () = known, if pause.is_none() => {}
                changed = self.wanted.changed() => if changed.is_err() {
                    return;
                },
                () = tokio::time::sleep(pause.unwrap_or_default()), if pause.is_some() => continue,
            }
            // Something changed: it is looked at now, and a failure after it is a new one.
            self.pause = RETRY;
        }
    }

    /// Does what there is to do; how long until it has to be done again, or none when only a change brings more.
    async fn step(&mut self) -> Option<Duration> {
        let client = self.client;
        loop {
            // The link has not minted a session yet: it says when it has (link.rs), or it has said why not.
            client.daemon(&self.sandbox).await?;
            let wanted = self.wanted.borrow_and_update().clone();
            if wanted.missed != self.missed {
                self.missed = wanted.missed;
                self.stale = true;
            }
            // A run that dropped is picked up first: the record holds nothing of it until it ends, and a page would take
            // its rows away.
            if !self.dropped && (!self.paged || self.stale) {
                match client
                    .get(&self.sandbox, Way::Held, &page_path(&self.agent, None))
                    .await
                {
                    Ok(page) => {
                        self.show(page);
                        self.paged = true;
                        self.stale = false;
                        self.pause = RETRY;
                    }
                    // Nobody has spoken to their assistant yet, so there is nothing to page: an empty conversation, read
                    // again once a run starts in it. (Known to run already, it is a page like any other, asked for again.)
                    Err(SessionError::Http(HttpError::Status { status: 404, .. }))
                        if wanted.run.as_deref().is_none_or(str::is_empty)
                            && client.assistant(&self.sandbox).as_ref() == Some(&self.agent) =>
                    {
                        if let Ok(mut held) = self.rows.lock()
                            && held.is_empty()
                        {
                            let change = held.local(Vec::new());
                            client.say_rows(&self.agent, &held, change);
                        }
                        return None;
                    }
                    Err(error) => return Some(self.failed(&error.to_string())),
                }
            }
            if !self.dropped && (wanted.run.is_none() || self.acted == Some(wanted.version)) {
                self.learn_notes().await;
                return None;
            }
            match self.attach().await {
                Attached::Dropped(why) => {
                    self.dropped = true;
                    return Some(self.failed(&why));
                }
                Attached::Behind => {
                    self.dropped = false;
                    self.stale = true;
                }
                Attached::Ended | Attached::Idle => {
                    self.dropped = false;
                    self.acted = Some(wanted.version);
                    self.pause = RETRY;
                    // It ended while nobody listened: the record has it whole.
                    if self.rows.lock().is_ok_and(|held| held.live()) {
                        self.stale = true;
                    }
                }
            }
        }
    }

    fn failed(&mut self, why: &str) -> Duration {
        log::info!("conversation {}: {why}", self.agent);
        let pause = self.pause;
        self.pause = (pause * 2).min(RETRY_MOST);
        pause
    }

    /// The conversation as it was last here, before anything answers: its kept page, and the messages that have not gone
    /// out yet.
    fn show_kept(&self) {
        let client = self.client;
        let page: Option<AgentTranscript> =
            client.stored(|store| store.get_json(&page_key(&self.sandbox, &self.agent)));
        let waiting = client.outbox(&self.sandbox);
        let board = client.roster(&self.sandbox);
        let Ok(mut held) = self.rows.lock() else {
            return;
        };
        if let Some(card) = board.iter().find(|card| card.id == self.agent) {
            held.card_is(card);
        }
        if let Some(page) = page {
            let change = held.reset(page);
            client.say_rows(&self.agent, &held, change);
        }
        for outgoing in waiting {
            if outgoing.agent != self.agent || held.awaits(&outgoing.message_id) {
                continue;
            }
            if client.sending(&outgoing.message_id) {
                let change = held.sent_to_go(outgoing.row(), outgoing.goes());
                client.say_rows(&self.agent, &held, change);
            } else {
                held.waits_to_go(outgoing.row(), outgoing.goes());
            }
        }
    }

    /// Keeps the newest page and puts it on screen. The first one read replaces the kept one whole; after that only what
    /// differs changes, so a reader's place in the older rows holds.
    fn show(&self, page: AgentTranscript) {
        let client = self.client;
        client.stored(|store| store.put_json(&page_key(&self.sandbox, &self.agent), &page));
        let Ok(mut held) = self.rows.lock() else {
            return;
        };
        let changes = if self.paged {
            held.renewed(page)
        } else {
            vec![held.reset(page)]
        };
        for change in changes {
            client.say_rows(&self.agent, &held, change);
        }
        client.say_turn(&self.agent, &mut held, false);
    }

    /// Where the sandbox keeps its notes, once a turn here wrote markdown: only that says which of those files are
    /// notes. A sandbox that cannot say has none to show.
    async fn learn_notes(&self) {
        if !self.rows.lock().is_ok_and(|held| held.asks_notes()) {
            return;
        }
        let read: Result<NotesList, SessionError> =
            self.client.get(&self.sandbox, Way::Held, NOTES.path).await;
        let folders = match read {
            Ok(read) => read.folders.into_iter().map(|one| one.folder).collect(),
            Err(error) => {
                log::info!("where {} keeps its notes: {error}", self.sandbox);
                return;
            }
        };
        if let Ok(mut held) = self.rows.lock() {
            for change in held.notes_in(folders) {
                self.client.say_rows(&self.agent, &held, change);
            }
        }
    }

    /// Streams the agent's newest run into its rows until it ends or drops.
    async fn attach(&self) -> Attached {
        self.client
            .on_daemon(&self.sandbox, Way::Held, |daemon| self.attach_as(daemon))
            .await
            .unwrap_or_else(|error| Attached::Dropped(error.to_string()))
    }

    async fn attach_as(&self, daemon: Daemon) -> Result<Attached, HttpError> {
        let body = AttachTurn {
            conversation_id: self.agent.clone(),
            run: self
                .rows
                .lock()
                .ok()
                .and_then(|held| held.run().map(str::to_owned)),
        };
        let mut ended = None;
        let streamed = self
            .client
            .http
            .events::<AttachFrame>(
                reqwest::Method::POST,
                &format!("{}{}", daemon.base, ATTACH.path),
                Auth::Bearer(&daemon.token),
                Some(&body),
                |frame| {
                    ended = match self.rows.lock() {
                        Ok(mut held) => {
                            if let Ok(Frame::Message(frame)) = &frame {
                                held.hears(frame);
                            }
                            let ended = self.taken(&mut held, frame);
                            self.client.say_turn(&self.agent, &mut held, false);
                            ended
                        }
                        Err(_) => Some(Attached::Ended),
                    };
                    ended.is_none()
                },
            )
            .await;
        match (ended, streamed) {
            (Some(ended), _) => Ok(ended),
            (None, Ok(())) => Ok(Attached::Dropped("the stream closed before its end".into())),
            (None, Err(HttpError::Status { status: 404, .. })) => Ok(Attached::Idle),
            (None, Err(error)) => Err(error),
        }
    }

    /// Takes one frame into the rows; how the attach ended, where the frame ends it.
    fn taken(
        &self,
        held: &mut Conversation,
        frame: Result<Frame<AttachFrame>, serde_json::Error>,
    ) -> Option<Attached> {
        let say = |held: &Conversation, changes: Vec<Change>| {
            for change in changes {
                self.client.say_rows(&self.agent, held, change);
            }
        };
        match frame {
            Ok(Frame::Message(AttachFrame::Attached { run, rows, .. })) => {
                if held.live() && held.run().is_some_and(|before| before != run) {
                    return Some(Attached::Behind);
                }
                let changes = held.attached(run, rows);
                say(held, changes);
                None
            }
            Ok(Frame::Message(AttachFrame::Patch { patch, .. })) => {
                let changes = held.apply(patch);
                say(held, changes);
                None
            }
            Ok(Frame::Message(AttachFrame::End) | Frame::Done(_)) => {
                let changes = held.ended();
                say(held, changes);
                Some(Attached::Ended)
            }
            Ok(Frame::Message(_)) => None,
            Ok(Frame::Error(error)) => {
                let error: Option<RpcError> = serde_json::from_value(error).ok();
                Some(match error {
                    Some(error) if error.code == "NOT_FOUND" => Attached::Idle,
                    other => Attached::Dropped(format!("the stream threw: {other:?}")),
                })
            }
            Err(error) => {
                log::info!("an attach frame did not read: {error}");
                None
            }
        }
    }
}

fn row_change(change: Change) -> RowChange {
    let both = |at: usize, count: usize| (at as u32, count as u32);
    match change {
        Change::Reset => RowChange::Reset,
        Change::Inserted { at, count } => {
            let (at, count) = both(at, count);
            RowChange::Inserted { at, count }
        }
        Change::Changed { at, count } => {
            let (at, count) = both(at, count);
            RowChange::Changed { at, count }
        }
        Change::Removed { at, count } => {
            let (at, count) = both(at, count);
            RowChange::Removed { at, count }
        }
    }
}

/// The rows as they stand, for a screen that starts from none. Nothing while there are none: those are on their way.
pub(super) fn said_again(client: &'static Client, agent: &str, rows: &Mutex<Conversation>) {
    if let Ok(mut held) = rows.lock()
        && !held.is_empty()
    {
        client.say_rows(agent, &held, Change::Reset);
        client.say_turn(agent, &mut held, true);
    }
}

/// A press opened or folded part of a row (`Request::Fold`).
pub(super) fn fold(client: &'static Client, agent: &str, index: usize, part: u32) {
    let Some(rows) = client.conversation(agent) else {
        return;
    };
    let Ok(mut held) = rows.lock() else {
        return;
    };
    if let Some(change) = held.fold(index, part) {
        client.say_rows(agent, &held, change);
    }
}

/// What every row reads changed (`Request::RowSettings`): every open conversation is drawn again.
pub(super) fn settle(client: &'static Client, locale: &str, steps: bool, offset_minutes: i32) {
    let worded = crate::render::words::set_locale(locale);
    let laid = crate::conversation::layout::settle(steps, offset_minutes);
    if worded || laid {
        drawn_again(client);
    }
}

/// The words the open sandbox speaks: the web's plain ones where it runs hands-off, git's where it does not.
pub(super) fn speak(client: &Client, plain: bool) {
    if crate::conversation::layout::speak(plain) {
        drawn_again(client);
    }
}

fn drawn_again(client: &Client) {
    let open: Vec<(String, Arc<Mutex<Conversation>>)> = match client.conversations.lock() {
        Ok(open) => open
            .iter()
            .map(|(agent, open)| (agent.clone(), open.rows.clone()))
            .collect(),
        Err(_) => return,
    };
    for (agent, rows) in open {
        if let Ok(mut held) = rows.lock()
            && let Some(change) = held.redraw()
        {
            client.say_rows(&agent, &held, change);
        }
    }
}

/// The specimen conversation (`Request::OpenSpecimen`): its rows, as a finished page.
pub(super) fn specimen(
    client: &'static Client,
    agent: &str,
    rows: &Arc<Mutex<Conversation>>,
    specimen: Vec<TranscriptRow>,
) {
    if let Ok(mut held) = rows.lock() {
        let change = held.local(specimen);
        client.say_rows(agent, &held, change);
    }
}

/// The fixture conversation (`Request::OpenFixture`): its rows at once, then its streamed turn if one was asked for.
pub(super) async fn fixture(
    client: &'static Client,
    agent: String,
    rows: Arc<Mutex<Conversation>>,
    json: String,
    count: usize,
    stream_ms: u64,
    stream_delay_ms: u64,
) {
    use crate::conversation::fixture::{Stream, inflate};
    let say = |held: &Conversation, change: Change| client.say_rows(&agent, held, change);
    let Ok((inflated, spec)) = inflate(&json, count) else {
        return;
    };
    if let Ok(mut held) = rows.lock() {
        let change = held.local(inflated);
        say(&held, change);
    }
    if stream_ms == 0 {
        return;
    }
    tokio::time::sleep(Duration::from_millis(stream_delay_ms)).await;
    let started = std::time::Instant::now();
    let mut stream = Stream::new(spec, 0, stream_ms);
    if let Ok(mut held) = rows.lock() {
        held.attached("fixture".into(), Vec::new());
    }
    // A frame's worth at a time, as a daemon's patches arrive between frames.
    // allow(product-polling): a recorded fixture replayed at frame pace for the bench and the spike (`stream_ms` > 0), never a live conversation, and only until the recording ends
    let mut ticks = tokio::time::interval(Duration::from_millis(16));
    while !stream.done() {
        ticks.tick().await;
        let patches = stream.tick(started.elapsed().as_millis() as u64);
        let Ok(mut held) = rows.lock() else {
            return;
        };
        for patch in patches {
            for change in held.apply(patch) {
                say(&held, change);
            }
        }
    }
    if let Ok(mut held) = rows.lock() {
        for change in held.ended() {
            say(&held, change);
        }
    }
    log::info!("SPIKE_STREAM_DONE arm=app");
}
