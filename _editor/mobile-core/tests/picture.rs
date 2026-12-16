//! The account's picture reaches the app with the session: a sign-in whose account carries an uploaded picture (the data
//! URL the web's cropper saves) says it on the session at once, as the avatars draw it. One test per binary: the core is
//! one per process.

use intentic_mobile::Core;
use intentic_mobile::bridge::{Config, Event, Request, SessionState};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::Duration;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";
const WEBP: &str = "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=";

fn signed_in() -> Value {
    let samples: Value =
        serde_json::from_str(&std::fs::read_to_string("src/wire/samples/auth.json").unwrap())
            .unwrap();
    let mut answer = samples["unschemed:SignedIn"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone();
    answer["user"]["image"] = json!(format!("data:image/webp;base64,{WEBP}"));
    answer
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sign_in_says_the_account_picture() {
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

    let dir = std::env::temp_dir().join(format!("intentic-mobile-picture-{}", std::process::id()));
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
    core.call(Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });
    loop {
        let event = events
            .recv_timeout(Duration::from_secs(5))
            .expect("the session never said the picture");
        if let Event::Session {
            state:
                SessionState::SignedIn {
                    picture: Some(picture),
                    ..
                },
        } = event
        {
            assert_eq!(picture, WEBP);
            break;
        }
    }
}
