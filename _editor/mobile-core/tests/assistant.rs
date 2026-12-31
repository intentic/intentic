//! Somebody given their assistant and nothing else, against a fake platform and daemon: the sandbox's own word for it
//! reaches the app with the conversation's id, before and after the first message opens that conversation; it is kept,
//! so a start with no network says it too; it follows the access when that changes; and a sandbox they are taken out
//! of gives way to the next they have. One test per binary: the core is one per process, so the cold start is this
//! binary run again.

use intentic_mobile::Core;
use intentic_mobile::bridge::{
    Config, Event, LinkState, Outcome, Request, RowChange, SandboxAccess, SandboxRow, SessionState,
};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use wiremock::matchers::{body_partial_json, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";
const HOME: &str = "home-1k2x9qf0c81d4e";
const SHARED: &str = "sbx_shared";
const OWN: &str = "sbx_own";
/// Set for the second run of this binary: where the first kept its store.
const COLD: &str = "INTENTIC_ASSISTANT_COLD_START";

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

fn until(events: &Receiver<Event>, wanted: impl Fn(&Event) -> bool) -> Event {
    let mut seen = Vec::new();
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        let left = end.saturating_duration_since(Instant::now());
        let Ok(event) = events.recv_timeout(left) else {
            panic!("the event never came; there came {seen:#?}");
        };
        if wanted(&event) {
            return event;
        }
        seen.push(event);
    }
}

/// `sandbox`'s row, once one says `access`.
fn access_said(events: &Receiver<Event>, sandbox: &str, access: &SandboxAccess) -> SandboxRow {
    let row = |event: &Event| match event {
        Event::Sandboxes { sandboxes, .. } => sandboxes
            .iter()
            .find(|row| row.id == sandbox && row.access.as_ref() == Some(access))
            .cloned(),
        _ => None,
    };
    row(&until(events, |event| row(event).is_some())).unwrap()
}

/// As the samples say it: what it does lands by itself, and once opened waits for a maintainer.
fn assistant(opened: bool) -> SandboxAccess {
    SandboxAccess::Assistant {
        conversation: HOME.into(),
        opened,
        lands: Some(!opened),
    }
}

fn start(dir: &Path, api_url: String) -> (&'static Core, Receiver<Event>) {
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    let config = Config {
        api_url,
        web_url: "https://app.test".into(),
        passkey_origin: None,
        secret_key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".into(),
    };
    let core = Core::start(dir, config, move |event| {
        if let Ok(sender) = sender.lock() {
            let _ = sender.send(event);
        }
    })
    .unwrap();
    (core, events)
}

async fn get(server: &MockServer, at: &str, body: &Value) {
    Mock::given(method("GET"))
        .and(path(at))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

/// The platform, and one daemon for both sandboxes: `person` is what it says the reader may do.
async fn serve(server: &MockServer, listed: &[&str], person: &Value, home: &Value, agents: &Value) {
    server.reset().await;
    let mut sandboxes = sample("platform", "sandbox.list:output");
    let rows: Vec<Value> = listed
        .iter()
        .map(|id| {
            let mut row = sandboxes["sandboxes"][0].clone();
            row["id"] = json!(id);
            row["name"] = json!(id);
            row["daemonUrl"] = json!(server.uri());
            row["hosted"] = Value::Null;
            row["token"] = Value::Null;
            row["role"] = if *id == SHARED {
                person["tier"].clone()
            } else {
                json!("owner")
            };
            row["tier"] = row["role"].clone();
            row
        })
        .collect();
    sandboxes["sandboxes"] = json!(rows);
    let mut session = sample("session", "DaemonSessionSchema");
    session["expiresAt"] = json!(4_102_444_800_000_i64); // 2100: never renewed during the test
    Mock::given(method("POST"))
        .and(path("/api/auth/one-tap/callback"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("set-cookie", format!("{COOKIE}; Path=/; HttpOnly; Secure"))
                .set_body_json(sample("auth", "unschemed:SignedIn")),
        )
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/sandbox/identity-assertion"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"assertion": "ia1.proof", "expiresAt": "2100-01-01T00:00:00.000Z"}),
        ))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path("/system/session"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&session))
        .mount(server)
        .await;
    get(server, "/rpc/sandbox/list", &sandboxes).await;
    get(
        server,
        "/api/identity",
        &json!({"identity": "db_1", "since": "2026-10-02T08:00:00.000Z"}),
    )
    .await;
    get(server, "/members/self", person).await;
    get(server, "/agents/home", home).await;
    get(
        server,
        "/agents",
        &json!({"agents": agents, "rev": 1, "held": []}),
    )
    .await;
    // One heartbeat, then the stream ends, so the link comes back within a second or so, as it does when the daemon
    // cuts a person's streams over a change of access.
    Mock::given(method("GET"))
        .and(path("/events"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string("event: message\ndata: {\"kind\":\"heartbeat\",\"rev\":1}\n\n"),
        )
        .mount(server)
        .await;
}

