//! A phone's network: it changes under open connections, stops for as long as the phone sleeps, and answers in the
//! sandbox's place.

use super::fake::{Reply, json, page, refusal, streaming};
use super::*;
use crate::bridge::RowChange;
use crate::client::SessionState;

const PAGE: &str = r#"{"messages":[{"role":"user","text":"One","run":"r0"},{"role":"assistant","text":"Two","run":"r0"}],"from":0,"more":false}"#;
const FIRST_ROWS: &str =
    r#"[{"role":"user","text":"Go on","run":"r1"},{"role":"assistant","text":"Part","run":"r1"}]"#;
const MORE_ROWS: &str = r#"[{"role":"user","text":"Go on","run":"r1"},{"role":"assistant","text":"Part and more","run":"r1"}]"#;
const ON: &str = r#"{"kind":"patch","seq":2,"patch":{"op":"text","index":1,"text":" two"}}"#;
const NO_COMMANDS: &str = r#"{"commands":[]}"#;
const UNAUTHORIZED: &str = r#"{"error":"unauthorized"}"#;
const ATTACH: &str = "/sbx_1/agent/attach";
const TRANSCRIPT: &str = "/sbx_1/agents/cnv_1/transcript";
const COMMANDS: &str = "/sbx_1/agent/commands";
const MINT: &str = "/sbx_1/system/session";
const COMMANDS_ASKED: Request = Request::Commands { provider: None };

/// Live, with a conversation open whose run is under way.
async fn streams(stage: &mut Stage) {
    stage.live("sbx_1", &[at_work("cnv_1", "r1")]).await;
    stage.fake.on("GET", TRANSCRIPT, json(PAGE));
    stage.run_head("sbx_1", "cnv_1", "r1", FIRST_ROWS);
    stage.done(open("cnv_1")).await;
    stage.reads("cnv_1", 3, "Part").await;
}

/// Waits until `cnv_1` has four rows and no run goes on in it.
async fn ended(stage: &mut Stage) {
    let end = |event: &Event| {
        matches!(
            event,
            Event::Rows {
                live: false,
                count: 4,
                ..
            }
        )
    };
    stage.until("the run's end", end).await;
}

fn held_token(stage: &Stage) -> Option<String> {
    let key = crate::client::session_key("sbx_1");
    let held: Option<String> = stage.client.stored(|store| store.secret(&key));
    let held: serde_json::Value = serde_json::from_str(&held?).ok()?;
    held["token"].as_str().map(str::to_owned)
}

