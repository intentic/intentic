//! The client on a stage: a platform with its daemons to talk to ([`fake`]), and what it tells the app.

mod away;
mod fake;
mod foot;
mod life;
mod outbox;
mod secrets;
mod work;

use super::Client;
use crate::bridge::{Config, Event, LinkState, Outcome, Request, SendOptions};
use crate::store::{Sealer, Store};
use crate::wire::agents::{AgentAttention, AgentSummary};
use fake::{Fake, PATIENCE, Reply, json, streaming};
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::sync::mpsc::{self, UnboundedReceiver};
use tokio::task::JoinHandle;

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";
/// 32 bytes that count up from nought.
const TEST_KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const SIGNED_IN: &str = r#"{"token":"tok","user":{"id":"usr_1","email":"ada@example.com","name":"Ada","image":null,"emailVerified":true,"createdAt":"2026-10-15T09:12:44.000Z","updatedAt":"2026-10-19T16:41:00.000Z"}}"#;
const HEARTBEAT: &str = r#"{"kind":"heartbeat","rev":1}"#;
const EMPTY_PAGE: &str = r#"{"messages":[],"from":0,"more":false}"#;
/// How long the client's streams may be silent, where a test does not say otherwise.
const IDLE: Duration = Duration::from_secs(20);

struct Stage {
    client: &'static Client,
    fake: Fake,
    events: UnboundedReceiver<Event>,
}

impl Stage {
    /// A client that never ran before, and a platform that has no answers yet.
    fn new() -> Stage {
        Stage::with(Fake::open(), Path::new(":memory:"), IDLE)
    }

    /// Starts a client on the store at `store`.
    fn with(fake: Fake, store: &Path, idle: Duration) -> Stage {
        let config = Config {
            api_url: fake.base.clone(),
            web_url: "https://app.test".into(),
            passkey_origin: None,
            secret_key: TEST_KEY.into(),
        };
        let store = Store::open(store, Sealer::new(TEST_KEY).unwrap()).unwrap();
        let (say, events) = mpsc::unbounded_channel();
        let mut client = Client::new(
            config,
            store,
            Box::new(move |event| {
                let _ = say.send(event);
            }),
        );
        client.http.idle = idle;
        let client: &'static Client = Box::leak(Box::new(client));
        client.boot();
        Stage {
            client,
            fake,
            events,
        }
    }

    async fn call(&self, request: Request) -> Outcome {
        tokio::time::timeout(PATIENCE, self.client.handle(request))
            .await
            .expect("a call was never answered")
    }

    fn begin(&self, request: Request) -> JoinHandle<Outcome> {
        tokio::spawn(self.client.handle(request))
    }

    async fn done(&self, request: Request) {
        let outcome = self.call(request).await;
        assert!(matches!(outcome, Outcome::Done), "{outcome:?}");
    }

    /// The first event from here on that `wanted` takes.
    async fn until(&mut self, what: &str, wanted: impl Fn(&Event) -> bool) -> Event {
        let looking = async {
            loop {
                let event = self.events.recv().await.expect("the client is gone");
                if wanted(&event) {
                    return event;
                }
            }
        };
        tokio::time::timeout(PATIENCE, looking)
            .await
            .unwrap_or_else(|_| panic!("{what} never came"))
    }

    /// What the app hears for `time`.
    async fn during(&mut self, time: Duration) -> Vec<Event> {
        tokio::time::sleep(time).await;
        self.heard()
    }

    /// What the app heard and no test has looked at.
    fn heard(&mut self) -> Vec<Event> {
        std::iter::from_fn(|| self.events.try_recv().ok()).collect()
    }

    async fn link(&mut self, wanted: LinkState) {
        self.until(
            &format!("the link {wanted:?}"),
            |event| matches!(event, Event::Link { state, .. } if *state == wanted),
        )
        .await;
    }

    async fn outage(&mut self) {
        self.until("the outage", |event| {
            matches!(
                event,
                Event::Link {
                    state: LinkState::Reconnecting { .. },
                    ..
                }
            )
        })
        .await;
    }

    /// Row `index` of `agent`'s open conversation as it is drawn.
    fn text(&self, agent: &str, index: usize) -> Option<String> {
        let rows = self.client.conversation(agent)?;
        crate::conversation::read(&rows, index).map(|drawn| drawn.1.text.clone())
    }

