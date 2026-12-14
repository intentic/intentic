//! The composer's own calls end to end against a fake platform and daemon: a draft kept and read back, a file copied
//! into the workspace for a message, and a first message on Auto, which asks the sandbox for its model before it goes.
//! One test per binary: the core is one per process.

use intentic_mobile::Core;
use intentic_mobile::bridge::{
    AgentMode, Config, Event, LinkState, Outcome, Request, SendOptions, SessionState,
};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";

fn sample(file: &str, schema: &str) -> Value {
    let samples: Value = serde_json::from_str(
        &std::fs::read_to_string(format!("src/wire/samples/{file}.json")).unwrap(),
    )
    .unwrap();
    samples[schema]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone()
}

/// Events until one matches, failing after ten seconds.
fn until(events: &Receiver<Event>, wanted: impl Fn(&Event) -> bool) -> Event {
    loop {
        let event = events
            .recv_timeout(Duration::from_secs(10))
            .expect("the event never came");
        if wanted(&event) {
            return event;
        }
    }
}

/// The outcome of call `id`.
fn reply(events: &Receiver<Event>, id: i32) -> Outcome {
    match until(
        events,
        |event| matches!(event, Event::Reply { id: got, .. } if *got == id),
    ) {
        Event::Reply { outcome, .. } => outcome,
        _ => unreachable!(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeps_drafts_attaches_files_and_sends_on_auto() {
    let server = MockServer::start().await;
    let base = server.uri();
    let mut sandboxes = sample("platform", "sandbox.list:output");
    let mut first = sandboxes["sandboxes"][0].clone();
    first["daemonUrl"] = json!(base);
    first["hosted"] = Value::Null;
    first["token"] = Value::Null;
    sandboxes["sandboxes"] = json!([first.clone()]);
    let mut session = sample("session", "DaemonSessionSchema");
    session["expiresAt"] = json!(4_102_444_800_000_i64);
    let roster = sample("agents", "AgentsListSchema");
    let stream = format!(
        "event: message\ndata: {}\n\n",
        json!({"kind": "heartbeat", "rev": roster["rev"]})
    );
    for (verb, route, answer) in [
        (
            "POST",
            "/api/auth/one-tap/callback",
            sample("auth", "unschemed:SignedIn"),
        ),
        ("GET", "/rpc/sandbox/list", sandboxes.clone()),
        (
            "POST",
            "/rpc/sandbox/identity-assertion",
            json!({"assertion": "ia1.proof", "expiresAt": "2100-01-01T00:00:00.000Z"}),
        ),
        ("POST", "/system/session", session.clone()),
        ("GET", "/agents", roster.clone()),
        ("POST", "/workspace/upload", json!({"ok": true})),
        (
            "POST",
            "/agent/route-chat",
            json!({"model": {"pick": {"provider": "claude", "model": "claude-opus-5-5", "effort": "high"}, "reason": "Deep work"}}),
        ),
        (
            "POST",
            "/agent",
            json!({"delivered": "started", "run": "r9"}),
        ),
    ] {
        let mut template = ResponseTemplate::new(200).set_body_json(answer);
        if route == "/api/auth/one-tap/callback" {
            template =
                template.insert_header("set-cookie", format!("{COOKIE}; Path=/; HttpOnly; Secure"));
        }
        Mock::given(method(verb))
            .and(path(route))
            .respond_with(template)
            .mount(&server)
            .await;
    }
    Mock::given(method("GET"))
        .and(path("/events"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(stream),
        )
        .mount(&server)
        .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-composer-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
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
    until(&events, |event| {
        matches!(
            event,
            Event::Session {
                state: SessionState::SignedOut
            }
        )
    });
    core.call(Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });
    until(&events, |event| {
        matches!(
            event,
            Event::Link {
                state: LinkState::Live,
                ..
            }
        )
    });

    // A draft, per conversation, kept until it is emptied.
    let kept = core.call(Request::KeepDraft {
        agent: Some("cnv_1".into()),
        text: "Half a thought".into(),
    });
    assert_eq!(reply(&events, kept), Outcome::Done);
    let read = core.call(Request::Draft {
        agent: Some("cnv_1".into()),
    });
    assert_eq!(
        reply(&events, read),
        Outcome::Draft {
            text: "Half a thought".into()
        }
    );
    let other = core.call(Request::Draft { agent: None });
    assert_eq!(
        reply(&events, other),
        Outcome::Draft {
            text: String::new()
        }
    );

    // A picked file goes up as it is, under a folder of its own in the attachments, named by its last segment.
    let picked = dir.join("shot.png");
    std::fs::write(&picked, b"\x89PNG bytes").unwrap();
    let upload = core.call(Request::Upload {
        file: picked.to_string_lossy().into_owned(),
        name: "../shot.png".into(),
    });
    let Outcome::Uploaded { path: uploaded } = reply(&events, upload) else {
        panic!("the upload failed")
    };
    assert!(uploaded.starts_with(".intentic/records/artifacts/attachments/"));
    assert!(uploaded.ends_with("/shot.png"));
    let requests = server.received_requests().await.unwrap();
    let put = requests
        .iter()
        .find(|request| request.url.path() == "/workspace/upload")
        .unwrap();
    assert_eq!(put.body, b"\x89PNG bytes");
    let query: Vec<(String, String)> = put.url.query_pairs().into_owned().collect();
    assert_eq!(
        query,
        [
            ("path".to_owned(), uploaded.clone()),
            ("offset".to_owned(), "0".to_owned())
        ]
    );

    // On Auto, the sandbox reads the first message and its pick is what the message goes on.
    let sent = core.call(Request::Send {
        agent: None,
        text: "Refactor the invoice export".into(),
        attachments: vec![uploaded.clone()],
        fork_of: None,
        options: SendOptions {
            auto: true,
            provider: Some("claude".into()),
            model: Some("claude-sonnet-5".into()),
            mode: Some(AgentMode::Plan),
            private: Some(true),
            ..SendOptions::default()
        },
    });
    assert!(matches!(
        reply(&events, sent),
        Outcome::Sent { queued: false, .. }
    ));
    let requests = server.received_requests().await.unwrap();
    let asked: Value = requests
        .iter()
        .find(|request| request.url.path() == "/agent/route-chat")
        .unwrap()
        .body_json()
        .unwrap();
    assert_eq!(
        asked,
        json!({"prompt": "Refactor the invoice export", "paths": [uploaded], "model": true, "planMode": true})
    );
    let message: Value = requests
        .iter()
        .find(|request| request.url.path() == "/agent")
        .unwrap()
        .body_json()
        .unwrap();
    assert_eq!(message["model"], "claude-opus-5-5");
    assert_eq!(message["effort"], "high");
    assert_eq!(message["autoPicked"], true);
    assert_eq!(message["permissionMode"], "plan");
    assert_eq!(message["private"], true);
    assert_eq!(message["attachments"], json!([uploaded]));
}