/// Every call is a task of its own, so the later one can run first.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_conversation_ends_as_the_apps_last_call_about_it_says() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    stage.fake.on("GET", TRANSCRIPT, json(PAGE));
    let close = || Request::CloseConversation {
        agent: "cnv_1".into(),
    };
    let first = stage.client.handle(close());
    stage.client.handle(open("cnv_1")).await;
    first.await;
    stage.reads("cnv_1", 1, "Two").await;
    let first = stage.client.handle(open("cnv_1"));
    stage.client.handle(close()).await;
    first.await;
    assert!(stage.client.conversation("cnv_1").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_network_that_dies_without_a_word_is_noticed_and_all_goes_on_over_a_new_one() {
    let mut stage = Stage::with(Fake::open(), Path::new(":memory:"), Duration::from_secs(2));
    streams(&mut stage).await;
    let attached = stage.fake.count(ATTACH);
    // From Wi-Fi to mobile: every connection stays open and says nothing more, the ones kept for the next call too.
    stage.fake.go_deaf();
    stage.link(LinkState::Connecting).await;
    stage.link(LinkState::Live).await;
    // The run is attached to again, and what it says from here on is read.
    stage.fake.expect(ATTACH, attached + 1).await;
    assert_eq!(stage.text("cnv_1", 3).as_deref(), Some("Part"));
    tokio::time::sleep(Duration::from_millis(50)).await;
    stage.fake.push(ATTACH, ON);
    stage.reads("cnv_1", 3, "Part two").await;
    // A call does not go out on a connection that is dead.
    stage.fake.on("GET", COMMANDS, json(NO_COMMANDS));
    let asked = Instant::now();
    let commands = stage.call(COMMANDS_ASKED).await;
    assert!(matches!(commands, Outcome::Commands { .. }), "{commands:?}");
    assert!(asked.elapsed() < Duration::from_secs(5));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn after_a_sleep_everything_is_asked_afresh_when_the_app_is_back_in_sight() {
    // Nothing but the return to sight would notice in time.
    let mut stage = Stage::with(Fake::open(), Path::new(":memory:"), Duration::from_secs(60));
    streams(&mut stage).await;
    stage.done(Request::Visible { visible: false }).await;
    stage.fake.go_deaf();
    // An hour, as the phone's clock has it.
    stage.client.state().await.left =
        Some(std::time::SystemTime::now() - Duration::from_secs(3600));
    // While it slept the run ended and another began.
    stage.fake.on(
        "GET",
        "/sbx_1/agents",
        json(roster_of(&[at_work("cnv_1", "r2")])),
    );
    stage.fake.on(
        "GET",
        TRANSCRIPT,
        json(r#"{"messages":[{"role":"user","text":"One","run":"r0"},{"role":"assistant","text":"Two","run":"r0"},{"role":"user","text":"Go on","run":"r1"},{"role":"assistant","text":"Part and the rest","run":"r1"}],"from":0,"more":false}"#),
    );
    stage.run_head(
        "sbx_1",
        "cnv_1",
        "r2",
        r#"[{"role":"user","text":"Next","run":"r2"},{"role":"assistant","text":"On it","run":"r2"}]"#,
    );
    stage.heard();
    let back = Instant::now();
    stage.done(Request::Visible { visible: true }).await;
    stage.link(LinkState::Live).await;
    stage.reads("cnv_1", 5, "On it").await;
    assert_eq!(stage.text("cnv_1", 3).as_deref(), Some("Part and the rest"));
    assert_eq!(stage.text("cnv_1", 4).as_deref(), Some("Next"));
    assert!(back.elapsed() < Duration::from_secs(20));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_server_that_restarts_is_found_again_and_the_run_it_carried_on_is_followed_to_its_end() {
    let mut stage = Stage::new();
    streams(&mut stage).await;
    // Down: every connection is cut, and what comes finds nothing.
    let attached = stage.fake.count(ATTACH);
    stage.down("sbx_1");
    stage.fake.on(
        "POST",
        "/rpc/sandbox/wake",
        refusal(404, r#"{"code":"NOT_FOUND","message":"sandbox not found"}"#),
    );
    stage.fake.cut("");
    stage.outage().await;
    stage.fake.expect(ATTACH, attached + 1).await;
    // What was on screen stays there.
    assert_eq!(stage.text("cnv_1", 3).as_deref(), Some("Part"));
    // Up again, on the run it had.
    stage.fake.on("GET", TRANSCRIPT, json(PAGE));
    stage.run_head("sbx_1", "cnv_1", "r1", MORE_ROWS);
    stage.up("sbx_1", &[at_work("cnv_1", "r1")]);
    stage.link(LinkState::Live).await;
    stage.reads("cnv_1", 3, "Part and more").await;
    stage.heard();
    stage.fake.push(ATTACH, r#"{"kind":"end"}"#);
    ended(&mut stage).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_page_in_the_sandboxs_place_takes_nothing_away() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    let minted = stage.fake.count(MINT);
    for wall in [200, 401, 403] {
        stage.fake.clear("/sbx_1");
        stage.fake.on("GET", "/sbx_1/*", page(wall));
        stage.fake.on("POST", "/sbx_1/*", page(wall));
        stage.fake.cut("");
        stage.outage().await;
        let sent = stage.call(saying("cnv_1", "Hello")).await;
        assert!(taken(&sent, true), "{wall}: {sent:?}");
        for event in stage.during(Duration::from_millis(60)).await {
            let lost = match &event {
                Event::Session { .. } | Event::Sandboxes { .. } => true,
                Event::Board { cards, .. } => cards.is_empty(),
                _ => false,
            };
            assert!(!lost, "{wall}: {event:?}");
        }
    }
    // The session it holds was not thrown away for a page's word.
    assert_eq!(held_token(&stage).as_deref(), Some("sbx_1-token"));
    assert_eq!(minted, 1);
    stage.fake.on(
        "POST",
        "/sbx_1/agent",
        json(r#"{"delivered":"started","run":"r1"}"#),
    );
    let sent = stage.fake.count("/sbx_1/agent");
    stage.up("sbx_1", &[agent("cnv_1", "idle")]);
    stage.link(LinkState::Live).await;
    stage.fake.expect("/sbx_1/agent", sent + 3).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_token_refused_in_the_middle_is_minted_again_once_whoever_asks() {
    let mut stage = Stage::new();
    streams(&mut stage).await;
    assert_eq!(stage.fake.count(MINT), 1);
    // The daemon forgets the token: a restore, or a change of what this person may do.
    stage.fake.on("POST", MINT, json(a_session("second-token")));
    stage.fake.on("GET", COMMANDS, json(NO_COMMANDS));
    for (method, path) in [("GET", "/sbx_1/*"), ("POST", "/sbx_1/agent/*")] {
        let first = "sbx_1-token";
        stage
            .fake
            .holding(method, path, first, refusal(401, UNAUTHORIZED));
    }
    stage.fake.cut("");
    let calls: Vec<_> = (0..4).map(|_| stage.begin(COMMANDS_ASKED)).collect();
    for call in calls {
        let commands = call.await.unwrap();
        assert!(matches!(commands, Outcome::Commands { .. }), "{commands:?}");
    }
    let attached = stage.fake.count(ATTACH);
    stage.link(LinkState::Live).await;
    let begun = Instant::now();
    while stage.text("cnv_1", 3).as_deref() != Some("Part two") {
        assert!(begun.elapsed() < PATIENCE, "attached {attached} times");
        stage.fake.push(ATTACH, ON);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(stage.fake.count(MINT), 2);
    assert_eq!(held_token(&stage).as_deref(), Some("second-token"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_call_made_while_a_refused_token_is_being_replaced_waits_for_the_new_one() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    stage.fake.on("GET", COMMANDS, json(NO_COMMANDS));
    stage
        .fake
        .holding("GET", COMMANDS, "sbx_1-token", refusal(401, UNAUTHORIZED));
    stage.fake.on("POST", MINT, Reply::Silence);
    let first = stage.begin(COMMANDS_ASKED);
    stage.fake.expect(MINT, 2).await;
    let second = stage.begin(COMMANDS_ASKED);
    stage.fake.expect(COMMANDS, 2).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!first.is_finished() && !second.is_finished());
    // The first one's sign-in is lost. The second makes its own.
    stage.fake.on("POST", MINT, json(a_session("second-token")));
    stage.fake.cut(MINT);
    let commands = second.await.unwrap();
    assert!(matches!(commands, Outcome::Commands { .. }), "{commands:?}");
    assert_eq!(held_token(&stage).as_deref(), Some("second-token"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_whose_stream_dropped_is_attached_to_again_and_read_from_the_record_where_it_ended() {
    let mut stage = Stage::new();
    streams(&mut stage).await;
    // The board names the run the rows are of: nothing new in it says that the stream is gone.
    stage.publish("sbx_1", 1, &[at_work("cnv_1", "r1")]);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let attached = stage.fake.count(ATTACH);
    stage.run_head("sbx_1", "cnv_1", "r1", MORE_ROWS);
    stage.fake.cut(ATTACH);
    stage.reads("cnv_1", 3, "Part and more").await;
    assert_eq!(stage.fake.count(ATTACH), attached + 1);

    // It drops once more, and the run ends before it is asked for again: no run is live, and the record has all of it.
    stage.fake.on(
        "GET",
        TRANSCRIPT,
        json(r#"{"messages":[{"role":"user","text":"One","run":"r0"},{"role":"assistant","text":"Two","run":"r0"},{"role":"user","text":"Go on","run":"r1"},{"role":"assistant","text":"Part and more, to the end","run":"r1"}],"from":0,"more":false}"#),
    );
    stage.fake.on(
        "POST",
        ATTACH,
        refusal(404, r#"{"code":"NOT_FOUND","message":"no run is live"}"#),
    );
    stage.heard();
    stage.fake.cut(ATTACH);
    stage.reads("cnv_1", 3, "Part and more, to the end").await;
    ended(&mut stage).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_board_that_is_never_the_one_the_heartbeat_names_is_not_read_without_a_pause() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[]).await;
    stage.fake.on(
        "GET",
        "/sbx_1/events",
        streaming([r#"{"kind":"heartbeat","rev":9}"#]),
    );
    let before = stage.fake.all_asked().len();
    stage.fake.cut("/sbx_1/events");
    tokio::time::sleep(Duration::from_secs(3)).await;
    let asked = stage.fake.all_asked().len() - before;
    assert!(asked < 60, "{asked} requests in three seconds");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_refusal_is_the_end_of_a_session_only_from_the_platform_itself() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[]).await;
    stage.fake.on("GET", "/rpc/sandbox/list", page(401));
    let refreshed = stage.call(Request::RefreshSandboxes).await;
    assert!(matches!(refreshed, Outcome::Failed { .. }), "{refreshed:?}");
    let signed_out = |event: &Event| {
        matches!(
            event,
            Event::Session {
                state: SessionState::SignedOut
            }
        )
    };
    assert!(!stage.heard().iter().any(signed_out));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_daemon_that_refuses_every_session_is_not_asked_without_a_pause() {
    let mut stage = Stage::new();
    streams(&mut stage).await;
    stage
        .fake
        .on("GET", "/sbx_1/agents/cnv_2/transcript", json(PAGE));
    stage.done(open("cnv_2")).await;
    stage.reads("cnv_2", 1, "Two").await;
    // It mints a session for whoever asks, and knows none of them.
    for method in ["GET", "POST"] {
        stage
            .fake
            .on(method, "/sbx_1/agent*", refusal(401, UNAUTHORIZED));
    }
    let minted = stage.fake.count(MINT);
    stage.fake.cut("");
    tokio::time::sleep(Duration::from_secs(4)).await;
    let minted = stage.fake.count(MINT) - minted;
    // The link and two conversations, each after one, two and four seconds.
    assert!(minted < 20, "{minted} sessions in four seconds");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_markdown_a_turn_wrote_is_a_note_where_the_sandbox_keeps_notes() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    stage.fake.on(
        "GET",
        TRANSCRIPT,
        json(r#"{"messages":[{"role":"user","text":"One"},{"role":"assistant","text":"Two","tools":[{"id":"t","name":"Write","category":"edit","status":"completed","locations":[{"path":"README.md"},{"path":"docs/notes/a-b.md"}]}]}],"from":0,"more":false}"#),
    );
    stage.fake.on(
        "GET",
        "/sbx_1/notes",
        json(r#"{"folders":[{"folder":"docs/notes","notes":[]}]}"#),
    );
    stage.done(open("cnv_1")).await;
    let noted = |event: &Event| {
        matches!(
            event,
            Event::Rows {
                change: RowChange::Changed { at: 1, count: 1 },
                ..
            }
        )
    };
    stage.until("the note", noted).await;
    let answer = stage.text("cnv_1", 1).unwrap();
    assert!(answer.contains("A b  Note"), "{answer}");
    assert!(!answer.contains("README"), "{answer}");
}
