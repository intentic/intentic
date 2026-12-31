//! Unsent words end to end against a fake platform and sandbox: what an older app kept on the phone alone and what was
//! typed with no connection reach the sandbox once it answers, beside what another device wrote there; that device's
//! later words come back; and a first message opens the conversation its words were a draft for. One test per binary:
//! the core is one per process.

use intentic_mobile::Core;
use intentic_mobile::bridge::{
    Config, DraftWords, Event, LinkState, Outcome, Request, SendOptions,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use wiremock::matchers::{method, path, path_regex};
use wiremock::{Mock, MockServer, Request as Asked, Respond, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";
const SANDBOX: &str = "sbx_row_1";

fn samples(file: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(format!("src/wire/samples/{file}.json")).unwrap())
        .unwrap()
}

fn sample(file: &str, schema: &str) -> Value {
    samples(file)[schema]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone()
}

/// Events until one matches, failing after fifteen seconds with what did come: the link says itself again every second
/// or two, so there is never a silence to fail on.
fn until<T>(events: &Receiver<Event>, wanted: impl Fn(Event) -> Option<T>) -> T {
    let mut seen = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let Ok(event) = events.recv_timeout(left) else {
            panic!("the event never came; these did: {seen:?}");
        };
        if let Some(found) = wanted(event.clone()) {
            return found;
        }
        seen.push(event);
    }
}

fn reply(events: &Receiver<Event>, id: i32) -> Outcome {
    until(events, |event| match event {
        Event::Reply { id: got, outcome } if got == id => Some(outcome),
        _ => None,
    })
}

fn said(text: &str) -> DraftWords {
    DraftWords {
        text: text.into(),
        attachments: Vec::new(),
    }
}

/// A person's drafts as the daemon keeps them (`conversations/drafts/composer-drafts.ts`), and what was asked of them.
#[derive(Default)]
struct Drafts {
    down: bool,
    revision: u64,
    held: BTreeMap<String, (u64, String)>,
    /// Every write that landed on words it did not name.
    over: Vec<String>,
}

impl Drafts {
    fn write(&mut self, id: &str, text: &str) {
        self.revision += 1;
        self.held.insert(id.into(), (self.revision, text.into()));
    }

    fn draft(&self, id: &str) -> Value {
        self.held.get(id).map_or(Value::Null, |(revision, text)| {
            json!({"conversationId": id, "text": text, "since": 1, "revision": revision})
        })
    }

    fn text(&self, id: &str) -> Option<&str> {
        self.held.get(id).map(|(_, text)| text.as_str())
    }
}

#[derive(Clone, Default)]
struct Sandbox(Arc<Mutex<Drafts>>);

impl Respond for Sandbox {
    fn respond(&self, asked: &Asked) -> ResponseTemplate {
        let mut drafts = self.0.lock().unwrap();
        let at: Vec<&str> = asked.url.path().split('/').skip(1).collect();
        let body: Value = asked.body_json().unwrap_or_default();
        let answer = match at.as_slice() {
            _ if drafts.down => return ResponseTemplate::new(503),
            ["system", "session"] => {
                let mut session = sample("session", "DaemonSessionSchema");
                session["expiresAt"] = json!(4_102_444_800_000_i64);
                session
            }
            ["agents", "drafts"] => {
                let held: Vec<Value> = drafts.held.keys().map(|id| drafts.draft(id)).collect();
                json!({"drafts": held, "revision": drafts.revision, "generation": 0, "reactions": {}})
            }
            ["agents", id, "draft", rest @ ..] => {
                let held = drafts.held.get(*id).map(|(revision, _)| *revision);
                let clears = rest == ["clear"];
                let named = body[if clears { "revision" } else { "base" }].as_u64();
                if named.is_some() && named != held {
                    let mut conflict = json!({"conflict": true});
                    if held.is_some() {
                        conflict["draft"] = drafts.draft(id);
                    }
                    conflict
                } else if clears {
                    drafts.held.remove(*id);
                    json!({})
                } else {
                    if named.is_none() && held.is_some() {
                        drafts.over.push((*id).into());
                    }
                    drafts.write(id, body["text"].as_str().unwrap());
                    json!({"draft": drafts.draft(id)})
                }
            }
            other => panic!("nothing answers {other:?}"),
        };
        ResponseTemplate::new(200).set_body_json(answer)
    }
}

