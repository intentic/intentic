//! The model picker's read end to end against a fake daemon: signed in with the sandbox open, `Models` asks for the
//! providers, then every catalog and account list at once, and a provider that refuses or fails still lists.
//! One test per binary: the core is one per process.

use base64::Engine;
use intentic_mobile::Core;
use intentic_mobile::bridge::{AccountStanding, Config, Event, LinkState, Outcome, Request};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;
use wiremock::matchers::{header, method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";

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

async fn answers(server: &MockServer, route: &str, bearer: &str, status: u16, body: Value) {
    Mock::given(method("GET"))
        .and(path(route))
        .and(header("authorization", bearer))
        .respond_with(ResponseTemplate::new(status).set_body_json(body))
        .mount(server)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lists_the_models_with_what_each_provider_let_be_read() {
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

    Mock::given(method("POST"))
        .and(path("/api/auth/one-tap/callback"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("set-cookie", format!("{COOKIE}; Path=/; HttpOnly; Secure"))
                .set_body_json(sample("auth", "unschemed:SignedIn")),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/rpc/sandbox/list"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&sandboxes))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/sandbox/identity-assertion"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"assertion": "ia1.proof", "expiresAt": "2100-01-01T00:00:00.000Z"}),
        ))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/system/session"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&session))
        .mount(&server)
        .await;
    let bearer = format!("Bearer {}", session["token"].as_str().unwrap());
    let bearer = bearer.as_str();
    answers(&server, "/agents", bearer, 200, roster.clone()).await;
    Mock::given(method("GET"))
        .and(path("/events"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(format!(
                    "event: message\ndata: {}\n\nevent: message\ndata: {}\n\n",
                    samples("events")["SystemEventSchema"]["what claude's accounts have left"],
                    json!({"kind": "heartbeat", "rev": roster["rev"]})
                )),
        )
        .mount(&server)
        .await;

    // The picker's reads. Claude answers whole; Grok's accounts refuse this reader; the Anthropic key's catalog
    // fails; every other native provider is a 404 (wiremock's answer to what nothing mounts).
    let providers = samples("providers");
    let listing =
        providers["RunnableProvidersSchema"]["two sign-ins, a key, a local model and an agent"]
            .clone();
    answers(&server, "/providers", bearer, 200, listing).await;
    let claude = providers["ModelsSchema"]["claude's catalog"].clone();
    answers(&server, "/providers/claude/models", bearer, 200, claude).await;
    let accounts = providers["OauthAccountListSchema"]["two accounts, one spent"].clone();
    answers(&server, "/accounts/claude", bearer, 200, accounts).await;
    let forbidden =
        json!({"defined": false, "code": "FORBIDDEN", "status": 403, "message": "Forbidden"});
    answers(&server, "/accounts/grok", bearer, 403, forbidden).await;
    let local = providers["ModelsSchema"]["a local model's endpoint"].clone();
    answers(&server, "/endpoints/qwen-local/models", bearer, 200, local).await;
    answers(
        &server,
        "/endpoints/anthropic/models",
        bearer,
        500,
        json!({}),
    )
    .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-pickers-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    let config = Config {
        api_url: base.clone(),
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

    // What the accounts have left comes on the stream, unasked.
    let Event::Usage { providers, .. } = until(
        &events,
        |event| matches!(event, Event::Usage { providers, .. } if !providers.is_empty()),
    ) else {
        unreachable!()
    };
    assert_eq!(
        (providers[0].label.as_str(), providers[0].next.as_deref()),
        ("Claude Code", Some("claude-ada"))
    );
    let standing: Vec<AccountStanding> = providers[0]
        .accounts
        .iter()
        .map(|account| account.state)
        .collect();
    assert_eq!(
        standing,
        [
            AccountStanding::Ready,
            AccountStanding::SignIn,
            AccountStanding::Spent,
            AccountStanding::Unknown
        ]
    );
    let ada = &providers[0].accounts[0];
    assert_eq!(ada.limits.len(), 2);
    assert_eq!(
        (ada.limits[0].id.as_str(), ada.limits[0].seconds),
        ("plan:7d", Some(604_800))
    );

    let asked = core.call(Request::Models);
    let Event::Reply { outcome, .. } = until(
        &events,
        |event| matches!(event, Event::Reply { id, .. } if *id == asked),
    ) else {
        unreachable!()
    };
    let Outcome::Models { providers } = outcome else {
        panic!("not a model list: {outcome:?}");
    };
    let ids: Vec<&str> = providers
        .iter()
        .map(|provider| provider.id.as_str())
        .collect();
    assert_eq!(
        ids,
        [
            "claude",
            "codex",
            "grok",
            "kimi",
            "gemini",
            "cursor",
            "devin",
            "meta",
            "zai",
            "endpoint/anthropic",
            "endpoint/qwen-local",
            "goose",
        ]
    );
    let claude = &providers[0];
    assert!(claude.runnable);
    assert_eq!(claude.models.len(), 2);
    assert_eq!(claude.accounts.len(), 2);
    assert_eq!(claude.accounts[0].used, Some(0.715));
    let grok = &providers[2];
    assert!(grok.runnable && grok.accounts.is_empty() && grok.models.is_empty());
    assert!(!providers[1].runnable);
    let key = &providers[9];
    assert_eq!(key.label, "Anthropic API key");
    assert!(key.models.is_empty());
    assert_eq!(providers[10].models.len(), 2);
    assert_eq!(providers[10].default_model.as_deref(), Some("qwen3-32b"));

    // Where a message naming no account would go, asked of the daemon for the model it goes to.
    Mock::given(method("GET"))
        .and(path("/usage/placement"))
        .and(query_param("provider", "claude"))
        .and(query_param("model", "claude-opus-5-5"))
        .and(header("authorization", bearer))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(
                &samples("providers")["PlacementSchema"]["the one with the most room"],
            ),
        )
        .mount(&server)
        .await;
    let asked = core.call(Request::PlacedOn {
        provider: "claude".into(),
        model: Some("claude-opus-5-5".into()),
    });
    let Event::Reply { outcome, .. } = until(
        &events,
        |event| matches!(event, Event::Reply { id, .. } if *id == asked),
    ) else {
        unreachable!()
    };
    assert_eq!(
        outcome,
        Outcome::PlacedOn {
            account: Some("claude-ada".into())
        }
    );

    // How it lands work nobody answered for: no answer until it says one, never "held".
    let defaults = || {
        let asked = core.call(Request::SessionDefaults);
        let Event::Reply { outcome, .. } = until(
            &events,
            |event| matches!(event, Event::Reply { id, .. } if *id == asked),
        ) else {
            unreachable!()
        };
        outcome
    };
    assert_eq!(
        defaults(),
        Outcome::SessionDefaults {
            lands_by_default: None,
            proceeds_by_default: false,
            hands_off: false
        }
    );
    let settings = samples("sessions")["unschemed:SettingsRules"]["lands, run hands-off"].clone();
    answers(&server, "/settings", bearer, 200, settings).await;
    assert_eq!(
        defaults(),
        Outcome::SessionDefaults {
            lands_by_default: Some(true),
            proceeds_by_default: false,
            hands_off: true
        }
    );
}
