//! The messages that wait at a conversation's foot, and the presses on them: nothing a person wrote is lost to either.

use super::fake::{Reply, json, refusal};
use super::*;
use crate::bridge::{Booking, WaitingWhy, WaitingWords};

async fn waiting(stage: &Stage, agent: &str) -> Vec<WaitingWords> {
    let ask = Request::Waiting {
        agent: agent.into(),
    };
    match stage.call(ask).await {
        Outcome::Waiting { waiting } => waiting,
        other => panic!("{other:?}"),
    }
}

/// `cnv_1` with these messages of a person's in its queue, held as `paused` says.
fn holding(paused: &str, ids: &[&str]) -> AgentSummary {
    let items: Vec<serde_json::Value> = ids
        .iter()
        .map(|id| serde_json::json!({"id": id, "text": format!("words of {id}"), "voice": "person", "queuedAt": 1, "revision": 3, "attachments": ["uploads/a.png"]}))
        .collect();
    let mut card = agent("cnv_1", "error");
    card.queue = serde_json::from_value(
        serde_json::json!({"revision": 3, "paused": paused, "items": items}),
    )
    .unwrap();
    card
}

async fn draft(stage: &Stage, agent: &str) -> (String, Vec<String>, Option<String>) {
    let ask = Request::Draft {
        agent: Some(agent.into()),
    };
    match stage.call(ask).await {
        Outcome::Draft { words, refused } => (words.text, words.attachments, refused),
        other => panic!("{other:?}"),
    }
}

