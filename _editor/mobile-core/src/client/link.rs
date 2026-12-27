//! The open sandbox's link: a daemon session, the agent roster, then the daemon's `/events` stream for as long as it
//! lives, reconnecting when it drops. The stream's `agents` frames carry the whole roster; a heartbeat whose revision
//! the board has not seen means a frame was missed, and the roster is read again.
//!
//! A link that cannot reach its sandbox asks the platform to wake it, as the web does (its `useSandbox.ts` and
//! `connection.ts`), hosted or on one of the owner's computers: the platform starts a hosted machine itself, and leaves
//! the ask for a computer's keeper (`ic`), which starts the container within seconds. (2026-12-16) Only a hosted one was
//! asked, once per outage, so a sandbox asleep on the owner's PC never woke for the phone, and the backoff climbed to 30 s
//! and never came down after the link went live again: every sandbox read "Reconnecting… retrying in 30s". It asks
//! before it can know whether anything slept, and the platform's answer says: only then is it waking, and one that is up
//! and too busy to answer is reconnected to. (2026-12-27)

use super::Client;
use super::counts::{self, DEVICES_EVERY, reads};
use super::daemon::token_refused;
use crate::bridge::{Event, LinkState};
use crate::net::{Auth, HttpError, refusal_names};
use crate::session::SessionError;
use crate::wire::Millis;
use crate::wire::agents::{AGENTS, AgentsList};
use crate::wire::events::{EVENTS, SystemEvent, events_query};
use crate::wire::platform::SandboxSummary;
use crate::wire::session::SessionRefusal;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The waits between attempts in one outage, the web's ladder (`RETRY_DELAYS_MS`): the link lives only while the app is
/// in sight, so a person is looking at every second of it.
const LADDER: [Duration; 4] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(5),
];
/// A stream that ran this long before it ended is reconnected at once: a repair, not an outage (`SETTLED_STREAM_MS`).
const SETTLED: Duration = Duration::from_secs(10);
/// A wake the platform took is asked for again this often while the sandbox stays away (`WAKE_THROTTLE_MS`).
const WAKE_AGAIN: Duration = Duration::from_secs(60);
/// A wake that never reached the platform, or that it failed on, is asked for again after this (`WAKE_RETRY_MS`).
const WAKE_RETRY: Duration = Duration::from_secs(5);
/// A wake the platform refused (spent hours, a switched-off lane, no such sandbox) stands this long (`WAKE_REFUSED_MS`).
const WAKE_REFUSED: Duration = Duration::from_secs(10 * 60);
/// How long a sandbox is expected back after the platform took its wake, redialled every [`WAKING_RETRY`]; past it the
/// computer is likely off, and the ladder takes over (`WAKE_FAST_RETRY_MS`).
const WAKING_FOR: Duration = Duration::from_secs(3 * 60);
const WAKING_RETRY: Duration = Duration::from_secs(1);

const NOT_FOR_YOU: &str = "This sandbox does not open for this account.";

pub(super) fn now() -> Millis {
    Millis(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_millis() as i64),
    )
}

/// Why one attempt ended.
enum Ended {
    /// Try again at once: the session was stale, or the board missed a frame. `live` is when the link went live, when it
    /// got that far.
    Again { live: Option<Instant> },
    /// Try again, after a wake or a wait.
    Lost { why: String, live: Option<Instant> },
    /// Stop: the sandbox will not open for this account, or the platform session ended.
    Stop(LinkState),
}

impl Ended {
    fn lost(why: impl Into<String>) -> Ended {
        Ended::Lost {
            why: why.into(),
            live: None,
        }
    }

    /// The same end, for a link that had been live since `at`.
    fn after_live(self, at: Instant) -> Ended {
        match self {
            Ended::Lost { why, .. } => Ended::Lost {
                why,
                live: Some(at),
            },
            Ended::Again { .. } => Ended::Again { live: Some(at) },
            Ended::Stop(state) => Ended::Stop(state),
        }
    }
}