    /// Waits until row `index` of `agent` reads `text`.
    async fn reads(&self, agent: &str, index: usize, text: &str) {
        let begun = Instant::now();
        while self.text(agent, index).as_deref() != Some(text) {
            let now = self.text(agent, index);
            assert!(
                begun.elapsed() < PATIENCE,
                "row {index} reads {now:?}, not {text:?}"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    // What the platform and the daemons say.

    /// The platform lets the person in, lists `sandboxes` and vouches for them there.
    fn platform(&self, sandboxes: &[&str]) {
        let listed: Vec<_> = sandboxes
            .iter()
            .map(|id| {
                serde_json::json!({
                    "id": id, "name": id, "daemonUrl": format!("{}/{id}", self.fake.base),
                    "lastSeenAt": "2026-10-19T16:41:00.000Z", "providedAddress": false, "tier": "owner",
                    "token": null, "hosted": null, "image": null,
                })
            })
            .collect();
        self.fake.on(
            "POST",
            "/api/auth/one-tap/callback",
            Reply::Whole {
                status: 200,
                kind: "application/json",
                body: SIGNED_IN.into(),
                cookie: Some(COOKIE),
            },
        );
        self.fake.on(
            "GET",
            "/rpc/sandbox/list",
            json(serde_json::json!({ "sandboxes": listed }).to_string()),
        );
        self.fake.on(
            "GET",
            "/api/identity",
            json(r#"{"identity":"db-1","since":"2026-10-02T08:00:00.000Z"}"#),
        );
        self.fake.on(
            "POST",
            "/rpc/sandbox/identity-assertion",
            json(r#"{"assertion":"ia1.proof","expiresAt":"2100-01-01T00:00:00.000Z"}"#),
        );
        self.fake.on("GET", "/rpc/me", json("{}"));
    }

    /// The daemon of `sandbox` is up and holds these conversations.
    fn up(&self, sandbox: &str, agents: &[AgentSummary]) {
        let at = |path: &str| format!("/{sandbox}{path}");
        self.fake.on("GET", at("/health"), json(r#"{"ok":true}"#));
        self.fake.on(
            "POST",
            at("/system/session"),
            json(a_session(&format!("{sandbox}-token"))),
        );
        self.fake.on("GET", at("/agents"), json(roster_of(agents)));
        self.fake.on("GET", at("/events"), streaming([HEARTBEAT]));
    }

    /// The daemon of `sandbox` is down: what the edge says for a sandbox it holds no tunnel for.
    fn down(&self, sandbox: &str) {
        self.fake.clear(&format!("/{sandbox}"));
        for method in ["GET", "POST"] {
            self.fake.on(
                method,
                format!("/{sandbox}/*"),
                Reply::Whole {
                    status: 502,
                    kind: "text/plain",
                    body: "sandbox-3f9c2a7d1e04 is not connected right now.".into(),
                    cookie: None,
                },
            );
        }
    }

    async fn sign_in(&self) {
        self.done(Request::SignInWithGoogle {
            id_token: "google-id-token".into(),
        })
        .await;
    }

    /// Signs in to one sandbox that holds these conversations, and waits until it is live.
    async fn live(&mut self, sandbox: &str, agents: &[AgentSummary]) {
        self.platform(&[sandbox]);
        self.up(sandbox, agents);
        self.sign_in().await;
        self.link(LinkState::Live).await;
    }

    /// Has an attach to `agent` answered with a run whose rows so far are `rows`, and left open.
    fn run_head(&self, sandbox: &str, agent: &str, run: &str, rows: &str) {
        let head =
            format!(r#"{{"kind":"attached","run":"{run}","startedAt":1,"seq":1,"rows":{rows}}}"#);
        self.fake.holding(
            "POST",
            format!("/{sandbox}/agent/attach"),
            format!("\"{agent}\""),
            streaming([&head]),
        );
    }

    /// Says on `sandbox`'s `/events` that its board is `agents` now.
    fn publish(&self, sandbox: &str, rev: u32, agents: &[AgentSummary]) {
        self.fake.push(
            &format!("/{sandbox}/events"),
            &serde_json::json!({ "kind": "agents", "rev": rev, "agents": agents }).to_string(),
        );
    }
}

/// A session that is good until 2100: it is never minted again for its age.
fn a_session(token: &str) -> String {
    format!(r#"{{"token":"{token}","expiresAt":4102444800000,"email":"ada@example.com"}}"#)
}

fn roster_of(agents: &[AgentSummary]) -> String {
    serde_json::json!({ "agents": agents, "rev": 1 }).to_string()
}

pub(super) fn agent(id: &str, status: &str) -> AgentSummary {
    serde_json::from_value(serde_json::json!({
        "id": id, "status": status, "provider": "claude", "harness": "native",
        "updatedAt": 1000, "attention": AgentAttention::default(),
    }))
    .unwrap()
}

fn at_work(id: &str, run: &str) -> AgentSummary {
    AgentSummary {
        run: Some(run.into()),
        ..agent(id, "running")
    }
}

fn open(agent: &str) -> Request {
    Request::OpenConversation {
        agent: agent.into(),
    }
}

/// A message in the person's own words and nothing else.
fn saying(agent: &str, text: &str) -> Request {
    Request::Send {
        agent: Some(agent.into()),
        text: text.into(),
        attachments: Vec::new(),
        fork_of: None,
        options: SendOptions::default(),
    }
}

/// `outcome` is a message to `cnv_1` taken: `waits` in the outbox, or not.
fn taken(outcome: &Outcome, waits: bool) -> bool {
    matches!(outcome, Outcome::Sent { agent, queued } if agent == "cnv_1" && *queued == waits)
}
