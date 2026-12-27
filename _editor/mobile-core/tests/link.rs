//! The open sandbox's link against a fake platform and two daemons: the wait between attempts starts again from a second
//! once the link was live, and a sandbox asleep on its owner's own computer is woken through the platform and dialled
//! every second until it answers, on the presence roster once it does. One test per binary: the core is one per process.

use intentic_mobile::Core;
use intentic_mobile::bridge::{Config, Event, LinkState, SessionState};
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

/// `sandbox`'s link states, in order, until one matches, failing after `patience`.
fn link_until(
    events: &Receiver<Event>,
    sandbox: &str,
    patience: Duration,
    wanted: impl Fn(&LinkState) -> bool,
) -> Vec<LinkState> {
    let mut seen = Vec::new();
    loop {
        let event = events
            .recv_timeout(patience)
            .unwrap_or_else(|_| panic!("{sandbox} never got there; it went {seen:?}"));
        if let Event::Link { sandbox: of, state } = event
            && of == sandbox
        {
            let done = wanted(&state);
            seen.push(state);
            if done {
                return seen;
            }
        }
    }
}

/// A daemon that is down: the edge's answer for a sandbox it holds no tunnel for.
async fn asleep(daemon: &MockServer) {
    daemon.reset().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(
            ResponseTemplate::new(502)
                .insert_header("x-intentic-edge", "no-tunnel")
                .set_body_string("sandbox-3f9c2a7d1e04 is not connected right now."),
        )
        .mount(daemon)
        .await;
}