pub(super) async fn run(client: &'static Client, sandbox: String) {
    let say = |state: LinkState| {
        client.emit(Event::Link {
            sandbox: sandbox.clone(),
            state,
        });
    };
    let mut rung = 0;
    // It tried again at once, and has not settled since: next time it waits.
    let mut hasty = false;
    let mut wake = Wake::default();
    // allow(product-polling): the web's retry ladder after a lost link (1, 2, 4, then 5 s), and a second apart while a wake is awaited, only while the app is in sight on this sandbox; the link itself is a stream the daemon pushes on
    loop {
        // While a wake is awaited the banner keeps saying so, rather than blinking to Connecting every second.
        if !wake.expected() {
            say(LinkState::Connecting);
        }
        // Read each time: the platform may have moved the sandbox to another address meanwhile.
        let (cookie, summary) = match client.kept_sandbox(&sandbox).await {
            Ok(kept) => kept,
            Err(error) => {
                if let Ended::Stop(state) = refused(error, client.via_google()) {
                    say(state);
                }
                return;
            }
        };
        let (why, live) = match attempt(client, &summary, &cookie).await {
            Ended::Stop(state) => {
                let shut_out = matches!(state, LinkState::Refused { .. });
                say(state);
                if shut_out {
                    client.shut_out(sandbox);
                }
                return;
            }
            Ended::Again { live } => (None, live),
            Ended::Lost { why, live } => (Some(why), live),
        };
        let settled = live.is_some_and(|live| live.elapsed() >= SETTLED);
        if live.is_some() {
            // It came back, so the outage before is over: a new one starts its ladder and its wakes afresh.
            if why.is_some() || settled {
                rung = 0;
            }
            wake = Wake::default();
        }
        if let Some(why) = why {
            log::info!("link to {sandbox}: {why}");
            if settled {
                continue;
            }
            wake.ask(client, &cookie, &sandbox).await;
            if wake.expected() {
                say(LinkState::Waking);
                wake.wait(client, &summary, &cookie).await;
                continue;
            }
        } else if settled || !hasty {
            hasty = !settled;
            continue;
        }
        let wait = LADDER[rung.min(LADDER.len() - 1)];
        rung += 1;
        say(LinkState::Reconnecting {
            retry_in_ms: wait.as_millis() as u32,
        });
        tokio::time::sleep(wait).await;
    }
}

/// One outage's asks to wake the sandbox (the web's `requestWake` and `wake/wakeWindow.ts`).
#[derive(Default)]
struct Wake {
    /// When the next ask is due; none means at once.
    due: Option<Instant>,
    /// When the platform first took one that found it asleep in this outage, which later asks leave where it is.
    taken: Option<Instant>,
}

impl Wake {
    /// Asks the platform to wake the sandbox, unless an ask is not yet due.
    async fn ask(&mut self, client: &'static Client, cookie: &str, sandbox: &str) {
        let now = Instant::now();
        if self.due.is_some_and(|due| now < due) {
            return;
        }
        match client.platform().wake(cookie, sandbox).await {
            Ok(asleep) => {
                self.due = Some(now + WAKE_AGAIN);
                // A platform that does not say leaves it a wake, as every one it took was.
                if asleep.unwrap_or(true) {
                    self.taken.get_or_insert(now);
                }
            }
            Err(error) => {
                log::info!("wake {sandbox}: {error}");
                self.due = Some(
                    now + if wake_refused(&error) {
                        WAKE_REFUSED
                    } else {
                        WAKE_RETRY
                    },
                );
            }
        }
    }

    /// Whether the sandbox is due back: the platform took a wake that found it asleep in this outage, not so long ago.
    fn expected(&self) -> bool {
        self.taken.is_some_and(|at| at.elapsed() < WAKING_FOR)
    }

    /// Waits while the sandbox is due back, until its daemon answers: asked every second, asking for the wake again as
    /// each ask falls due.
    async fn wait(&mut self, client: &'static Client, sandbox: &SandboxSummary, cookie: &str) {
        // allow(product-polling): nothing tells a phone that a sandbox woke (its keeper starts it, and the edge only answers once its tunnel is back), so its health is asked every second for at most three minutes after a wake, while the app is in sight on it, as the web's waking window redials
        while self.expected() {
            tokio::time::sleep(WAKING_RETRY).await;
            if answers(client, sandbox).await {
                return;
            }
            self.ask(client, cookie, &sandbox.id).await;
        }
    }
}

/// The platform's refusal to wake a sandbox, which asking again soon does not change: a 4xx of its own (spent hours,
/// a switched-off lane, no such sandbox), or the session it was asked under ended. Not a timeout or a rate limit.
fn wake_refused(error: &SessionError) -> bool {
    match error {
        SessionError::SignedOut => true,
        SessionError::Http(HttpError::Status { status, .. }) => {
            (400..500).contains(status) && !matches!(status, 408 | 429)
        }
        _ => false,
    }
}

