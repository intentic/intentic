//! A message on its way to an agent: nothing the person typed is lost, sent twice, or sent out of its order.

use super::fake::{Asked, Fake, Reply, json, page, refusal};
use super::*;
use crate::bridge::{RowChange, WaitingWhy};

const TAKEN: &str = r#"{"delivered":"started","run":"r1"}"#;
const BEFORE: &str =
    r#"{"messages":[{"role":"user","text":"Before","run":"r0"}],"from":0,"more":false}"#;

fn said(asked: &Asked, name: &str) -> String {
    let message: serde_json::Value = serde_json::from_str(&asked.body).unwrap();
    message[name].as_str().unwrap_or_default().to_owned()
}

fn prompts(asked: &[Asked]) -> Vec<String> {
    asked.iter().map(|asked| said(asked, "prompt")).collect()
}

/// Waits until nothing is left in the outbox.
async fn emptied(stage: &Stage) {
    let begun = std::time::Instant::now();
    while !waiting(stage).is_empty() {
        assert!(begun.elapsed() < PATIENCE, "messages are left");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

fn waiting(stage: &Stage) -> Vec<serde_json::Value> {
    let key = crate::client::outbox::outbox_key("sbx_1");
    stage
        .client
        .stored(|store| store.get_json(&key))
        .unwrap_or_default()
}

/// What reads as waiting to be sent, at the foot of `cnv_1`.
async fn unsent(stage: &Stage) -> Vec<String> {
    let ask = Request::Waiting {
        agent: "cnv_1".into(),
    };
    let Outcome::Waiting { waiting } = stage.call(ask).await else {
        panic!("the foot is always answered");
    };
    waiting
        .into_iter()
        .filter(|group| group.why == WaitingWhy::Unsent)
        .flat_map(|group| group.messages)
        .map(|message| message.text)
        .collect()
}

/// The client of one start of the app: with the runtime all of its work ends, as when the app is closed.
fn run(work: impl Future<Output = ()>) {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(work);
}

#[test]
fn a_message_the_network_lost_goes_out_once_more_under_its_own_id_and_reads_as_waiting_until_then()
{
    let store = std::env::temp_dir().join(format!("intentic-mobile-lost-{}", std::process::id()));
    let _ = std::fs::remove_file(&store);
    let mut lost = String::new();
    run(async {
        let mut stage = Stage::with(Fake::open(), &store, IDLE);
        stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
        let transcript = "/sbx_1/agents/cnv_1/transcript";
        stage.fake.on("GET", transcript, json(BEFORE));
        stage.done(open("cnv_1")).await;
        stage.reads("cnv_1", 0, "Before").await;
        stage.fake.on("POST", "/sbx_1/agent", Reply::Gone);
        let first = stage.call(saying("cnv_1", "First")).await;
        assert!(taken(&first, true), "{first:?}");
        let second = stage.call(saying("cnv_1", "Second")).await;
        assert!(taken(&second, true), "{second:?}");
        assert_eq!(unsent(&stage).await, ["First", "Second"]);
        assert_eq!(stage.text("cnv_1", 1), None);
        lost = said(&stage.fake.asked("/sbx_1/agent")[0], "messageId");
        // The page read again does not take them away.
        stage
            .done(Request::CloseConversation {
                agent: "cnv_1".into(),
            })
            .await;
        stage.done(open("cnv_1")).await;
        stage.reads("cnv_1", 0, "Before").await;
        assert_eq!(unsent(&stage).await, ["First", "Second"]);
    });
    // The next start still has them, shows them, and sends them in the order they were written.
    run(async {
        let stage = Stage::with(Fake::open(), &store, IDLE);
        stage.platform(&["sbx_1"]);
        stage.down("sbx_1");
        stage.done(open("cnv_1")).await;
        stage.reads("cnv_1", 0, "Before").await;
        assert_eq!(unsent(&stage).await, ["First", "Second"]);
        let transcript = "/sbx_1/agents/cnv_1/transcript";
        stage.fake.on("GET", transcript, json(BEFORE));
        stage.fake.on("POST", "/sbx_1/agent", json(TAKEN));
        stage.up("sbx_1", &[agent("cnv_1", "idle")]);
        stage.fake.expect("/sbx_1/agent", 2).await;
        emptied(&stage).await;
        stage.reads("cnv_1", 2, "Second").await;
        assert_eq!(unsent(&stage).await, [""; 0]);
        let asked = stage.fake.asked("/sbx_1/agent");
        assert_eq!(prompts(&asked), ["First", "Second"]);
        assert_eq!(said(&asked[0], "messageId"), lost);
    });
    let _ = std::fs::remove_file(&store);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_refusal_of_the_sandboxs_own_is_said_and_one_of_the_moment_waits() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    stage
        .fake
        .on("GET", "/sbx_1/agents/cnv_1/transcript", json(EMPTY_PAGE));
    stage.done(open("cnv_1")).await;
    stage.fake.on(
        "POST",
        "/sbx_1/agent",
        refusal(400, r#"{"code":"BAD_REQUEST","message":"no such model"}"#),
    );
    let refused = stage.call(saying("cnv_1", "Refused")).await;
    assert!(
        matches!(&refused, Outcome::Failed { code: Some(code), .. } if code == "BAD_REQUEST"),
        "{refused:?}"
    );
    assert!(waiting(&stage).is_empty());
    assert!(stage.heard().iter().any(|event| matches!(
        event,
        Event::Rows {
            count: 0,
            change: RowChange::Removed { at: 0, count: 1 },
            ..
        }
    )));
    // A restart, too many at once, a gateway, a page: the message waits and goes with the next sign of life.
    let busy = [
        refusal(503, ""),
        refusal(429, r#"{"error":"slow down"}"#),
        page(502),
        json("<html>"),
    ];
    for busy in busy {
        stage.fake.on("POST", "/sbx_1/agent", busy);
        let later = stage.call(saying("cnv_1", "Later")).await;
        assert!(taken(&later, true), "{later:?}");
    }
    assert_eq!(waiting(&stage).len(), 4);
    stage.fake.on("POST", "/sbx_1/agent", json(TAKEN));
    stage.fake.push("/sbx_1/events", HEARTBEAT);
    emptied(&stage).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_waiting_behind_a_run_stays_on_screen_until_the_daemons_own_copy_comes() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[at_work("cnv_1", "r1")]).await;
    stage
        .fake
        .on("GET", "/sbx_1/agents/cnv_1/transcript", json(EMPTY_PAGE));
    stage.run_head(
        "sbx_1",
        "cnv_1",
        "r1",
        r#"[{"role":"user","text":"Start","run":"r1"},{"role":"assistant","text":"Working","run":"r1"}]"#,
    );
    stage.done(open("cnv_1")).await;
    stage.reads("cnv_1", 1, "Working").await;
    // The daemon takes it into its queue, behind the turn that runs.
    stage
        .fake
        .on("POST", "/sbx_1/agent", json(r#"{"delivered":"queued"}"#));
    let queued = stage.call(saying("cnv_1", "And then this")).await;
    assert!(taken(&queued, false), "{queued:?}");
    stage.reads("cnv_1", 2, "And then this").await;
    // The stream drops and the run is attached to again: the head holds the run's own rows and not the queued message.
    let attached = stage.fake.count("/sbx_1/agent/attach");
    stage.fake.cut("/sbx_1/agent/attach");
    stage.fake.expect("/sbx_1/agent/attach", attached + 1).await;
    stage.fake.push(
        "/sbx_1/agent/attach",
        r#"{"kind":"patch","seq":2,"patch":{"op":"text","index":1,"text":" still"}}"#,
    );
    stage.reads("cnv_1", 1, "Working still").await;
    assert_eq!(stage.text("cnv_1", 2).as_deref(), Some("And then this"));
    // Its own run begins, and brings the daemon's copy of it: one row, not two.
    let id = said(&stage.fake.asked("/sbx_1/agent")[0], "messageId");
    stage.fake.on(
        "GET",
        "/sbx_1/agents/cnv_1/transcript",
        json(r#"{"messages":[{"role":"user","text":"Start","run":"r1"},{"role":"assistant","text":"Working still","run":"r1"}],"from":0,"more":false}"#),
    );
    stage.run_head(
        "sbx_1",
        "cnv_1",
        "r2",
        &format!(r#"[{{"role":"user","text":"And then this","messageId":"{id}","run":"r2"}},{{"role":"assistant","text":"Now that","run":"r2"}}]"#),
    );
    stage.fake.push("/sbx_1/agent/attach", r#"{"kind":"end"}"#);
    stage.publish("sbx_1", 2, &[at_work("cnv_1", "r2")]);
    stage.reads("cnv_1", 3, "Now that").await;
    assert_eq!(stage.text("cnv_1", 2).as_deref(), Some("And then this"));
    assert_eq!(stage.text("cnv_1", 4), None);
}
