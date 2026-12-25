//! The person signs out, or puts the phone away, while the client is at work.

use super::fake::{Reply, json, refusal};
use super::*;
use crate::client::SessionState;
use crate::wire::auth::SIGN_OUT;
use crate::wire::platform::{PUSH_REGISTER, PUSH_UNREGISTER};
use crate::wire::push::SUBSCRIBE;

fn signed_out(event: &Event) -> bool {
    matches!(
        event,
        Event::Session {
            state: SessionState::SignedOut
        }
    )
}

fn slow(body: impl Into<String>) -> Reply {
    Reply::Slow(Duration::from_millis(600), Box::new(json(body)))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_was_under_way_at_a_sign_out_is_neither_kept_nor_said() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    // Under way: the sandboxes, a conversation's page, the board after a new start of the link, and a write's answer.
    let list = serde_json::json!({ "sandboxes": [{
        "id": "sbx_1", "name": "Private", "daemonUrl": format!("{}/sbx_1", stage.fake.base),
        "lastSeenAt": null, "providedAddress": false, "tier": "owner",
    }] });
    stage
        .fake
        .on("GET", "/rpc/sandbox/list", slow(list.to_string()));
    stage.fake.on(
        "GET",
        "/sbx_1/agents/cnv_1/transcript",
        slow(r#"{"messages":[{"role":"user","text":"Private","run":"r0"}],"from":0,"more":false}"#),
    );
    let card = serde_json::to_string(&agent("cnv_1", "idle")).unwrap();
    stage.fake.on(
        "POST",
        "/sbx_1/agents/unarchive",
        slow(format!(r#"{{"moved":[{card}],"rev":2}}"#)),
    );
    let calls = [
        stage.begin(Request::RefreshSandboxes),
        stage.begin(Request::Restore {
            agents: vec!["cnv_1".into()],
        }),
    ];
    stage.done(open("cnv_1")).await;
    for path in [
        "/rpc/sandbox/list",
        "/sbx_1/agents/cnv_1/transcript",
        "/sbx_1/agents/unarchive",
    ] {
        let known = if path == "/rpc/sandbox/list" { 2 } else { 1 };
        stage.fake.expect(path, known).await;
    }
    stage.done(Request::SignOut).await;
    for call in calls {
        let outcome = call.await.unwrap();
        assert!(matches!(outcome, Outcome::Failed { .. }), "{outcome:?}");
    }
    let mut heard = stage.during(Duration::from_millis(1000)).await;
    let end = heard.iter().position(signed_out).expect("the sign-out");
    let after = heard.split_off(end + 1);
    for event in &after {
        let nothing =
            matches!(event, Event::Sandboxes { sandboxes, open: None, .. } if sandboxes.is_empty());
        assert!(nothing, "said after the sign-out: {event:?}");
    }
    let client = stage.client;
    for key in ["sandboxes", "open", "email", "board:sbx_1", "counts:sbx_1"] {
        let kept: Option<String> = client.stored(|store| store.get(key));
        assert_eq!(kept, None, "{key} was kept");
    }
    for key in ["platform", "sandbox:sbx_1"] {
        let kept: Option<String> = client.stored(|store| store.secret(key));
        assert!(kept.is_none(), "{key} was kept");
    }
    assert!(stage.text("cnv_1", 0).is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_next_account_signs_in_over_nothing_of_the_one_before() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    stage.done(Request::SignOut).await;
    stage.heard();
    stage.live("sbx_2", &[agent("cnv_2", "idle")]).await;
    for event in stage.heard() {
        if let Event::Board { sandbox, .. } = &event {
            assert_eq!(sandbox, "sbx_2");
        }
    }
    assert_eq!(stage.client.roster("sbx_1").len(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn no_link_is_held_while_the_app_is_out_of_sight() {
    let mut stage = Stage::new();
    stage.platform(&["sbx_1", "sbx_2"]);
    stage.up("sbx_1", &[]);
    stage.up("sbx_2", &[]);
    stage.done(Request::Visible { visible: false }).await;
    stage.sign_in().await;
    stage
        .done(Request::OpenSandbox {
            sandbox: "sbx_2".into(),
        })
        .await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(stage.fake.count("/sbx_1/events"), 0);
    assert_eq!(stage.fake.count("/sbx_2/events"), 0);
    stage.done(Request::Visible { visible: true }).await;
    stage.link(LinkState::Live).await;
    stage.fake.expect("/sbx_2/events", 1).await;
    assert_eq!(stage.fake.count("/sbx_1/events"), 0);
}

/// What the last word about the sandboxes said: how many, whether they could not be read, and which is open.
fn told(heard: &[Event]) -> Option<(usize, bool, Option<String>)> {
    heard.iter().rev().find_map(|event| match event {
        Event::Sandboxes {
            sandboxes,
            open,
            unread,
        } => Some((sandboxes.len(), *unread, open.clone())),
        _ => None,
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_first_list_that_cannot_be_read_is_not_an_empty_one() {
    let mut stage = Stage::new();
    stage.platform(&["sbx_1"]);
    stage.up("sbx_1", &[]);
    stage.fake.on("GET", "/rpc/sandbox/list", refusal(503, ""));
    let sign_in = Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    };
    stage.done(sign_in).await;
    assert_eq!(told(&stage.heard()), Some((0, true, None)));
    // Asked again in vain, then answered: the sandbox there is opens by itself.
    let asked = stage.call(Request::RefreshSandboxes).await;
    assert!(matches!(asked, Outcome::Failed { .. }), "{asked:?}");
    stage.platform(&["sbx_1"]);
    stage.done(Request::RefreshSandboxes).await;
    stage.link(LinkState::Live).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn with_nothing_to_open_coming_back_opens_the_sandbox_made_meanwhile() {
    let mut stage = Stage::new();
    stage.platform(&[]);
    stage.up("sbx_1", &[]);
    let sign_in = Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    };
    stage.done(sign_in).await;
    assert_eq!(told(&stage.heard()), Some((0, false, None)));
    // Its setup was begun and never finished: it is listed, and does not open.
    let begun = r#"{"sandboxes":[{"id":"sbx_1","name":"sbx_1","daemonUrl":null,"lastSeenAt":null,"providedAddress":false,"tier":"owner"}]}"#;
    stage.fake.on("GET", "/rpc/sandbox/list", json(begun));
    stage.done(Request::Visible { visible: true }).await;
    assert_eq!(told(&stage.heard()), Some((1, false, None)));
    stage.platform(&["sbx_1"]);
    stage.done(Request::Visible { visible: true }).await;
    stage.link(LinkState::Live).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_out_takes_this_phone_off_the_relay_while_its_session_still_opens_it() {
    let stage = Stage::new();
    stage.platform(&["sbx_1", "sbx_2"]);
    for id in ["sbx_1", "sbx_2"] {
        stage.up(id, &[]);
        let grant = format!(
            r#"{{"deviceId":"dev_{id}","secret":"s","url":"https://api.test/rpc/push/send"}}"#
        );
        stage
            .fake
            .holding("POST", PUSH_REGISTER.path, id, json(grant));
        stage.fake.on(
            "POST",
            format!("/{id}{}", SUBSCRIBE.path),
            json(r#"{"ok":true}"#),
        );
    }
    let off = PUSH_UNREGISTER.path;
    stage.fake.on("POST", off, json(r#"{"ok":true}"#));
    let register = || {
        stage.done(Request::RegisterPush {
            token: "fcm-1".into(),
        })
    };
    stage.sign_in().await;
    register().await;
    assert_eq!(stage.fake.count(off), 0);
    stage.done(Request::SignOut).await;
    let told = stage.fake.asked(off);
    for id in ["dev_sbx_1", "dev_sbx_2"] {
        assert!(told.iter().any(|asked| asked.body.contains(id)), "{id}");
    }
    assert!(told[0].head.contains(COOKIE), "{}", told[0].head);
    // Asked first, since the platform hears nothing more from a session it has ended.
    let order: Vec<String> = stage
        .fake
        .all_asked()
        .into_iter()
        .map(|it| it.path)
        .collect();
    let ended = order.iter().position(|path| path == SIGN_OUT.path);
    let last = order.iter().rposition(|path| path == off);
    assert!(last < ended, "{order:?}");

    // Signed in again, the same token is registered anew. A platform that refuses the word does not hold the person here.
    stage.sign_in().await;
    register().await;
    assert_eq!(stage.fake.count(PUSH_REGISTER.path), 4);
    stage.fake.on("POST", off, refusal(503, "{}"));
    stage.done(Request::SignOut).await;
    assert_eq!(stage.fake.count(off), 4);
}