impl Sandbox {
    /// Waits until the sandbox's drafts are as `wanted` says.
    async fn comes_to(&self, what: &str, wanted: impl Fn(&Drafts) -> bool) {
        for _ in 0..150 {
            if wanted(&self.0.lock().unwrap()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("{what}: {:?}", self.0.lock().unwrap().held);
    }
}

/// The store as the app before shared drafts left it.
fn older_store(dir: &std::path::Path) {
    let store = rusqlite::Connection::open(dir.join("core.sqlite3")).unwrap();
    store
        .execute_batch(&format!(
            "CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
             CREATE TABLE secrets (name TEXT PRIMARY KEY, sealed BLOB NOT NULL) STRICT;
             INSERT INTO kv VALUES ('draft:{SANDBOX}:cnv_old', 'Half a \"thought\"'),
               ('draft:{SANDBOX}:new', 'Plan the trip'), ('draft:{SANDBOX}:cnv_sent', '');
             PRAGMA user_version = 1;"
        ))
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn words_typed_with_no_connection_reach_the_sandbox_beside_what_is_there() {
    let server = MockServer::start().await;
    let base = server.uri();
    let sandbox = Sandbox::default();
    {
        let mut drafts = sandbox.0.lock().unwrap();
        drafts.down = true;
        drafts.write("cnv_1", "typed at the desk");
    }
    let mut sandboxes = sample("platform", "sandbox.list:output");
    let mut first = sandboxes["sandboxes"][0].clone();
    assert_eq!(first["id"], SANDBOX);
    first["daemonUrl"] = json!(base);
    first["hosted"] = Value::Null;
    first["token"] = Value::Null;
    sandboxes["sandboxes"] = json!([first]);
    let answers = [
        ("GET", "/rpc/sandbox/list", sandboxes),
        (
            "POST",
            "/rpc/sandbox/identity-assertion",
            json!({"assertion": "ia1.proof", "expiresAt": "2100-01-01T00:00:00.000Z"}),
        ),
        ("GET", "/agents", sample("agents", "AgentsListSchema")),
        ("GET", "/agents/archived", json!({"agents": [], "rev": 1})),
        (
            "POST",
            "/agent",
            json!({"delivered": "started", "run": "r9"}),
        ),
    ];
    for (verb, route, answer) in answers {
        Mock::given(method(verb))
            .and(path(route))
            .respond_with(ResponseTemplate::new(200).set_body_json(answer))
            .mount(&server)
            .await;
    }
    Mock::given(path("/api/auth/one-tap/callback"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(sample("auth", "unschemed:SignedIn"))
                .insert_header("set-cookie", format!("{COOKIE}; Path=/; HttpOnly; Secure")),
        )
        .mount(&server)
        .await;
    // The stream says hello and ends, so the link comes back every second or so and says it again.
    let hello = format!(
        "event: message\ndata: {}\n\n",
        samples("events")["SystemEventSchema"]["hello"]
    );
    Mock::given(path("/events"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(hello),
        )
        .mount(&server)
        .await;
    Mock::given(path_regex(
        "^/(system/session|agents/drafts|agents/[^/]+/draft(/clear)?)$",
    ))
    .respond_with(sandbox.clone())
    .mount(&server)
    .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-drafts-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    older_store(&dir);
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    let config = Config {
        api_url: base.clone(),
        web_url: "https://app.test".into(),
        passkey_origin: None,
        secret_key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".into(),
    };
    let core = Core::start(&dir, config, move |event| {
        if let Ok(sender) = sender.lock() {
            let _ = sender.send(event);
        }
    })
    .unwrap();
    core.call(Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });
    let link = |wanted: fn(&LinkState) -> bool| {
        move |event| matches!(event, Event::Link { state, .. } if wanted(&state)).then_some(())
    };
    until(
        &events,
        link(|state| matches!(state, LinkState::Reconnecting { .. })),
    );

    // No connection: kept here, and read back.
    let kept = core.call(Request::KeepDraft {
        agent: Some("cnv_1".into()),
        was: said(""),
        words: said("typed on the train"),
    });
    assert_eq!(reply(&events, kept), Outcome::Done);
    let held = |agent: Option<&str>| {
        let read = core.call(Request::Draft {
            agent: agent.map(str::to_owned),
        });
        match reply(&events, read) {
            Outcome::Draft { words, .. } => words.text,
            other => panic!("{other:?}"),
        }
    };
    assert_eq!(held(Some("cnv_1")), "typed on the train");
    assert_eq!(held(Some("cnv_old")), "Half a \"thought\"");
    assert_eq!(held(None), "Plan the trip");

    sandbox.0.lock().unwrap().down = false;
    let both = "typed at the desk\n\ntyped on the train";
    let told = until(&events, |event| match event {
        Event::Draft { agent, words, .. } if agent.as_deref() == Some("cnv_1") => Some(words),
        _ => None,
    });
    assert_eq!(told, said(both));
    sandbox
        .comes_to("every draft reaches the sandbox", |drafts| {
            drafts.text("cnv_1") == Some(both)
                && drafts.text("cnv_old") == Some("Half a \"thought\"")
                && drafts.held.len() == 3
        })
        .await;

    // Written on the desktop since: the composer is told.
    sandbox
        .0
        .lock()
        .unwrap()
        .write("cnv_1", "rewritten at the desk");
    let told = until(&events, |event| match event {
        Event::Draft { agent, words, .. } if agent.as_deref() == Some("cnv_1") => Some(words),
        _ => None,
    });
    assert_eq!(told, said("rewritten at the desk"));

    // A first message opens the conversation its words were a draft for, which then holds none.
    let new = {
        let drafts = sandbox.0.lock().unwrap();
        let (id, _) = drafts
            .held
            .iter()
            .find(|(_, (_, text))| text == "Plan the trip")
            .unwrap();
        id.clone()
    };
    let sent = core.call(Request::Send {
        agent: None,
        text: "Plan the trip".into(),
        attachments: Vec::new(),
        fork_of: None,
        options: SendOptions::default(),
    });
    let Outcome::Sent { agent, .. } = reply(&events, sent) else {
        panic!("the message was refused")
    };
    assert_eq!(agent, new);
    sandbox
        .comes_to("the sent words are no draft", |drafts| {
            drafts.text(&new).is_none()
        })
        .await;
    assert_eq!(held(None), "");

    // Set aside from the box, it is a draft on its own, there and here; taken back, the box holds it.
    let parked = core.call(Request::ParkDraft {
        was: said(""),
        words: said("Ask the board about it"),
    });
    assert_eq!(reply(&events, parked), Outcome::Done);
    assert_eq!(held(None), "");
    // One an older app left for a conversation neither the board nor the archive holds is a new one's too.
    let set_aside = until(&events, |event| match event {
        Event::Drafts { fresh, .. } => fresh
            .into_iter()
            .find(|draft| draft.agent != "cnv_old" && draft.agent != "cnv_1"),
        _ => None,
    });
    assert_eq!(set_aside.words, said("Ask the board about it"));
    sandbox
        .comes_to("the draft set aside reaches the sandbox", |drafts| {
            drafts.text(&set_aside.agent) == Some("Ask the board about it")
        })
        .await;
    let taken = core.call(Request::TakeDraft {
        agent: set_aside.agent.clone(),
    });
    assert_eq!(
        reply(&events, taken),
        Outcome::Draft {
            words: said("Ask the board about it"),
            refused: None
        }
    );
    assert_eq!(sandbox.0.lock().unwrap().over, Vec::<String>::new());
}
