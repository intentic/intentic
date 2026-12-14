//! Sandboxes an owner bound with Google open for that person's Google proof, not the platform's identity assertion
//! (which such a daemon refuses with `email-sign-in-off`). Against a fake platform and two daemons: the token the
//! sign-in used opens the first sandbox with no assertion asked for, and once a daemon refuses it, the core asks the
//! app for a fresh one, once, and connects with that. One test per binary: the core is one per process.

use base64::Engine;
use intentic_mobile::Core;
use intentic_mobile::bridge::{Config, Event, LinkState, Request, SessionState};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use wiremock::matchers::{header, method, path};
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

/// Events until one matches, failing after five seconds.
fn until(events: &Receiver<Event>, wanted: impl Fn(&Event) -> bool) -> Event {
    loop {
        let event = events
            .recv_timeout(Duration::from_secs(5))
            .expect("the event never came");
        if wanted(&event) {
            return event;
        }
    }
}

/// A Google ID token as Google shapes one, for `email`, good for the next hour; `nonce` tells two apart.
fn google_token(email: &str, nonce: &str) -> String {
    let encode = |bytes: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let exp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 3600;
    let claims =
        json!({"iss": "https://accounts.google.com", "email": email, "exp": exp, "nonce": nonce});
    format!(
        "{}.{}.signature",
        encode(br#"{"alg":"RS256","typ":"JWT"}"#),
        encode(claims.to_string().as_bytes())
    )
}

/// A daemon that knows nobody yet: its roster and an `/events` stream that ends at once.
async fn daemon(roster: &Value, session: &Value) -> MockServer {
    let server = MockServer::start().await;
    let bearer = format!("Bearer {}", session["token"].as_str().unwrap());
    Mock::given(method("GET"))
        .and(path("/agents"))
        .and(header("authorization", bearer.as_str()))
        .respond_with(ResponseTemplate::new(200).set_body_json(roster))
        .mount(&server)
        .await;
    let stream = format!(
        "event: message\ndata: {}\n\n",
        json!({"kind": "heartbeat", "rev": roster["rev"]})
    );
    Mock::given(method("GET"))
        .and(path("/events"))
        .and(header("authorization", bearer.as_str()))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(stream),
        )
        .mount(&server)
        .await;
    server
}

async fn answers_session(server: &MockServer, bearer: &str, status: u16, body: Value) {
    Mock::given(method("POST"))
        .and(path("/system/session"))
        .and(header("authorization", format!("Bearer {bearer}").as_str()))
        .respond_with(ResponseTemplate::new(status).set_body_json(body))
        .mount(server)
        .await;
}

fn live_on(sandbox: &str) -> impl Fn(&Event) -> bool + '_ {
    move |event| matches!(event, Event::Link { sandbox: of, state: LinkState::Live } if of == sandbox)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn opens_google_bound_sandboxes_with_the_persons_google_token() {
    let email = sample("auth", "unschemed:SignedIn")["user"]["email"]
        .as_str()
        .unwrap()
        .to_owned();
    let first_token = google_token(&email, "first");
    let fresh_token = google_token(&email, "fresh");
    let mut session = sample("session", "DaemonSessionSchema");
    session["expiresAt"] = json!(4_102_444_800_000_i64); // 2100: never renewed during the test
    let roster = sample("agents", "AgentsListSchema");

    // The first daemon takes the sign-in's own token.
    let bound = daemon(&roster, &session).await;
    answers_session(&bound, &first_token, 200, session.clone()).await;
    // The second refuses that token as dead, refuses the assertion as Google's to answer, and takes a fresh token.
    let rebound = daemon(&roster, &session).await;
    answers_session(
        &rebound,
        &first_token,
        401,
        json!({"error": "unauthorized"}),
    )
    .await;
    answers_session(
        &rebound,
        "ia1.proof",
        403,
        json!({"error": "forbidden", "reason": "email-sign-in-off"}),
    )
    .await;
    answers_session(&rebound, &fresh_token, 200, session.clone()).await;

    let platform = MockServer::start().await;
    let row = sample("platform", "sandbox.list:output")["sandboxes"][0].clone();
    let listed = [("sbx_bound", &bound), ("sbx_rebound", &rebound)].map(|(id, daemon)| {
        let mut row = row.clone();
        row["id"] = json!(id);
        row["name"] = json!(id);
        row["daemonUrl"] = json!(daemon.uri());
        row["hosted"] = Value::Null;
        row["token"] = Value::Null;
        row
    });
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
        .and(header("cookie", COOKIE))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"sandboxes": listed})))
        .mount(&platform)
        .await;
    // Asked for once: by the second sandbox, after its daemon refused the first token. Never by the first.
    Mock::given(method("POST"))
        .and(path("/rpc/sandbox/identity-assertion"))
        .and(header("cookie", COOKIE))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"assertion": "ia1.proof", "expiresAt": "2100-01-01T00:00:00.000Z"}),
        ))
        .expect(1)
        .mount(&platform)
        .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-google-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    let config = Config {
        api_url: platform.uri(),
        web_url: "https://app.test".into(),
        passkey_origin: None,
        secret_key: base64::engine::general_purpose::STANDARD.encode([7u8; 32]),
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
        id_token: first_token.clone(),
    });
    until(&events, live_on("sbx_bound"));

    core.call(Request::OpenSandbox {
        sandbox: "sbx_rebound".into(),
    });
    until(&events, |event| matches!(event, Event::GoogleTokenWanted));
    core.call(Request::GoogleToken {
        id_token: Some(fresh_token.clone()),
    });
    until(&events, live_on("sbx_rebound"));

    core.call(Request::SignOut);
    until(&events, |event| {
        matches!(
            event,
            Event::Session {
                state: SessionState::SignedOut
            }
        )
    });
    let _ = std::fs::remove_dir_all(&dir);
}