/// Whether the sandbox's daemon answers its unauthenticated `/health`: asked while it wakes, so nothing is minted for a
/// sandbox still asleep. The edge answers 502 for one it holds no tunnel for, and so does a tunnel of the owner's own in
/// front of a container that is down.
async fn answers(client: &Client, sandbox: &SandboxSummary) -> bool {
    let Some(base) = sandbox.daemon_url.as_deref() else {
        return true;
    };
    let health = client
        .http
        .json::<serde_json::Value>(
            reqwest::Method::GET,
            &format!("{base}/health"),
            Auth::None,
            &[],
            None::<&()>,
        )
        .await;
    matches!(health, Ok(_) | Err(HttpError::Decode(_)))
}

async fn attempt(client: &'static Client, sandbox: &SandboxSummary, cookie: &str) -> Ended {
    let session = match client.session(cookie, sandbox).await {
        Ok(session) => session,
        Err(error) => return refused(error, client.via_google()),
    };
    let Some(base) = sandbox.daemon_url.as_deref() else {
        return Ended::Stop(LinkState::Refused {
            reason: "This sandbox has no address yet.".into(),
        });
    };
    let auth = Auth::Bearer(&session.token);
    let url = format!("{base}{}", AGENTS.path);
    // What this person may do here rides beside the roster (access.rs), so the board waits on nothing more.
    let (roster, access) = tokio::join!(
        client
            .http
            .json::<AgentsList>(reqwest::Method::GET, &url, auth, &[], None::<&()>),
        client.read_access(sandbox, base, &session.token),
    );
    let mut rev = match roster {
        Ok(answer) => {
            client.board_changed(&sandbox.id, &answer.value.agents);
            client.held_wakes(&sandbox.id, answer.value.held.len() as u32);
            answer.value.rev
        }
        Err(error) => return lost(client, &sandbox.id, &session.token, error),
    };
    if let Err(error) = access {
        return lost(client, &sandbox.id, &session.token, error);
    }
    client.emit(Event::Link {
        sandbox: sandbox.id.clone(),
        state: LinkState::Live,
    });
    let live = Instant::now();
    client.unsent();
    // Beside the stream: a send that waits for its answer must not keep the board from hearing what changed.
    let _outbox = Beside::outbox(client, &sandbox.id);
    if client.was_live.swap(true, Ordering::Relaxed) {
        // It was live before: a run may have come and gone unseen.
        client.missed();
    } else {
        client.look_again();
    }
    let _devices = Beside::devices(client, &sandbox.id);
    // On the presence roster, as a web tab is: a person at the app holds the sandbox awake (its keeper sleeps one nobody
    // is connected to, and with no one here it slept under the phone a while after waking for it). The link runs only
    // while the app is in sight, so leaving it takes the phone off the roster.
    let me = match super::act::uuid() {
        Ok(me) => me,
        Err(error) => return Ended::lost(error.to_string()).after_live(live),
    };
    let url = format!("{base}{}{}", EVENTS.path, events_query(Some(&me)));
    let mut missed = false;
    let mut resend = None;
    let streamed = client
        .http
        .events::<SystemEvent>(
            reqwest::Method::GET,
            &url,
            auth,
            None::<&()>,
            |frame| match frame {
                Ok(crate::net::sse::Frame::Message(SystemEvent::Agents { agents, rev: next })) => {
                    rev = next;
                    client.board_changed(&sandbox.id, &agents);
                    true
                }
                Ok(crate::net::sse::Frame::Message(SystemEvent::Heartbeat { rev: beat })) => {
                    missed = beat != rev;
                    client.usage_settled(&sandbox.id);
                    // The daemon answers, so a message that could not go a moment ago may now.
                    if !missed && client.unsent() {
                        resend = Some(Beside::outbox(client, &sandbox.id));
                    }
                    !missed
                }
                Ok(crate::net::sse::Frame::Message(SystemEvent::Hello(hello))) => {
                    client.counts_hello(&sandbox.id, &hello);
                    client.usage_hello(&sandbox.id);
                    client.drafts_moved(&sandbox.id, None);
                    true
                }
                Ok(crate::net::sse::Frame::Message(SystemEvent::Capacity { capacity })) => {
                    client.usage_moved(&sandbox.id, &capacity);
                    true
                }
                Ok(crate::net::sse::Frame::Message(frame)) => {
                    if let SystemEvent::RuntimeChanged {
                        drafts_generation: moved @ Some(_),
                        ..
                    } = &frame
                    {
                        client.drafts_moved(&sandbox.id, *moved);
                    }
                    client.counts_stale(&sandbox.id, stale(&frame));
                    true
                }
                Ok(_) => false,
                Err(error) => {
                    log::info!("an /events frame did not read: {error}");
                    true
                }
            },
        )
        .await;
    drop(resend);
    match streamed {
        _ if missed => Ended::Again { live: Some(live) },
        Ok(()) => Ended::lost("the stream ended").after_live(live),
        Err(error) => {
            // It died under the link, and what else was kept open to that network may have too.
            if matches!(error, HttpError::Idle | HttpError::Network(_)) {
                client.http.forget();
            }
            lost(client, &sandbox.id, &session.token, error).after_live(live)
        }
    }
}

