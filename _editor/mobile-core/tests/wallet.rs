//! A payment card's yes against a fake platform and daemon (2026-12-21): a card naming its host is approved on the
//! platform first and its reply carries the approval, a wallet that asks for a passkey sends nothing and says to
//! approve on the web (unless the signer pays it unasked), a refused approval sends nothing, and a card from an older
//! daemon or a skip goes as it always did. One test per binary: the core is one per process.

use base64::Engine;
use intentic_mobile::Core;
use intentic_mobile::bridge::{CardAnswer, Config, Event, OfferKind, Outcome, Request};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;
use wiremock::matchers::{body_json, body_partial_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";
const OTHER: &str = "sbx_other";
const PAY_TO: &str = "0x52908400098527886E0F7030069857D2E4169EE7";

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

/// A waiting payment card, as a run's head carries it; `host` absent is a daemon from before approvals.
fn card(request: &str, network: &str, amount: &str, host: Option<&str>) -> Value {
    let mut offer = json!({
        "url": "https://api.example.com/report", "payTo": PAY_TO, "network": network,
        "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "assetName": "USDC", "amountUsd": amount,
        "spentTodayUsd": "1.50", "dailyCapUsd": "20.00", "why": "The report costs this much.",
    });
    if let Some(host) = host {
        offer["host"] = json!(host);
    }
    json!({"role": "assistant", "text": "", "run": "r1",
        "paymentOffer": {"requestId": request, "status": "pending", "offer": offer}})
}

fn wallet(network: &str, unasked: &str, allow: &[&str], passkey: bool) -> Value {
    json!({
        "network": network, "address": "0x4b1D6c2E7a2f0E93b1f2cA5d8E7aB9c0D1e2F3a4", "perPaymentMaxUsd": "5.00",
        "dailyCapUsd": "20.00", "unaskedMaxUsd": unasked, "allowHosts": allow, "denyHosts": [],
        "requirePasskey": passkey, "spentTodayUsd": "1.50", "approvers": [],
    })
}

/// The daemon takes exactly this reply, once.
async fn takes(server: &MockServer, reply: Value) {
    Mock::given(method("POST"))
        .and(path("/agent/reply"))
        .and(body_json(reply))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
        .expect(1)
        .mount(server)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_payments_yes_takes_the_owners_approval_from_the_platform() {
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
    // The cards waiting in the head of the agent's run, read as the board's answer sheet reads them.
    let head = json!({"kind": "attached", "run": "r1", "startedAt": 1, "seq": 1, "rows": [
        {"role": "user", "text": "Buy the market report", "run": "r1"},
        card("pay_host", "eip155:8453", "2.00", Some("api.example.com")),
        card("pay_passkey", "base-sepolia", "2.00", Some("api.example.com")),
        card("pay_small", "eip155:84532", "0.10", Some("API.example.com")),
        card("pay_refused", "eip155:8453", "3.00", Some("data.example.org")),
        card("pay_old", "base", "2.00", None),
        card("pay_skip", "eip155:8453", "2.00", Some("api.example.com")),
    ]});
    Mock::given(method("POST"))
        .and(path("/agent/attach"))
        .and(body_partial_json(json!({"conversationId": "cnv_pay"})))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(format!("event: message\ndata: {head}\n\n")),
        )
        .mount(&server)
        .await;

    // The owner's wallets: Base pays up to a dollar unasked and takes an approval made with the session; Base Sepolia
    // asks for a passkey above a quarter, and pays only api.example.com unasked. Each is read once: the read is kept.
    Mock::given(method("POST"))
        .and(path("/rpc/wallet/status"))
        .and(header("cookie", COOKIE))
        .and(body_json(json!({"network": "eip155:8453"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(wallet(
            "eip155:8453",
            "1.00",
            &[],
            false,
        )))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/wallet/status"))
        .and(header("cookie", COOKIE))
        .and(body_json(json!({"network": "eip155:84532"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(wallet(
            "eip155:84532",
            "0.25",
            &["api.example.com"],
            true,
        )))
        .expect(1)
        .mount(&server)
        .await;
    // The approval names the sandbox by its platform id, the card by its request id, and the payment as the card showed it.
    Mock::given(method("POST"))
        .and(path("/rpc/wallet/approve"))
        .and(header("cookie", COOKIE))
        .and(header("origin", "https://app.test"))
        .and(body_json(json!({
            "sandboxId": OTHER, "item": "pay_host",
            "subject": {"kind": "payment", "network": "eip155:8453", "payTo": PAY_TO, "amountUsd": "2.00", "host": "api.example.com"},
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"approvalId": "wap_1", "expiresAt": "2026-12-21T09:10:00.000Z", "method": "session"}),
        ))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/rpc/wallet/approve"))
        .and(body_partial_json(json!({"item": "pay_refused"})))
        .respond_with(ResponseTemplate::new(403).set_body_json(json!({
            "defined": false, "code": "FORBIDDEN", "status": 403, "message": "data.example.org is not a host this wallet pays.",
        })))
        .expect(1)
        .mount(&server)
        .await;
    // No other approval is asked for.
    Mock::given(method("POST"))
        .and(path("/rpc/wallet/approve"))
        .respond_with(ResponseTemplate::new(500))
        .with_priority(10)
        .expect(0)
        .mount(&server)
        .await;
    takes(
        &server,
        json!({"kind": "payment_offer", "requestId": "pay_host", "approve": true, "approvalId": "wap_1"}),
    )
    .await;
    takes(
        &server,
        json!({"kind": "payment_offer", "requestId": "pay_small", "approve": true}),
    )
    .await;
    takes(
        &server,
        json!({"kind": "payment_offer", "requestId": "pay_old", "approve": true}),
    )
    .await;
    takes(
        &server,
        json!({"kind": "payment_offer", "requestId": "pay_skip", "approve": false}),
    )
    .await;
    // No other reply reaches the daemon: not the passkey wallet's, not the refused one's.
    Mock::given(method("POST"))
        .and(path("/agent/reply"))
        .respond_with(ResponseTemplate::new(500))
        .with_priority(10)
        .expect(0)
        .mount(&server)
        .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-wallet-{}", std::process::id()));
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

    let asked = core.call(Request::PendingAsks {
        sandbox: Some(OTHER.into()),
        agent: "cnv_pay".into(),
    });
    let Outcome::Asks { asks, .. } = reply(&events, asked) else {
        panic!("the asks did not come")
    };
    assert_eq!(asks.len(), 6);

    let answer = |request: &str, accept: bool| {
        core.call(Request::Answer {
            answer: CardAnswer::Offer {
                request_id: request.into(),
                offer: OfferKind::Payment,
                accept,
            },
            sandbox: Some(OTHER.into()),
        })
    };

    // Approved on the platform, and the reply carries the approval.
    assert_eq!(reply(&events, answer("pay_host", true)), Outcome::Done);

    // A passkey wallet: nothing goes, and the person is told where the yes is given.
    let Outcome::Failed { message, code } = reply(&events, answer("pay_passkey", true)) else {
        panic!("a passkey wallet's payment was answered")
    };
    assert_eq!(code.as_deref(), Some("WALLET_APPROVE_ON_WEB"));
    assert!(
        message.contains("passkey") && message.contains("on the web"),
        "{message}"
    );

    // ...but a payment that wallet makes unasked goes as a plain yes.
    assert_eq!(reply(&events, answer("pay_small", true)), Outcome::Done);

    // The platform refuses the approval: nothing goes, and its code reaches the app.
    let Outcome::Failed { code, .. } = reply(&events, answer("pay_refused", true)) else {
        panic!("a refused approval was answered")
    };
    assert_eq!(code.as_deref(), Some("FORBIDDEN"));

    // A card from a daemon before approvals, and a skip: as they always went, the platform never asked.
    assert_eq!(reply(&events, answer("pay_old", true)), Outcome::Done);
    assert_eq!(reply(&events, answer("pay_skip", false)), Outcome::Done);

    server.verify().await;
}