/// A daemon that is up: its health, a session for the assertion, the roster, and an `/events` stream of one heartbeat,
/// which then ends.
async fn awake(daemon: &MockServer) {
    let mut session = sample("session", "DaemonSessionSchema");
    session["expiresAt"] = json!(4_102_444_800_000_i64);
    let roster = sample("agents", "AgentsListSchema");
    let stream = format!(
        "event: message\ndata: {}\n\n",
        json!({"kind": "heartbeat", "rev": roster["rev"]})
    );
    daemon.reset().await;
    Mock::given(method("GET"))
        .and(path("/health"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true, "asleep": true})))
        .mount(daemon)
        .await;
    Mock::given(method("POST"))
        .and(path("/system/session"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&session))
        .mount(daemon)
        .await;
    Mock::given(method("GET"))
        .and(path("/agents"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&roster))
        .mount(daemon)
        .await;
    Mock::given(method("GET"))
        .and(path("/events"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(stream),
        )
        .mount(daemon)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_link_comes_back_quickly_and_wakes_a_sandbox_asleep_on_a_computer() {
    let platform = MockServer::start().await;
    let first = MockServer::start().await;
    let second = MockServer::start().await;
    let template = sample("platform", "sandbox.list:output")["sandboxes"][0].clone();
    let row = |id: &str, daemon: &MockServer| {
        let mut row = template.clone();
        row["id"] = json!(id);
        row["daemonUrl"] = json!(daemon.uri());
        row["hosted"] = Value::Null;
        row["token"] = Value::Null;
        row
    };
    let list = json!({"sandboxes": [row("sbx_first", &first), row("sbx_asleep", &second)]});

    Mock::given(method("POST"))
        .and(path("/api/auth/one-tap/callback"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("set-cookie", format!("{COOKIE}; Path=/; HttpOnly; Secure"))
                .set_body_json(sample("auth", "unschemed:SignedIn")),
        )
        .mount(&platform)
        .await;
    Mock::given(method("GET"))
        .and(path("/rpc/sandbox/list"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&list))
        .mount(&platform)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/sandbox/identity-assertion"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"assertion": "ia1.proof", "expiresAt": "2100-01-01T00:00:00.000Z"}),
        ))
        .mount(&platform)
        .await;
    // The platform refuses to wake the first, and once that one is back and drops again takes the ask and says it never
    // slept: its link walks the ladder both times. The second it finds asleep.
    Mock::given(method("POST"))
        .and(path("/rpc/sandbox/wake"))
        .and(wiremock::matchers::body_json(json!({"sandboxId": "sbx_first"})))
        .respond_with(ResponseTemplate::new(404).set_body_json(
            json!({"defined": false, "code": "NOT_FOUND", "status": 404, "message": "sandbox not found"}),
        ))
        .up_to_n_times(1)
        .mount(&platform)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/sandbox/wake"))
        .and(wiremock::matchers::body_json(
            json!({"sandboxId": "sbx_first"}),
        ))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"ok": true, "asleep": false})),
        )
        .mount(&platform)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/sandbox/wake"))
        .and(wiremock::matchers::body_json(
            json!({"sandboxId": "sbx_asleep"}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
        .mount(&platform)
        .await;
    asleep(&first).await;
    asleep(&second).await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-link-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    let config = Config {
        api_url: platform.uri(),
        web_url: "https://app.test".into(),
        passkey_origin: None,
        secret_key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=".into(),
    };
    let core = Core::start(&dir, config, move |event| {
        if let Ok(sender) = sender.lock() {
            let _ = sender.send(event);
        }
    })
    .unwrap();
    loop {
        let event = events.recv_timeout(Duration::from_secs(5)).unwrap();
        if matches!(
            event,
            Event::Session {
                state: SessionState::SignedOut
            }
        ) {
            break;
        }
    }
    core.call(intentic_mobile::bridge::Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });

    // Down, with no wake to wait for: the ladder, 1 s then 2 s.
    let retries = |seen: &[LinkState]| -> Vec<u32> {
        seen.iter()
            .filter_map(|state| match state {
                LinkState::Reconnecting { retry_in_ms } => Some(*retry_in_ms),
                _ => None,
            })
            .collect()
    };
    let wait = Duration::from_secs(8);
    let seen = link_until(&events, "sbx_first", wait, |state| {
        matches!(state, LinkState::Reconnecting { retry_in_ms: 2000 })
    });
    assert_eq!(retries(&seen), [1000, 2000], "{seen:?}");
    assert!(!seen.contains(&LinkState::Waking), "{seen:?}");

    // Up: live, and once its stream ends the wait starts again from a second rather than climbing on from 4 s.
    awake(&first).await;
    link_until(&events, "sbx_first", wait, |state| {
        *state == LinkState::Live
    });
    let seen = link_until(&events, "sbx_first", wait, |state| {
        matches!(state, LinkState::Reconnecting { .. })
    });
    assert_eq!(retries(&seen), [1000], "{seen:?}");
    assert!(!seen.contains(&LinkState::Waking), "{seen:?}");

    // Asleep on its owner's computer, which the platform wakes through the computer's keeper: the link says so, asks,
    // and dials every second until the daemon answers.
    core.call(intentic_mobile::bridge::Request::OpenSandbox {
        sandbox: "sbx_asleep".into(),
    });
    let seen = link_until(&events, "sbx_asleep", wait, |state| {
        *state == LinkState::Waking
    });
    assert!(
        retries(&seen).is_empty(),
        "no ladder once the wake was taken: {seen:?}"
    );
    let woken = platform
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|request| {
            request.url.path() == "/rpc/sandbox/wake"
                && serde_json::from_slice::<Value>(&request.body).ok()
                    == Some(json!({"sandboxId": "sbx_asleep"}))
        })
        .count();
    assert_eq!(woken, 1);
    // While it sleeps the link asks only its health, every second, and mints no session: dialling it whole every second
    // would mint about five in these five seconds. Push and the waiting reads may mint one now and then.
    let asked = |path: &'static str| {
        let second = &second;
        async move {
            second
                .received_requests()
                .await
                .unwrap()
                .iter()
                .filter(|request| request.url.path() == path)
                .count()
        }
    };
    let (minted, health) = (asked("/system/session").await, asked("/health").await);
    tokio::time::sleep(Duration::from_secs(5)).await;
    let minted = asked("/system/session").await - minted;
    let health = asked("/health").await - health;
    assert!(minted < 3, "{minted} sessions minted while it slept");
    assert!(health >= 3, "its health asked only {health} times in 5 s");

    awake(&second).await;
    let seen = link_until(&events, "sbx_asleep", Duration::from_secs(3), |state| {
        *state == LinkState::Live
    });
    assert!(retries(&seen).is_empty(), "{seen:?}");
    // Live is said as the roster lands, just before the stream is asked for.
    let mut events_query = None;
    for _ in 0..40 {
        events_query = second
            .received_requests()
            .await
            .unwrap()
            .into_iter()
            .find(|request| request.url.path() == "/events");
        if events_query.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let events_query = events_query.expect("the link never opened its stream");
    let client = events_query
        .url
        .query_pairs()
        .find(|(name, _)| name == "clientId")
        .map(|(_, value)| value.into_owned());
    assert!(
        client.is_some_and(|id| id.len() == 36),
        "on the presence roster: {}",
        events_query.url
    );
}
