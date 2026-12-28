//! What a notification reads and does in a sandbox that is not open (redesign area 7), against a fake platform and a
//! fake daemon: one agent's card read fresh (its work kept separate), an agent the daemon no longer has, a Reply said to an agent
//! as a message, a ringing call declined, and an answer to an ask already answered elsewhere, which the daemon refuses as `NOT_FOUND`. One test
//! per binary: the core is one per process.

use base64::Engine;
use intentic_mobile::Core;
use intentic_mobile::bridge::{CardAnswer, Config, Event, Outcome, PermissionDecision, Request};
use serde_json::{Value, json};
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

/// The reply to call `id`, failing after five seconds.
fn reply(events: &Receiver<Event>, id: i32) -> Outcome {
    loop {
        let event = events
            .recv_timeout(Duration::from_secs(5))
            .expect("the reply never came");
        if let Event::Reply { id: got, outcome } = event
            && got == id
        {
            return outcome;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_notification_reads_its_card_replies_and_meets_an_answered_ask() {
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
    sandboxes["sandboxes"] = json!([open, other]);
    let mut session = sample("session", "DaemonSessionSchema");
    session["expiresAt"] = json!(4_102_444_800_000_i64);
    let ready = json!({
        "id": "cnv_ready", "title": "Annual pricing copy", "status": "ready", "provider": "claude",
        "harness": "native", "updatedAt": 1_760_870_461_000_i64, "branch": "agent/cnv_ready", "autoLand": false,
        "attention": {"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false},
    });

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
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"agents": [], "rev": 1, "held": []})),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/agents/cnv_ready"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&ready))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/settings/audience"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"mode": "hands-off"})))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/agents/cnv_gone"))
        .respond_with(
            ResponseTemplate::new(404)
                .set_body_json(json!({"code": "NOT_FOUND", "message": "no such agent"})),
        )
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/agent"))
        .and(body_partial_json(
            json!({"conversationId": "cnv_ready", "prompt": "Ship it after lunch"}),
        ))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"delivered": "started", "run": "r9"})),
        )
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/s2s/live-calls/call_1/decline"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/s2s/live-calls/call_2/decline"))
        .respond_with(
            ResponseTemplate::new(404)
                .set_body_json(json!({"code": "NOT_FOUND", "message": "no such call"})),
        )
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/agent/reply"))
        .respond_with(ResponseTemplate::new(404).set_body_json(
            json!({"code": "NOT_FOUND", "message": "no pending permission for that request"}),
        ))
        .mount(&server)
        .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-notify-{}", std::process::id()));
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
    let signed_in = core.call(Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });
    reply(&events, signed_in);

    // The card, read fresh in a sandbox that is not open and with the words that sandbox speaks: its work is ready, and
    // kept where it is on purpose.
    let read = core.call(Request::NotifyCard {
        sandbox: OTHER.into(),
        agent: "cnv_ready".into(),
    });
    let outcome = reply(&events, read);
    let Outcome::Card {
        card: Some(card),
        hands_off: true,
    } = outcome
    else {
        panic!("no card came: {outcome:?}")
    };
    assert_eq!(card.status, "ready");
    assert_eq!(card.title.as_deref(), Some("Annual pricing copy"));
    assert_eq!(card.kept_separate, Some(true));

    // An agent the daemon no longer has: no card, and no failure.
    let gone = core.call(Request::NotifyCard {
        sandbox: OTHER.into(),
        agent: "cnv_gone".into(),
    });
    let none = Outcome::Card {
        card: None,
        hands_off: false,
    };
    assert_eq!(reply(&events, gone), none);

    // A Reply that answers no card goes to the agent as a message.
    let said = core.call(Request::NotifyMessage {
        sandbox: OTHER.into(),
        agent: "cnv_ready".into(),
        text: "Ship it after lunch".into(),
    });
    assert_eq!(
        reply(&events, said),
        Outcome::Sent {
            agent: "cnv_ready".into(),
            queued: false
        }
    );

    // Decline on a call that rings, and on one the daemon no longer has: over either way.
    for call in ["call_1", "call_2"] {
        let declined = core.call(Request::DeclineCall {
            sandbox: OTHER.into(),
            call: call.into(),
        });
        assert_eq!(reply(&events, declined), Outcome::Done, "{call}");
    }

    // An ask answered elsewhere first: the daemon's NOT_FOUND reaches the app as the code it reads.
    let late = core.call(Request::Answer {
        answer: CardAnswer::Permission {
            request_id: "req_answered".into(),
            decision: PermissionDecision::Once,
            feedback: None,
            keep: false,
        },
        sandbox: Some(OTHER.into()),
    });
    let Outcome::Failed { code, .. } = reply(&events, late) else {
        panic!("an answered ask was taken")
    };
    assert_eq!(code.as_deref(), Some("NOT_FOUND"));
}