/// The start after: no network at all, and the right shell from the first word.
fn cold_start(dir: &Path) {
    let (_core, events) = start(dir, "http://127.0.0.1:9".into());
    let said = until(&events, |event| matches!(event, Event::Sandboxes { .. }));
    let Event::Sandboxes {
        sandboxes, open, ..
    } = said
    else {
        unreachable!()
    };
    assert_eq!(open.as_deref(), Some(SHARED));
    let access = |id: &str| {
        let row = sandboxes.iter().find(|row| row.id == id).unwrap();
        row.access.clone()
    };
    assert_eq!(access(SHARED), Some(assistant(true)));
    assert_eq!(access(OWN), None, "the owner's own is never in question");
    // Whoever's it is: the phone's own screen finds the sandbox it is paired with by this.
    assert!(
        sandboxes
            .iter()
            .all(|row| row.host.as_deref() == Some("127.0.0.1"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_assistant_is_all_they_have_and_the_app_is_told() {
    if let Ok(dir) = std::env::var(COLD) {
        return cold_start(Path::new(&dir));
    }
    let dir =
        std::env::temp_dir().join(format!("intentic-mobile-assistant-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let server = MockServer::start().await;
    let members = samples("members");
    let person = &members["MemberSelfSchema"]["their assistant and nothing else"];
    let unopened = &members["HomeConversationSchema"]["nobody has spoken yet"];
    let opened = &members["HomeConversationSchema"]["opened, its turn running"];
    // Their own comes first in the list, and is not the one they used last.
    serve(&server, &[OWN, SHARED], person, unopened, &json!([])).await;
    let used = json!({"values": {"ui-recent-sandboxes": format!("sbx_gone.{SHARED}.{OWN}")}});
    get(&server, "/rpc/me/preferences", &used).await;
    let (core, events) = start(&dir, server.uri());
    until(&events, |event| {
        matches!(
            event,
            Event::Session {
                state: SessionState::SignedOut
            }
        )
    });

    // Signed in: the sandbox itself says this is all they have there, and where.
    core.call(Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });
    let row = access_said(&events, SHARED, &assistant(false));
    assert_eq!(row.role, "guest");

    // Nothing said yet: the daemon holds no such conversation, and the app is told it is empty rather than waiting.
    core.call(Request::OpenConversation { agent: HOME.into() });
    until(
        &events,
        |event| matches!(event, Event::Rows { agent, count: 0, .. } if agent == HOME),
    );

    // The first message opens it, which the daemon allows only as a copy of its own.
    Mock::given(method("POST"))
        .and(path("/agent"))
        .and(body_partial_json(
            json!({"conversationId": HOME, "isolated": true, "prompt": "Hello"}),
        ))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"delivered": "started", "run": "r1"})),
        )
        .expect(1)
        .mount(&server)
        .await;
    let sent = core.call(Request::Send {
        agent: Some(HOME.into()),
        text: "Hello".into(),
        attachments: Vec::new(),
        fork_of: None,
        options: Default::default(),
    });
    until(
        &events,
        |event| matches!(event, Event::Reply { id, outcome: Outcome::Sent { queued: false, .. } } if *id == sent),
    );
    // The daemon puts the message's own id on its row.
    let asked = server.received_requests().await.unwrap();
    let said = asked.iter().find(|asked| asked.url.path() == "/agent");
    let message: Value = said.unwrap().body_json().unwrap();
    let page = json!({
        "messages": [
            {"role": "user", "text": "Hello", "messageId": message["messageId"], "run": "r1"},
            {"role": "assistant", "text": "Hello. What can I do?", "run": "r1"},
        ],
        "from": 0,
        "more": false,
    });
    get(&server, &format!("/agents/{HOME}/transcript"), &page).await;
    until(
        &events,
        |event| matches!(event, Event::Rows { agent, count: 2, .. } if agent == HOME),
    );

    // The app's screen made again (a new look, a rotation) asks for the conversation it still has: the rows once more.
    core.call(Request::OpenConversation { agent: HOME.into() });
    until(
        &events,
        |event| matches!(event, Event::Rows { agent, count: 2, change: RowChange::Reset, .. } if agent == HOME),
    );
    server.verify().await;

    // Once its card is on the roster the row says so, and it is what the next start says with no network.
    serve(
        &server,
        &[SHARED, OWN],
        person,
        opened,
        &json!([opened["agent"]]),
    )
    .await;
    access_said(&events, SHARED, &assistant(true));
    let again = std::process::Command::new(std::env::current_exe().unwrap())
        .arg("--nocapture")
        .env(COLD, &dir)
        .output()
        .unwrap();
    assert!(
        again.status.success(),
        "{}{}",
        String::from_utf8_lossy(&again.stdout),
        String::from_utf8_lossy(&again.stderr)
    );

    // Given the rest of the sandbox: their role follows, and so does the shell.
    let writer = &members["MemberSelfSchema"]["a writer in two folders"];
    serve(&server, &[SHARED, OWN], writer, opened, &json!([])).await;
    access_said(&events, SHARED, &SandboxAccess::Full);
    until(
        &events,
        |event| matches!(event, Event::Sandboxes { sandboxes, .. } if sandboxes.iter().any(|row| row.id == SHARED && row.role == "writer")),
    );

    // And taken out of it: the daemon knows them and lets them in no more, the platform lists it no more, and the app
    // goes on to the sandbox they still have.
    serve(&server, &[OWN], writer, opened, &json!([])).await;
    Mock::given(method("GET"))
        .and(path("/events"))
        .respond_with(
            ResponseTemplate::new(403)
                .set_body_json(json!({"error": "not a member of this sandbox"})),
        )
        .with_priority(1)
        .up_to_n_times(1)
        .mount(&server)
        .await;
    until(
        &events,
        |event| matches!(event, Event::Link { sandbox, state: LinkState::Refused { .. } } if sandbox == SHARED),
    );
    until(
        &events,
        |event| matches!(event, Event::Sandboxes { sandboxes, open, .. } if open.as_deref() == Some(OWN) && sandboxes.len() == 1),
    );
    until(
        &events,
        |event| matches!(event, Event::Link { sandbox, state: LinkState::Live } if sandbox == OWN),
    );
    let _ = std::fs::remove_dir_all(&dir);
}
