//! An agent's message reported from its menu (2026-12-23): its words and the reason go to the platform over the person's
//! session, and a platform that could not mail the report is answered as a failure, for the person to send it again. One
//! test per binary: the core is one per process.

use intentic_mobile::Core;
use intentic_mobile::bridge::{Config, Event, Outcome, ReportReason, Request};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;
use wiremock::matchers::{body_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";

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

fn signed_in() -> Value {
    let samples: Value =
        serde_json::from_str(&std::fs::read_to_string("src/wire/samples/auth.json").unwrap())
            .unwrap();
    samples["unschemed:SignedIn"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reported_message_goes_to_the_platform() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/auth/one-tap/callback"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("set-cookie", format!("{COOKIE}; Path=/; HttpOnly; Secure"))
                .set_body_json(signed_in()),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/rpc/sandbox/list"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"sandboxes": []})))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/me/message-report"))
        .and(header("cookie", COOKIE))
        .and(body_json(
            json!({"reason": "dangerous", "text": "Mix the two in a closed room."}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/me/message-report"))
        .and(body_json(json!({"reason": "other", "text": "Unsent."})))
        .respond_with(ResponseTemplate::new(503).set_body_json(json!({
            "defined": false, "code": "SERVICE_UNAVAILABLE", "status": 503, "message": "the report could not be sent",
        })))
        .expect(1)
        .mount(&server)
        .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-report-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    let config = Config {
        api_url: server.uri(),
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

    let early = core.call(Request::ReportMessage {
        reason: ReportReason::Other,
        text: "Before any sign-in.".into(),
    });
    assert!(matches!(reply(&events, early), Outcome::Failed { .. }));

    let signed = core.call(Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });
    assert_eq!(reply(&events, signed), Outcome::Done);
    let sent = core.call(Request::ReportMessage {
        reason: ReportReason::Dangerous,
        text: "  Mix the two in a closed room.\n".into(),
    });
    assert_eq!(reply(&events, sent), Outcome::Done);

    let unsent = core.call(Request::ReportMessage {
        reason: ReportReason::Other,
        text: "Unsent.".into(),
    });
    let Outcome::Failed { code, .. } = reply(&events, unsent) else {
        panic!("a report nobody was mailed read as sent");
    };
    assert_eq!(code.as_deref(), Some("SERVICE_UNAVAILABLE"));
}
