//! What waits on a person, from the board and from outside any conversation (redesign area 2), against a fake platform
//! and two fake daemons: a question's ask read onto its board card from the head of its run, answered from the board
//! (the ask leaves at once), a plan read and landed in a sandbox that is not open, and a first message's conversation
//! standing on the board before the roster knows it. One test per binary: the core is one per process.

use intentic_mobile::Core;
use intentic_mobile::bridge::{
    BoardLane, CardAnswer, CardRowKind, Config, Event, Outcome, Request,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;
use wiremock::matchers::{body_partial_json, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";
const OTHER: &str = "sbx_other";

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

fn agent(id: &str, attention: Value) -> Value {
    let mut flags = json!({"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false});
    flags
        .as_object_mut()
        .unwrap()
        .extend(attention.as_object().unwrap().clone());
    json!({
        "id": id, "status": "awaiting", "provider": "claude", "harness": "native", "updatedAt": 1_760_870_461_000_i64,
        "run": "r1", "attention": flags,
    })
}

/// A `POST /agent/attach` answering `agent`'s run whose head is `rows`.
async fn run_head(server: &MockServer, agent: &str, rows: Value) {
    let head = json!({"kind": "attached", "run": "r1", "startedAt": 1, "seq": 1, "rows": rows});
    Mock::given(method("POST"))
        .and(path("/agent/attach"))
        .and(body_partial_json(json!({"conversationId": agent})))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(format!("event: message\ndata: {head}\n\n")),
        )
        .mount(server)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn answers_and_lands_from_the_board_in_any_sandbox() {
    let server = MockServer::start().await;
    let base = server.uri();
    let mut sandboxes = sample("platform", "sandbox.list:output");
    let mut open = sandboxes["sandboxes"][0].clone();
    open["daemonUrl"] = json!(base);
    open["hosted"] = Value::Null;
    open["token"] = Value::Null;
    let mut other = open.clone();
    other["id"] = json!(OTHER);
    other["name"] = json!("Other");
    sandboxes["sandboxes"] = json!([open.clone(), other]);
    let open = open["id"].as_str().unwrap().to_owned();
    let mut session = sample("session", "DaemonSessionSchema");
    session["expiresAt"] = json!(4_102_444_800_000_i64);
    let roster =
        json!({"agents": [agent("cnv_ask", json!({"question": true}))], "rev": 7, "held": []});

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
    Mock::given(method("GET"))
        .and(path("/agents"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&roster))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/events"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(format!(
                    "event: message\ndata: {}\n\n",
                    json!({"kind": "heartbeat", "rev": 7})
                )),
        )
        .mount(&server)
        .await;
    run_head(
        &server,
        "cnv_ask",
        json!([
            {"role": "user", "text": "Add soft deletes", "run": "r1"},
            {"role": "assistant", "text": "", "run": "r1", "question": {
                "requestId": "req_q", "status": "pending",
                "questions": [{
                    "question": "Restore payments too?", "header": "Restore", "multiSelect": false,
                    "options": [
                        {"label": "Yes (Recommended)", "description": "They come back with the invoice."},
                        {"label": "No", "description": "They stay deleted."},
                    ],
                }],
            }},
        ]),
    )
    .await;
    run_head(
        &server,
        "cnv_plan",
        json!([
            {"role": "user", "text": "Plan soft deletes", "run": "r1"},
            {"role": "assistant", "text": "", "run": "r1", "plan": {
                "requestId": "req_plan", "status": "pending",
                "text": "1. Add `deleted_at`.\n2. Filter it everywhere.\n3. Add a restore endpoint.\n4. Test it.",
            }},
        ]),
    )
    .await;
    Mock::given(method("POST"))
        .and(path("/agent/reply"))
        .and(body_partial_json(json!({"requestId": "req_q"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/agents/cnv_plan/land"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"landed": true, "changed": true})),
        )
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/agent"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"delivered": "started", "run": "r9"})),
        )
        .mount(&server)
        .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-asks-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    let config = Config {
        api_url: base.clone(),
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
    core.call(Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });

    // The question waiting in the run's head comes onto its card, short enough to answer there.
    let Event::Board { cards, .. } = until(
        &events,
        |event| matches!(event, Event::Board { cards, .. } if cards.iter().any(|card| card.ask.is_some())),
    ) else {
        unreachable!()
    };
    let ask = cards[0].ask.clone().unwrap();
    assert_eq!(ask.kind, CardRowKind::Question);
    assert_eq!(ask.request_id, "req_q");
    assert_eq!(ask.title, "Restore payments too?");
    assert!(ask.inline);
    assert_eq!(ask.options[0].label, "Yes (Recommended)");
    assert_eq!(ask.options[0].shown.as_deref(), Some("Yes"));
    assert_eq!(ask.options[0].recommended, Some(true));
    assert_eq!(ask.options[1].recommended, Some(false));

    // Answered from the board, naming the sandbox: the ask leaves the card before the daemon has said anything.
    let answered = core.call(Request::Answer {
        answer: CardAnswer::Question {
            request_id: "req_q".into(),
            answers: HashMap::from([(
                "Restore payments too?".into(),
                vec!["Yes (Recommended)".into()],
            )]),
            cancelled: false,
            secrets: None,
        },
        sandbox: Some(open.clone()),
    });
    until(
        &events,
        |event| matches!(event, Event::Board { cards, .. } if cards.iter().any(|card| card.id == "cnv_ask" && card.ask.is_none())),
    );
    until(
        &events,
        |event| matches!(event, Event::Reply { id, outcome: Outcome::Done } if *id == answered),
    );

    // A sandbox that is not open: its session minted on the way, the plan read from the head of the run.
    let asked = core.call(Request::PendingAsks {
        sandbox: Some(OTHER.into()),
        agent: "cnv_plan".into(),
    });
    let Event::Reply {
        outcome: Outcome::Asks { asks, .. },
        ..
    } = until(
        &events,
        |event| matches!(event, Event::Reply { id, .. } if *id == asked),
    )
    else {
        panic!("the asks did not come")
    };
    assert_eq!(asks.len(), 1);
    assert_eq!(asks[0].card.kind, CardRowKind::Plan);
    assert_eq!(asks[0].card.request_id, "req_plan");
    assert_eq!(asks[0].index, 1);

    let landed = core.call(Request::Land {
        agent: "cnv_plan".into(),
        sandbox: Some(OTHER.into()),
    });
    let Event::Reply { outcome, .. } = until(
        &events,
        |event| matches!(event, Event::Reply { id, .. } if *id == landed),
    ) else {
        unreachable!()
    };
    assert_eq!(outcome, Outcome::Done);

    // A first message: its conversation stands at the top of Active at once, titled from what it asks.
    core.call(Request::Send {
        agent: None,
        text: "Hey, can you add Stripe checkout to the pricing page? Annual plans get 20% off."
            .into(),
        attachments: Vec::new(),
        fork_of: None,
        options: Default::default(),
    });
    let Event::Board { cards, .. } = until(
        &events,
        |event| matches!(event, Event::Board { cards, .. } if cards.iter().any(|card| card.started_here.is_some())),
    ) else {
        unreachable!()
    };
    let started = &cards[0];
    assert!(started.started_here.is_some());
    assert_eq!(started.lane, BoardLane::Active);
    assert_eq!(
        started.title.as_deref(),
        Some("Add Stripe checkout to the pricing page?")
    );
    assert!(started.working);
}