/// The bar's counts a frame makes stale (counts.rs).
fn stale(frame: &SystemEvent) -> u32 {
    match frame {
        SystemEvent::WorkspaceChanged { paths } => counts::for_paths(paths),
        SystemEvent::RefsChanged { .. } => reads::CHANGES,
        SystemEvent::ReposChanged { .. } => reads::CHANGES | reads::PANELS,
        SystemEvent::RuntimeChanged { domains, .. } => counts::for_domains(domains),
        _ => 0,
    }
}

/// What goes on beside a live link and stops with it: the link lives only while the app is in sight (push.rs
/// `visible`).
struct Beside(tokio::task::JoinHandle<()>);

impl Beside {
    /// Asks the Apps tile's computers what runs every [`DEVICES_EVERY`].
    fn devices(client: &'static Client, sandbox: &str) -> Beside {
        let sandbox = sandbox.to_owned();
        Beside(client.spawn(async move {
            // allow(product-polling): no daemon pushes a computer's runs; the web's Apps tile asks every 30 s too (RUNS_RAIL_POLL_MS), and this stops with the link when the app leaves sight
            let mut every = tokio::time::interval(DEVICES_EVERY);
            every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            every.tick().await;
            loop {
                every.tick().await;
                client.devices_due(&sandbox);
            }
        }))
    }

    /// Sends what waits in the outbox.
    fn outbox(client: &'static Client, sandbox: &str) -> Beside {
        let sandbox = sandbox.to_owned();
        Beside(client.spawn(async move { client.flush_outbox(&sandbox).await }))
    }
}

impl Drop for Beside {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// A failed call on a live link: for a token the daemon refused another is minted at once, one it knows for somebody who
/// is no longer let in stops the link, and anything else waits.
fn lost(client: &Client, sandbox: &str, token: &str, error: HttpError) -> Ended {
    match error {
        error if token_refused(&error) => {
            client.refuse_session(sandbox, token);
            Ended::Again { live: None }
        }
        HttpError::Status { status: 403, body } if refusal_names(&body, &["error"]) => {
            Ended::Stop(LinkState::Refused {
                reason: NOT_FOR_YOU.into(),
            })
        }
        error => Ended::lost(error.to_string()),
    }
}

/// Why the link stops on `error`. `via_google`: this account signed in here with Google, so a sandbox asking for
/// Google's proof met no fresh token (google.rs), which signing in again gives.
fn refused(error: SessionError, via_google: bool) -> Ended {
    let reason = match error {
        SessionError::SignedOut => return Ended::Stop(LinkState::SignInRequired),
        SessionError::Refused(SessionRefusal::StepUp(required)) => {
            return Ended::Stop(LinkState::PasskeyRequired {
                enrolled: required.enrolled,
            });
        }
        SessionError::Refused(SessionRefusal::EmailSignInOff) if via_google => {
            "This sandbox needs Google to sign you in again: sign out, then continue with Google."
        }
        SessionError::Refused(SessionRefusal::EmailSignInOff) => {
            "This sandbox does not allow email sign-in for you: ask its owner."
        }
        SessionError::Refused(SessionRefusal::Forbidden(_) | SessionRefusal::Unauthorized(_)) => {
            NOT_FOR_YOU
        }
        SessionError::NoAddress => "This sandbox has no address yet.",
        other => return Ended::lost(other.to_string()),
    };
    Ended::Stop(LinkState::Refused {
        reason: reason.into(),
    })
}