fn body(asked: &fake::Asked) -> serde_json::Value {
    serde_json::from_str(&asked.body).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_refused_after_the_sandbox_was_away_is_the_composers_again_with_the_reason() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    stage.fake.on("POST", "/sbx_1/agent", Reply::Gone);
    let sent = stage.call(saying("cnv_1", "Ship it")).await;
    assert!(taken(&sent, true), "{sent:?}");
    // Typed since, into the empty box.
    stage
        .done(Request::KeepDraft {
            agent: Some("cnv_1".into()),
            was: Default::default(),
            words: crate::bridge::DraftWords {
                text: "And the docs".into(),
                attachments: Vec::new(),
            },
        })
        .await;
    stage.fake.on(
        "POST",
        "/sbx_1/agent",
        refusal(400, r#"{"code":"BAD_REQUEST","message":"no such model"}"#),
    );
    stage.fake.push("/sbx_1/events", HEARTBEAT);
    let back = |event: &Event| matches!(event, Event::Draft { agent: Some(agent), refused: Some(_), .. } if agent == "cnv_1");
    let told = stage.until("the words back", back).await;
    let Event::Draft { words, refused, .. } = told else {
        unreachable!()
    };
    assert_eq!(words.text, "Ship it\n\nAnd the docs");
    assert!(refused.is_some_and(|why| why.contains("no such model")));
    assert_eq!(waiting(&stage, "cnv_1").await, []);
    // The reason stands until the words are changed.
    assert!(draft(&stage, "cnv_1").await.2.is_some());
    stage
        .done(Request::KeepDraft {
            agent: Some("cnv_1".into()),
            was: words,
            words: Default::default(),
        })
        .await;
    assert_eq!(draft(&stage, "cnv_1").await, Default::default());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_first_message_refused_later_is_a_draft_of_its_own() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[]).await;
    stage.fake.on("POST", "/sbx_1/agent", Reply::Gone);
    let sent = stage
        .call(Request::Send {
            agent: None,
            text: "Profile the export".into(),
            attachments: Vec::new(),
            fork_of: None,
            options: SendOptions::default(),
        })
        .await;
    let Outcome::Sent {
        agent,
        queued: true,
    } = sent
    else {
        panic!("{sent:?}");
    };
    assert_eq!(waiting(&stage, &agent).await[0].why, WaitingWhy::Unsent);
    stage.fake.on(
        "POST",
        "/sbx_1/agent",
        refusal(
            403,
            r#"{"code":"FORBIDDEN","message":"not yours to start"}"#,
        ),
    );
    stage.fake.push("/sbx_1/events", HEARTBEAT);
    let on_the_board = |event: &Event| matches!(event, Event::Drafts { fresh, .. } if fresh.iter().any(|draft| draft.agent == agent && draft.words.text == "Profile the export"));
    stage
        .until("its draft beside the board", on_the_board)
        .await;
    assert!(draft(&stage, &agent).await.2.is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_unsent_message_taken_back_is_the_composers_and_never_goes() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[agent("cnv_1", "idle")]).await;
    stage.fake.on("POST", "/sbx_1/agent", Reply::Gone);
    stage.call(saying("cnv_1", "Never mind")).await;
    let id = waiting(&stage, "cnv_1").await[0].messages[0].id.clone();
    let taken = stage
        .call(Request::TakeBack {
            agent: "cnv_1".into(),
            id,
        })
        .await;
    assert_eq!(taken, Outcome::TakenBack { unopened: false });
    assert_eq!(draft(&stage, "cnv_1").await.0, "Never mind");
    // A try already out when it was taken back still arrives.
    stage.during(Duration::from_millis(100)).await;
    let tried = stage.fake.count("/sbx_1/agent");
    stage.fake.push("/sbx_1/events", HEARTBEAT);
    stage.during(Duration::from_millis(300)).await;
    assert_eq!(stage.fake.count("/sbx_1/agent"), tried);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_message_is_sent_on_the_composers_pick_or_taken_back_by_its_revision() {
    let mut stage = Stage::new();
    stage
        .live("sbx_1", &[holding("refused", &["m1", "m2"])])
        .await;
    stage
        .fake
        .on("POST", "/sbx_1/agent/queue/resume", json(r#"{"run":"r2"}"#));
    let options = SendOptions {
        provider: Some("codex".into()),
        model: Some("gpt-6.1".into()),
        ..SendOptions::default()
    };
    stage
        .done(Request::SendWaiting {
            agent: "cnv_1".into(),
            ids: vec!["m1".into()],
            options,
        })
        .await;
    let asked = stage.fake.asked("/sbx_1/agent/queue/resume");
    // This one's queue says nothing of when: it goes whole.
    assert_eq!(
        body(&asked[0]),
        serde_json::json!({"conversationId": "cnv_1", "routing": {"agent": "codex", "harness": "native", "model": "gpt-6.1"}})
    );
    let remove = "/sbx_1/agent/queue/remove";
    stage.fake.on(
        "POST",
        remove,
        refusal(
            412,
            r#"{"code":"PRECONDITION_FAILED","message":"changed since"}"#,
        ),
    );
    let take = || Request::TakeBack {
        agent: "cnv_1".into(),
        id: "m2".into(),
    };
    let changed = stage.call(take()).await;
    assert!(
        matches!(&changed, Outcome::Failed { code: Some(code), .. } if code == "PRECONDITION_FAILED"),
        "{changed:?}"
    );
    assert_eq!(draft(&stage, "cnv_1").await.0, "");
    stage
        .fake
        .on("POST", remove, json(r#"{"items":[],"revision":4}"#));
    assert_eq!(
        stage.call(take()).await,
        Outcome::TakenBack { unopened: false }
    );
    assert_eq!(
        body(&stage.fake.asked(remove)[1]),
        serde_json::json!({"conversationId": "cnv_1", "id": "m2", "revision": 3})
    );
    let (words, files, refused) = draft(&stage, "cnv_1").await;
    assert_eq!((words.as_str(), refused), ("words of m2", None));
    assert_eq!(files, ["uploads/a.png"]);
    let left = waiting(&stage, "cnv_1").await;
    assert_eq!(left[0].messages.len(), 1);
    // The last thing a conversation nothing started had: it goes with it, and its words are a draft of their own.
    stage.fake.on(
        "POST",
        remove,
        json(r#"{"items":[],"revision":5,"unopened":true}"#),
    );
    let last = Request::TakeBack {
        agent: "cnv_1".into(),
        id: "m1".into(),
    };
    assert_eq!(
        stage.call(last).await,
        Outcome::TakenBack { unopened: true }
    );
    let fresh = |event: &Event| matches!(event, Event::Drafts { fresh, .. } if fresh.iter().any(|draft| draft.agent == "cnv_1"));
    stage.until("its draft beside the board", fresh).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pick_is_the_conversations_from_the_moment_it_is_made() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[holding("stopped", &["m1"])]).await;
    let pick = "/sbx_1/agent/pick";
    stage.fake.on(
        "POST",
        pick,
        json(r#"{"picked":{"agent":"codex","harness":"codex","model":"gpt-6.1"}}"#),
    );
    let picked = |provider: Option<&str>| Request::Pick {
        agent: "cnv_1".into(),
        options: SendOptions {
            provider: provider.map(Into::into),
            harness: Some("codex".into()),
            model: Some("gpt-6.1".into()),
            ..SendOptions::default()
        },
    };
    stage.done(picked(Some("codex"))).await;
    assert_eq!(
        body(&stage.fake.asked(pick)[0]),
        serde_json::json!({"conversationId": "cnv_1", "agent": "codex", "harness": "codex", "model": "gpt-6.1"})
    );
    let says = |event: &Event| matches!(event, Event::Board { cards, .. } if cards.iter().any(|card| card.picked.as_ref().is_some_and(|pick| pick.provider == "codex")));
    stage.until("the card on codex", says).await;
    // Nothing named is nothing picked.
    stage.done(picked(None)).await;
    assert_eq!(stage.fake.asked(pick).len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_booking_is_moved_by_its_message_and_reads_so_at_once() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[holding("stopped", &["m1"])]).await;
    stage.fake.on(
        "POST",
        "/sbx_1/agent/queue/schedule",
        json(r#"{"revision":5,"items":[{"id":"m1","text":"words","voice":"person","queuedAt":1,"revision":5,"until":4102444800000}]}"#),
    );
    stage
        .done(Request::BookWaiting {
            agent: "cnv_1".into(),
            ids: vec!["m1".into()],
            booking: Booking {
                at: Some(4_102_444_800_000.0),
                reopen: true,
                ..Booking::default()
            },
        })
        .await;
    assert_eq!(
        body(&stage.fake.asked("/sbx_1/agent/queue/schedule")[0]),
        serde_json::json!({"conversationId": "cnv_1", "sendAt": 4_102_444_800_000_u64, "sendAtReopen": true, "ids": ["m1"]})
    );
    let shown = waiting(&stage, "cnv_1").await;
    assert_eq!(
        (shown[0].why, shown[0].at),
        (WaitingWhy::Booked, Some(4_102_444_800_000.0))
    );
    stage.fake.on(
        "POST",
        "/sbx_1/agent/queue/continue",
        json(r#"{"revision":6,"items":[]}"#),
    );
    stage
        .done(Request::BookContinue {
            agent: "cnv_1".into(),
            booking: Booking {
                after: Some("cnv_2".into()),
                ..Booking::default()
            },
        })
        .await;
    let asked = body(&stage.fake.asked("/sbx_1/agent/queue/continue")[0]);
    assert_eq!(asked["sendAfter"], "cnv_2");
    assert!(asked["messageId"].is_string() && asked.get("sendAt").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_continue_names_the_ending_it_was_pressed_on() {
    let mut stage = Stage::new();
    let mut card = agent("cnv_1", "error");
    card.chat = serde_json::from_value(serde_json::json!({
        "situation": "stopped",
        "offers": [{"kind": "answer", "id": "ask_1"}, {"kind": "continue", "id": "end_7"}],
    }))
    .unwrap();
    stage.live("sbx_1", &[card, agent("cnv_2", "error")]).await;
    let moved = refusal(409, r#"{"code":"CONFLICT","message":"gone on since"}"#);
    stage.fake.on("POST", "/sbx_1/agent", moved);
    for agent in ["cnv_1", "cnv_2"] {
        let pressed = stage
            .call(Request::Continue {
                agent: agent.into(),
            })
            .await;
        assert!(matches!(pressed, Outcome::Failed { .. }), "{pressed:?}");
    }
    let asked = stage.fake.asked("/sbx_1/agent");
    assert_eq!(body(&asked[0])["offer"], "end_7");
    // A sandbox from before the offers names none.
    assert!(body(&asked[1]).get("offer").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_the_next_message_starts_from_is_the_sandboxs_answer_and_goes_with_the_words() {
    let mut stage = Stage::new();
    let mut large = agent("cnv_1", "idle");
    large.fresh_pays = Some(crate::wire::agents::FreshPays::Now);
    stage
        .live("sbx_1", &[large, agent("cnv_small", "idle")])
        .await;
    stage.fake.on(
        "GET",
        "/sbx_1/agent/next-message",
        json(r#"{"offer":{"suggested":"carry","basis":"size","carry":{"tokens":180000},"summary":{"tokens":14000,"reads":180000}}}"#),
    );
    let ask = |agent: &str| Request::NextMessage {
        agent: agent.into(),
    };
    let Outcome::NextMessage {
        next: Some(next), ..
    } = stage.call(ask("cnv_1")).await
    else {
        panic!("no choice offered");
    };
    assert_eq!(next.ways.len(), 2);
    assert!(next.ways[1].summarized);
    // A small one has no choice, and the sandbox is not asked.
    let none = stage.call(ask("cnv_small")).await;
    assert!(
        matches!(none, Outcome::NextMessage { next: None, .. }),
        "{none:?}"
    );
    assert_eq!(stage.fake.asked("/sbx_1/agent/next-message").len(), 1);
}
